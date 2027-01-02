import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { StringDecoder } from 'node:string_decoder';

const LONG_TIMEOUT_METHODS = new Set([
  'anki.import',
  'anki.export',
  'backup.export',
  'backup.restore',
  'scheduler.import_gguf',
  'scheduler.step_rebuild',
  'preset.evaluate_fsrs',
  'demo.seed',
]);

const INTERNAL_ERROR_CODES = new Set([
  'INTERNAL',
  'INTERNAL_ERROR',
  'IO_ERROR',
  'DB_ERROR',
  'SQLITE_ERROR',
  'CORE_EXITED',
  'CORE_SPAWN_FAILED',
  'CORE_WRITE_FAILED',
  'RESPONSE_TOO_LARGE',
  'RPC_TIMEOUT',
  'BRIDGE_CLOSED',
]);

function mapRpcStatusCode(code) {
  if (code === 'QUEUE_FULL') return 503;
  if (INTERNAL_ERROR_CODES.has(code)) return 500;
  if (code === 'NOT_FOUND' || code === 'METHOD_NOT_FOUND') return 404;
  if (code === 'CONFLICT' || code === 'INVALID_STATE') return 409;
  return 400;
}

export class RpcError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ statusCode?: number, coreMs?: number, cause?: unknown }} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message || code);
    this.name = 'RpcError';
    this.isRpcError = true;
    this.code = String(code || 'RPC_ERROR');
    this.statusCode = opts.statusCode ?? mapRpcStatusCode(this.code);
    this.coreMs = typeof opts.coreMs === 'number' ? opts.coreMs : 0;
    if (opts.cause !== undefined) {
      this.cause = opts.cause;
    }
  }
}

/**
 * Persistent supervisor for Recolo's native Blood `--rpc` process.
 *
 * Guarantees strict FIFO request serialization (safe for SQLite single-writer
 * and deterministic NDJSON correlation), bounded-backoff auto-restart on
 * unexpected exits, bounded request queueing, O(1) incremental stdout line-size
 * tracking, per-request timeouts, latency telemetry, and graceful EOF-first
 * shutdown so SQLite closes cleanly.
 */
export class RpcBridge {
  /**
   * @param {{
   *   binPath: string,
   *   vaultDir: string,
   *   defaultTimeoutMs?: number,
   *   longTimeoutMs?: number,
   *   baseBackoffMs?: number,
   *   maxBackoffMs?: number,
   *   maxConsecutiveFailures?: number,
   *   maxQueueSize?: number,
   *   shutdownGraceMs?: number,
   *   maxLineBytes?: number,
   *   extraArgs?: string[],
   *   logger?: { error: (...args: any[]) => void, warn?: (...args: any[]) => void, log?: (...args: any[]) => void },
   * }} options
   */
  constructor(options) {
    if (!options || !options.binPath) {
      throw new Error('RpcBridge requires binPath');
    }
    if (!options.vaultDir) {
      throw new Error('RpcBridge requires vaultDir');
    }

    this.binPath = options.binPath;
    this.vaultDir = options.vaultDir;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    this.longTimeoutMs = options.longTimeoutMs ?? 120_000;
    this.baseBackoffMs = options.baseBackoffMs ?? 200;
    this.maxBackoffMs = options.maxBackoffMs ?? 5_000;
    this.maxConsecutiveFailures = options.maxConsecutiveFailures ?? 8;
    this.maxQueueSize = options.maxQueueSize ?? 256;
    this.shutdownGraceMs = options.shutdownGraceMs ?? 4_000;
    this.maxLineBytes = options.maxLineBytes ?? 64 * 1024 * 1024;
    this.extraArgs = Array.isArray(options.extraArgs) ? [...options.extraArgs] : [];
    this.logger = options.logger ?? console;

    this._child = null;
    this._childStartedAt = 0;
    this._state = 'idle'; // 'idle' | 'starting' | 'running' | 'restarting' | 'failed' | 'closing' | 'closed'
    this._permanentFailure = null;
    this._nextId = 1;
    this._queue = [];
    this._inFlight = null;

    this._restarts = 0;
    this._consecutiveFailures = 0;
    this._requests = 0;
    this._errors = 0;
    this._totalCoreMs = 0;
    this._lastCoreMs = 0;

    this._restartTimer = null;
    this._stabilityTimer = null;
    this._closePromise = null;
  }

  /**
   * Starts the underlying Blood `--rpc` process if not already running.
   */
  start() {
    if (this._state === 'closing' || this._state === 'closed') {
      throw new RpcError('BRIDGE_CLOSED', 'Cannot start a closed RpcBridge', { statusCode: 500 });
    }
    if (this._child || this._state === 'starting' || this._state === 'running') {
      return;
    }
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    this._permanentFailure = null;
    this._spawnChild();
  }

  /**
   * Invokes an RPC method and returns `{ result, coreMs }`.
   *
   * @param {string} method
   * @param {Record<string, unknown>} [params]
   * @param {{ timeoutMs?: number }} [options]
   * @returns {Promise<{ result: any, coreMs: number }>}
   */
  callTimed(method, params = {}, options = {}) {
    if (typeof method !== 'string' || method.length === 0) {
      return Promise.reject(new RpcError('INVALID_PARAMS', 'RPC method must be a non-empty string', { statusCode: 400 }));
    }
    if (this._state === 'closing' || this._state === 'closed') {
      return Promise.reject(new RpcError('BRIDGE_CLOSED', 'RPC bridge is shutting down', { statusCode: 500 }));
    }
    if (this._queue.length >= this.maxQueueSize) {
      return Promise.reject(
        new RpcError('QUEUE_FULL', `RPC queue reached limit (${this.maxQueueSize})`, { statusCode: 503 }),
      );
    }

    const timeoutMs =
      typeof options.timeoutMs === 'number' && options.timeoutMs > 0
        ? options.timeoutMs
        : LONG_TIMEOUT_METHODS.has(method)
          ? this.longTimeoutMs
          : this.defaultTimeoutMs;

    if (this._state === 'idle' || this._state === 'failed') {
      this._consecutiveFailures = 0;
      this.start();
    }

    return new Promise((resolve, reject) => {
      const id = this._nextId++;
      this._queue.push({
        id,
        method,
        params: params ?? {},
        timeoutMs,
        resolve,
        reject,
      });
      this._pump();
    });
  }

  /**
   * Invokes an RPC method and resolves directly to `result`.
   *
   * @param {string} method
   * @param {Record<string, unknown>} [params]
   * @param {{ timeoutMs?: number }} [options]
   * @returns {Promise<any>}
   */
  async call(method, params = {}, options = {}) {
    const { result } = await this.callTimed(method, params, options);
    return result;
  }

  /**
   * Returns current process health and latency telemetry.
   */
  health() {
    const now = Date.now();
    const uptimeMs = this._child && this._childStartedAt ? Math.max(0, now - this._childStartedAt) : 0;
    return {
      status: this._state,
      failed: this._state === 'failed',
      failure_reason: this._permanentFailure,
      pid: this._child?.pid ?? null,
      uptime: Math.floor(uptimeMs / 1000),
      uptime_ms: uptimeMs,
      restarts: this._restarts,
      requests: this._requests,
      errors: this._errors,
      in_flight: this._inFlight ? 1 : 0,
      queued: this._queue.length,
      avgMs: this._requests > 0 ? Number((this._totalCoreMs / this._requests).toFixed(2)) : 0,
      lastMs: Number(this._lastCoreMs.toFixed(2)),
    };
  }

  /**
   * Gracefully shuts down the Blood core process:
   * 1) Closes stdin so Blood finishes EOF cleanup (`defer session.close()`).
   * 2) Waits up to `shutdownGraceMs` before escalating to SIGTERM / SIGKILL.
   */
  close() {
    if (this._closePromise) {
      return this._closePromise;
    }

    this._closePromise = this._doClose();
    return this._closePromise;
  }

  async _doClose() {
    this._state = 'closing';

    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    if (this._stabilityTimer) {
      clearTimeout(this._stabilityTimer);
      this._stabilityTimer = null;
    }

    const queued = this._queue.splice(0, this._queue.length);
    for (const item of queued) {
      item.reject(new RpcError('BRIDGE_CLOSED', 'RPC bridge closed before request was dispatched', { statusCode: 500 }));
    }

    const child = this._child;
    if (!child) {
      this._rejectInFlight(new RpcError('BRIDGE_CLOSED', 'RPC bridge closed', { statusCode: 500 }));
      this._state = 'closed';
      return;
    }

    await new Promise((resolve) => {
      let settled = false;
      let termTimer = null;
      let killTimer = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (termTimer) clearTimeout(termTimer);
        if (killTimer) clearTimeout(killTimer);
        resolve();
      };

      if (child.exitCode !== null || child.signalCode !== null) {
        finish();
        return;
      }

      child.once('exit', finish);
      child.once('close', finish);

      try {
        if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
          child.stdin.end();
        }
      } catch {
        // Ignore write-end errors on an already closing pipe.
      }

      termTimer = setTimeout(() => {
        if (settled) return;
        try {
          child.kill('SIGTERM');
        } catch {
          finish();
          return;
        }
        killTimer = setTimeout(() => {
          if (settled) return;
          try {
            child.kill('SIGKILL');
          } catch {
            // Process already gone.
          }
          finish();
        }, 1500);
        killTimer.unref?.();
      }, this.shutdownGraceMs);
      termTimer.unref?.();
    });

    this._rejectInFlight(new RpcError('BRIDGE_CLOSED', 'RPC bridge closed', { statusCode: 500 }));
    this._child = null;
    this._childStartedAt = 0;
    this._state = 'closed';
  }

  _spawnChild() {
    this._state = 'starting';
    const stdoutDecoder = new StringDecoder('utf8');
    let stdoutBuf = '';
    let stdoutByteLen = 0;
    const stderrDecoder = new StringDecoder('utf8');
    let stderrBuf = '';

    const flushStderr = () => {
      const tail = stderrBuf + stderrDecoder.end();
      stderrBuf = '';
      for (const rawLine of tail.split(/\r?\n/)) {
        if (rawLine.length > 0) {
          this._logError(rawLine);
        }
      }
    };

    const args = ['--rpc', '--vault', this.vaultDir, ...this.extraArgs];
    const env = {
      ...process.env,
      OPENBLAS_NUM_THREADS: '1',
      OMP_NUM_THREADS: '1',
    };

    const child = spawn(this.binPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });

    this._child = child;
    this._childStartedAt = Date.now();
    this._state = 'running';

    if (this._stabilityTimer) {
      clearTimeout(this._stabilityTimer);
    }
    this._stabilityTimer = setTimeout(() => {
      if (this._child === child && this._state === 'running') {
        this._consecutiveFailures = 0;
      }
    }, 5_000);
    this._stabilityTimer.unref?.();

    let terminated = false;
    const onTermination = (reason) => {
      if (terminated) return;
      terminated = true;
      this._handleChildTermination(child, reason);
    };

    child.stdin.on('error', (err) => {
      if (this._state !== 'closing' && this._state !== 'closed') {
        this._logError(`stdin error: ${err.code || err.message}`);
      }
    });

    child.stdout.on('data', (chunk) => {
      if (this._child !== child) return;
      stdoutByteLen += chunk.length;
      stdoutBuf += stdoutDecoder.write(chunk);

      const abortOversized = () => {
        this._logError(`stdout line exceeded ${this.maxLineBytes} bytes; restarting core`);
        stdoutBuf = '';
        stdoutByteLen = 0;
        if (this._state === 'running') {
          this._state = 'restarting';
        }
        this._rejectInFlight(
          new RpcError('RESPONSE_TOO_LARGE', 'Core RPC response exceeded safety limit', { statusCode: 500 }),
        );
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore kill error.
        }
      };

      if (stdoutByteLen > this.maxLineBytes && stdoutBuf.indexOf('\n') === -1) {
        abortOversized();
        return;
      }

      let newlineIdx = stdoutBuf.indexOf('\n');
      let consumedAny = false;
      while (newlineIdx !== -1) {
        consumedAny = true;
        const rawLine = stdoutBuf.slice(0, newlineIdx);
        if (Buffer.byteLength(rawLine, 'utf8') > this.maxLineBytes) {
          abortOversized();
          return;
        }
        stdoutBuf = stdoutBuf.slice(newlineIdx + 1);
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        if (line.trim().length > 0) {
          this._handleStdoutLine(line);
        }
        newlineIdx = stdoutBuf.indexOf('\n');
      }
      if (consumedAny) {
        stdoutByteLen = stdoutBuf.length === 0 ? 0 : Buffer.byteLength(stdoutBuf, 'utf8');
        if (stdoutByteLen > this.maxLineBytes) {
          abortOversized();
          return;
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += stderrDecoder.write(chunk);
      let newlineIdx = stderrBuf.indexOf('\n');
      while (newlineIdx !== -1) {
        const rawLine = stderrBuf.slice(0, newlineIdx);
        stderrBuf = stderrBuf.slice(newlineIdx + 1);
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        if (line.length > 0) {
          this._logError(line);
        }
        newlineIdx = stderrBuf.indexOf('\n');
      }
    });

    child.stderr.once('end', flushStderr);

    child.once('error', (err) => {
      onTermination({ type: 'error', err });
    });

    child.once('exit', (code, signal) => {
      onTermination({ type: 'exit', code, signal });
    });

    this._pump();
  }

  _handleStdoutLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      this._logError(`non-JSON stdout line ignored: ${line.slice(0, 200)}`);
      return;
    }

    if (!this._inFlight) {
      this._logError(`unexpected RPC response with no in-flight request (id=${String(msg?.id)})`);
      return;
    }

    const active = this._inFlight;
    if (msg?.id !== active.id) {
      this._logError(`mismatched RPC response id=${String(msg?.id)} (expected ${active.id}); ignoring`);
      return;
    }

    clearTimeout(active.timer);
    this._inFlight = null;

    const coreMs = Math.max(0, performance.now() - active.startedAt);
    this._requests += 1;
    this._totalCoreMs += coreMs;
    this._lastCoreMs = coreMs;
    this._consecutiveFailures = 0;

    if (msg && msg.ok === true) {
      active.resolve({ result: msg.result, coreMs });
    } else {
      this._errors += 1;
      const errObj = msg && typeof msg.error === 'object' && msg.error !== null ? msg.error : null;
      const code = errObj?.code ?? 'RPC_ERROR';
      const message =
        errObj?.message ??
        (typeof msg?.error === 'string' ? msg.error : `RPC method "${active.method}" failed`);
      active.reject(new RpcError(code, message, { coreMs }));
    }

    this._pump();
  }

  _pump() {
    if (this._inFlight) return;
    if (this._queue.length === 0) return;
    if (this._state !== 'running' || !this._child || !this._child.stdin || this._child.stdin.destroyed) {
      return;
    }

    const req = this._queue.shift();
    const payload = JSON.stringify({
      id: req.id,
      method: req.method,
      params: req.params,
    }) + '\n';

    const startedAt = performance.now();
    const timer = setTimeout(() => {
      if (this._inFlight?.id !== req.id) return;
      const coreMs = Math.max(0, performance.now() - startedAt);
      this._inFlight = null;
      this._errors += 1;
      this._lastCoreMs = coreMs;
      if (this._state === 'running') {
        this._state = 'restarting';
      }
      this._logError(`RPC "${req.method}" (id=${req.id}) timed out after ${req.timeoutMs}ms; restarting core`);
      req.reject(
        new RpcError('RPC_TIMEOUT', `RPC method "${req.method}" timed out after ${req.timeoutMs}ms`, {
          statusCode: 500,
          coreMs,
        }),
      );
      try {
        this._child?.kill('SIGKILL');
      } catch {
        // Ignore if already dead.
      }
    }, req.timeoutMs);

    this._inFlight = { ...req, startedAt, timer };

    try {
      this._child.stdin.write(payload, 'utf8', (err) => {
        if (!err) return;
        if (this._inFlight?.id !== req.id) return;
        clearTimeout(timer);
        this._inFlight = null;
        this._errors += 1;
        req.reject(
          new RpcError('CORE_WRITE_FAILED', `Failed writing RPC "${req.method}" to core: ${err.message}`, {
            statusCode: 500,
            coreMs: Math.max(0, performance.now() - startedAt),
            cause: err,
          }),
        );
        this._pump();
      });
    } catch (err) {
      clearTimeout(timer);
      this._inFlight = null;
      this._errors += 1;
      req.reject(
        new RpcError('CORE_WRITE_FAILED', `Failed writing RPC "${req.method}" to core: ${err.message}`, {
          statusCode: 500,
          coreMs: Math.max(0, performance.now() - startedAt),
          cause: err,
        }),
      );
      this._pump();
    }
  }

  _rejectInFlight(err) {
    if (!this._inFlight) return;
    const active = this._inFlight;
    this._inFlight = null;
    clearTimeout(active.timer);
    this._errors += 1;
    active.reject(err);
  }

  _handleChildTermination(child, reason) {
    if (this._stabilityTimer) {
      clearTimeout(this._stabilityTimer);
      this._stabilityTimer = null;
    }

    if (this._child === child) {
      this._child = null;
      this._childStartedAt = 0;
    }

    if (this._state === 'closing' || this._state === 'closed') {
      return;
    }

    const detail =
      reason.type === 'error'
        ? `spawn error (${reason.err?.code || reason.err?.message || 'unknown'})`
        : `code=${reason.code ?? 'null'} signal=${reason.signal ?? 'null'}`;

    const exitErrCode = reason.type === 'error' ? 'CORE_SPAWN_FAILED' : 'CORE_EXITED';
    const exitErr = new RpcError(exitErrCode, `Recolo core process exited unexpectedly (${detail})`, {
      statusCode: 500,
      coreMs: this._inFlight ? Math.max(0, performance.now() - this._inFlight.startedAt) : 0,
    });
    this._rejectInFlight(exitErr);

    this._consecutiveFailures += 1;
    const fatalSpawn =
      reason.type === 'error' && (reason.err?.code === 'ENOENT' || reason.err?.code === 'EACCES');

    if (fatalSpawn || this._consecutiveFailures > this.maxConsecutiveFailures) {
      this._logError(`core failed permanently (${detail}); aborting auto-restart after ${this._consecutiveFailures} failures`);
      this._state = 'failed';
      this._permanentFailure = detail;
      const queued = this._queue.splice(0, this._queue.length);
      for (const item of queued) {
        this._errors += 1;
        item.reject(exitErr);
      }
      return;
    }

    this._restarts += 1;
    this._state = 'restarting';
    const delayMs = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * Math.pow(2, Math.min(this._consecutiveFailures - 1, 6)),
    );
    this._logError(`process exited unexpectedly (${detail}); restarting in ${delayMs}ms (restart #${this._restarts})`);

    this._restartTimer = setTimeout(() => {
      this._restartTimer = null;
      if (this._state === 'closing' || this._state === 'closed') return;
      this._spawnChild();
    }, delayMs);
  }

  _logError(message) {
    if (this.logger && typeof this.logger.error === 'function') {
      this.logger.error(`[recolo-core] ${message}`);
    }
  }
}
