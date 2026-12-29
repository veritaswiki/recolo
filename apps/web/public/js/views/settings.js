/**
 * Recolo Settings & Vault Studio
 * 4 clean sections:
 *  1. Appearance & Language (Language, Theme, Reduced Motion, Compact Focus)
 *  2. Study Day & Limits (Rollover Hour, System Timezone, Default Deck Limits)
 *  3. Scheduler Engine (FSRS-7 vs Hybrid RWKV, .gguf Drag/Upload, Interactive Rebuild Progress)
 *  4. Import, Export & Backup (.apkg, Full Vault Backup/Restore, Load Demo Vault)
 */

import { store } from '../store.js';
import { t, pick, formatDeckPath } from '../i18n.js';
import { icon } from '../icons.js';
import { escapeHtml, escapeAttr, openConfirmModal, openLimitsModal } from './shell.js';

const COMPACT_FOCUS_KEY = 'recolo.web.compactFocus.v1';

let wiredContainer = null;
let currentActions = null;
let lastRenderSig = '';
let rebuilding = false;
let cancelRebuildRequested = false;

export function isCompactFocusEnabled() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(COMPACT_FOCUS_KEY) === '1';
  } catch (_err) {
    return false;
  }
}

function setCompactFocusEnabled(val) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(COMPACT_FOCUS_KEY, val ? '1' : '0');
    }
  } catch (_err) { /* ignore */ }
}

export function setSettingsRebuildState(active) {
  rebuilding = Boolean(active);
  if (!active) cancelRebuildRequested = false;
  lastRenderSig = '';
}

export function isRebuildCancelled() {
  return cancelRebuildRequested;
}

function wireSettingsEvents(containerEl) {
  if (wiredContainer === containerEl) return;
  wiredContainer = containerEl;

  containerEl.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target || !currentActions) return;
    const state = store.get();
    const lang = state.lang;
    const meta = state.vault?.meta || {};

    const langBtn = target.closest('[data-set-lang]');
    if (langBtn) {
      const next = langBtn.getAttribute('data-set-lang');
      if (next === 'zh' || next === 'en') currentActions.setLanguage(next);
      return;
    }

    const themeBtn = target.closest('[data-set-theme]');
    if (themeBtn) {
      const next = themeBtn.getAttribute('data-set-theme');
      if (next === 'light' || next === 'dark') currentActions.setTheme(next);
      return;
    }

    if (target.closest('#toggle-reduced-motion')) {
      currentActions.setReducedMotion(!state.reducedMotion);
      return;
    }

    if (target.closest('#toggle-compact-focus')) {
      setCompactFocusEnabled(!isCompactFocusEnabled());
      lastRenderSig = '';
      renderSettingsView(containerEl, store.get(), currentActions);
      return;
    }

    if (target.closest('#toggle-follow-tz')) {
      const nextFollow = !Boolean(meta.follow_system_zone ?? true);
      const tzOffsetS = -(new Date().getTimezoneOffset() * 60);
      currentActions.updateStudySettings({ follow_system_zone: nextFollow, tz_offset_s: tzOffsetS });
      return;
    }

    if (target.closest('[data-action="settings-edit-default-limits"]')) {
      const decks = state.vault?.decks || [];
      const targetDeck = decks.find((d) => d.full_path === state.selectedDeckPath) || decks[0];
      if (targetDeck) {
        openLimitsModal(targetDeck, lang, (nl, rl) => currentActions.setDeckLimits(targetDeck.uid, nl, rl));
      }
      return;
    }

    const schedBtn = target.closest('[data-scheduler-mode]');
    if (schedBtn) {
      const mode = schedBtn.getAttribute('data-scheduler-mode');
      if (mode === 'fsrs7' || mode === 'rwkv') {
        currentActions.switchScheduler(mode);
      }
      return;
    }

    if (target.closest('#btn-upload-gguf')) {
      const inp = containerEl.querySelector('#input-gguf-file');
      if (inp instanceof HTMLInputElement) inp.click();
      return;
    }

    if (target.closest('#btn-rebuild-rwkv')) {
      if (rebuilding) {
        cancelRebuildRequested = true;
      } else {
        currentActions.runRwkvRebuild();
      }
      return;
    }

    if (target.closest('#btn-settings-import-apkg')) {
      currentActions.triggerApkgPicker();
      return;
    }

    if (target.closest('#btn-settings-export-apkg')) {
      currentActions.exportApkg('');
      return;
    }

    if (target.closest('#btn-settings-backup-export')) {
      currentActions.downloadBackup();
      return;
    }

    if (target.closest('#btn-settings-backup-restore')) {
      const inp = containerEl.querySelector('#input-backup-file');
      if (inp instanceof HTMLInputElement) inp.click();
      return;
    }

    if (target.closest('#btn-settings-seed-demo')) {
      const hasCards = Number(state.vault?.totals?.cards || 0) > 0;
      if (hasCards) {
        openConfirmModal({
          title: t(lang, 'decks.seedDemo'),
          description: pick(
            lang,
            '将在当前学习库中载入示例卡组、公式卡片、语音与 45 天历史统计数据。',
            'This loads the showcase demo decks, math/cloze/audio cards, and 45-day review history into the vault.'
          ),
          confirmLabel: t(lang, 'common.confirm'),
          onConfirm: () => currentActions.seedDemo(true),
        });
      } else {
        currentActions.seedDemo(true);
      }
    }
  });

  containerEl.addEventListener('change', (ev) => {
    const target = ev.target;
    if (!currentActions) return;
    const lang = store.get().lang;

    if (target instanceof HTMLSelectElement && target.id === 'select-rollover-hour') {
      const hour = Number(target.value);
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) return;
      currentActions.updateStudySettings({ rollover_hour: hour });
      return;
    }

    if (target instanceof HTMLInputElement && target.id === 'input-gguf-file') {
      const file = target.files?.[0];
      target.value = '';
      if (file) currentActions.uploadGgufFile(file);
      return;
    }

    if (target instanceof HTMLInputElement && target.id === 'input-backup-file') {
      const file = target.files?.[0];
      target.value = '';
      if (!file) return;
      openConfirmModal({
        title: t(lang, 'settings.backupRestore'),
        description: pick(
          lang,
          `从「${file.name}」恢复将替换当前学习库的卡片、复习记录和媒体。请先下载备份。`,
          `Restore "${file.name}"? This replaces cards, review history and media in the current vault. Download a backup first.`
        ),
        confirmLabel: t(lang, 'common.confirm'),
        danger: true,
        onConfirm: () => currentActions.restoreBackupFile(file),
      });
    }
  });

  // Drag & drop .gguf directly onto the scheduler upload dropzone
  containerEl.addEventListener('dragover', (ev) => {
    const dz = ev.target instanceof Element ? ev.target.closest('#gguf-dropzone') : null;
    if (!dz) return;
    ev.preventDefault();
    ev.stopPropagation();
    dz.classList.add('is-dragover');
  });

  containerEl.addEventListener('dragleave', (ev) => {
    const dz = ev.target instanceof Element ? ev.target.closest('#gguf-dropzone') : null;
    if (!dz) return;
    dz.classList.remove('is-dragover');
  });

  containerEl.addEventListener('drop', (ev) => {
    const dz = ev.target instanceof Element ? ev.target.closest('#gguf-dropzone') : null;
    if (!dz) return;
    ev.preventDefault();
    ev.stopPropagation();
    dz.classList.remove('is-dragover');
    const file = ev.dataTransfer?.files?.[0];
    if (file && currentActions) {
      currentActions.uploadGgufFile(file);
    }
  });
}

/**
 * Render Settings & Vault Studio into `containerEl`.
 * @param {HTMLElement} containerEl
 * @param {ReturnType<typeof store.get>} state
 * @param {Record<string, any>} actions
 */
export function renderSettingsView(containerEl, state, actions) {
  currentActions = actions;
  wireSettingsEvents(containerEl);

  if (!state.vault && !state.error) {
    // Do not present editable defaults while the saved settings are loading.
    containerEl.innerHTML = '<div class="page-container" aria-busy="true"><div class="skeleton" style="height:220px;"></div></div>';
    return;
  }

  const lang = state.lang;
  const meta = state.vault?.meta || {};
  const decks = state.vault?.decks || [];
  const compactFocus = isCompactFocusEnabled();
  const rolloverHour = Number.isFinite(Number(meta.rollover_hour)) ? Number(meta.rollover_hour) : 4;
  const followTz = meta.follow_system_zone !== false;
  const activeScheduler = String(meta.active_scheduler || 'fsrs7').toLowerCase();
  const rwkvStatus = String(meta.rwkv_status || '');
  const rwkvModel = String(meta.rwkv_model_name || '');
  const rebuildDone = Number(meta.rwkv_rebuild_done || 0);
  const rebuildTotal = Number(meta.rwkv_rebuild_total || 0);
  const rebuildPct = rebuildTotal > 0 ? Math.min(100, Math.round((rebuildDone / rebuildTotal) * 100)) : 0;

  const defaultDeck = decks.find((d) => d.full_path === state.selectedDeckPath) || decks[0] || null;
  const sig = `${lang}|${state.theme}|${state.reducedMotion}|${compactFocus}|${rolloverHour}|${followTz}|${activeScheduler}|${rwkvStatus}|${rwkvModel}|${rebuildDone}|${rebuildTotal}|${rebuilding}|${defaultDeck?.full_path}|${defaultDeck?.new_limit}|${defaultDeck?.review_limit}|${state.vault?.vault_path || ''}`;
  if (sig === lastRenderSig && containerEl.querySelector('[data-settings-page="1"]')) return;
  lastRenderSig = sig;

  const hourOptions = Array.from({ length: 24 }, (_, h) => {
    const label = `${h < 10 ? '0' : ''}${h}:00`;
    return `<option value="${h}"${h === rolloverHour ? ' selected' : ''}>${label}</option>`;
  }).join('');

  const formatRwkvStatus = (raw) => {
    const norm = String(raw || '').trim().toLowerCase();
    switch (norm) {
      case 'ready':
      case 'loaded':
        return { label: pick(lang, '已就绪', 'Ready'), tone: 'pill-ok' };
      case 'rebuilding':
      case 'rebuilding_fallback':
        return { label: pick(lang, '重建中', 'Rebuilding'), tone: 'pill-warn' };
      case 'error':
      case 'failed':
        return { label: pick(lang, '加载异常', 'Error'), tone: 'pill-danger' };
      case '':
      case 'none':
      case 'not_loaded':
      case 'unloaded':
        return { label: pick(lang, '未加载', 'Not loaded'), tone: 'pill-neutral' };
      default:
        return { label: norm.replaceAll('_', ' '), tone: 'pill-neutral' };
    }
  };

  const statusInfo = formatRwkvStatus(rwkvStatus);
  const rwkvStatusBadge = rwkvModel
    ? `<span class="pill pill-sm ${statusInfo.tone === 'pill-neutral' ? 'pill-ok' : statusInfo.tone}">${escapeHtml(rwkvModel)}</span>`
    : `<span class="pill pill-sm ${statusInfo.tone}">${escapeHtml(statusInfo.label)}</span>`;

  containerEl.innerHTML = `
    <div class="page-container page-container-narrow" data-settings-page="1">
      <div class="settings-shell">

        <!-- 1. Appearance & Language -->
        <section class="settings-section">
          <h2 class="settings-section-title">${escapeHtml(t(lang, 'settings.appearance'))}</h2>
          <div class="settings-card">
            <div class="settings-row">
              <div class="settings-row-info">
                <div class="settings-row-title">${escapeHtml(t(lang, 'settings.language'))}</div>
                <div class="settings-row-desc">${escapeHtml(t(lang, 'settings.languageDesc'))}</div>
              </div>
              <div class="settings-row-control">
                <div class="segmented" role="group" aria-label="${escapeAttr(t(lang, 'settings.language'))}">
                  <button type="button" class="segmented-item${lang === 'zh' ? ' is-active' : ''}" data-set-lang="zh">简体中文</button>
                  <button type="button" class="segmented-item${lang === 'en' ? ' is-active' : ''}" data-set-lang="en">English</button>
                </div>
              </div>
            </div>

            <div class="settings-row">
              <div class="settings-row-info">
                <div class="settings-row-title">${escapeHtml(t(lang, 'settings.theme'))}</div>
                <div class="settings-row-desc">${escapeHtml(t(lang, 'settings.themeDesc'))}</div>
              </div>
              <div class="settings-row-control">
                <div class="segmented" role="group" aria-label="${escapeAttr(t(lang, 'settings.theme'))}">
                  <button type="button" class="segmented-item${state.theme === 'light' ? ' is-active' : ''}" data-set-theme="light">
                    ${icon('sun', 13)}
                    <span>${escapeHtml(t(lang, 'settings.themeLight'))}</span>
                  </button>
                  <button type="button" class="segmented-item${state.theme === 'dark' ? ' is-active' : ''}" data-set-theme="dark">
                    ${icon('moon', 13)}
                    <span>${escapeHtml(t(lang, 'settings.themeDark'))}</span>
                  </button>
                </div>
              </div>
            </div>

            <div class="settings-row">
              <div class="settings-row-info">
                <div class="settings-row-title">${escapeHtml(t(lang, 'settings.reducedMotion'))}</div>
                <div class="settings-row-desc">${escapeHtml(t(lang, 'settings.reducedMotionDesc'))}</div>
              </div>
              <div class="settings-row-control">
                <button type="button" id="toggle-reduced-motion" class="toggle-switch${state.reducedMotion ? ' is-on' : ''}" role="switch" aria-checked="${state.reducedMotion ? 'true' : 'false'}" aria-label="${escapeAttr(t(lang, 'settings.reducedMotion'))}"></button>
              </div>
            </div>

            <div class="settings-row">
              <div class="settings-row-info">
                <div class="settings-row-title">${escapeHtml(pick(lang, '复习时自动进入专注模式', 'Auto-enter Compact Focus in Review'))}</div>
                <div class="settings-row-desc">${escapeHtml(pick(lang, '点击开始复习时自动隐藏侧边栏与顶部栏，保持纯净卡片画布', 'Automatically hide chrome and sidebars when starting a study session'))}</div>
              </div>
              <div class="settings-row-control">
                <button type="button" id="toggle-compact-focus" class="toggle-switch${compactFocus ? ' is-on' : ''}" role="switch" aria-checked="${compactFocus ? 'true' : 'false'}" aria-label="Auto focus mode"></button>
              </div>
            </div>
          </div>
        </section>

        <!-- 2. Study Day & Limits -->
        <section class="settings-section">
          <h2 class="settings-section-title">${escapeHtml(t(lang, 'settings.studyDay'))}</h2>
          <div class="settings-card">
            <div class="settings-row">
              <div class="settings-row-info">
                <div class="settings-row-title">${escapeHtml(t(lang, 'settings.rollover'))}</div>
                <div class="settings-row-desc">${escapeHtml(t(lang, 'settings.rolloverDesc'))}</div>
              </div>
              <div class="settings-row-control">
                <select id="select-rollover-hour" class="select select-sm" style="width:110px;">
                  ${hourOptions}
                </select>
              </div>
            </div>

            <div class="settings-row">
              <div class="settings-row-info">
                <div class="settings-row-title">${escapeHtml(t(lang, 'settings.followTz'))}</div>
                <div class="settings-row-desc">${escapeHtml(t(lang, 'settings.followTzDesc'))}</div>
              </div>
              <div class="settings-row-control">
                <button type="button" id="toggle-follow-tz" class="toggle-switch${followTz ? ' is-on' : ''}" role="switch" aria-checked="${followTz ? 'true' : 'false'}" aria-label="${escapeAttr(t(lang, 'settings.followTz'))}"></button>
              </div>
            </div>

            ${defaultDeck ? `
              <div class="settings-row">
                <div class="settings-row-info">
                  <div class="settings-row-title">${escapeHtml(t(lang, 'decks.limits'))} (${escapeHtml(formatDeckPath(defaultDeck.full_path))})</div>
                  <div class="settings-row-desc">
                    ${escapeHtml(t(lang, 'decks.newLimit'))}: ${defaultDeck.new_limit ?? 20} · ${escapeHtml(t(lang, 'decks.reviewLimit'))}: ${defaultDeck.review_limit ?? 200}
                  </div>
                </div>
                <div class="settings-row-control">
                  <button type="button" class="btn btn-secondary btn-sm" data-action="settings-edit-default-limits">
                    ${icon('sliders', 14)}
                    <span>${escapeHtml(pick(lang, '调整限额', 'Edit Limits'))}</span>
                  </button>
                </div>
              </div>
            ` : ''}
          </div>
        </section>

        <!-- 3. Scheduler Engine -->
        <section class="settings-section">
          <h2 class="settings-section-title">${escapeHtml(t(lang, 'settings.scheduler'))}</h2>
          <div class="settings-card">
            <div class="settings-row">
              <div class="settings-row-info">
                <div class="settings-row-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span>${escapeHtml(t(lang, 'settings.activeEngine'))}</span>
                  ${rwkvStatusBadge}
                </div>
                <div class="settings-row-desc">${escapeHtml(pick(lang, '本地原生 Blood 引擎提供 FSRS-7 与 CBLAS 加速 Hybrid RWKV 调度', 'Native Blood core provides FSRS-7 and CBLAS-accelerated Hybrid RWKV scheduling'))}</div>
              </div>
              <div class="settings-row-control">
                <div class="segmented" role="group" aria-label="${escapeAttr(t(lang, 'settings.activeEngine'))}">
                  <button type="button" class="segmented-item${activeScheduler !== 'rwkv' ? ' is-active' : ''}" data-scheduler-mode="fsrs7">FSRS-7</button>
                  <button type="button" class="segmented-item${activeScheduler === 'rwkv' ? ' is-active' : ''}" data-scheduler-mode="rwkv">Hybrid RWKV</button>
                </div>
              </div>
            </div>

            <div class="settings-row" style="display:block;">
              <div class="upload-dropzone" id="gguf-dropzone">
                <div style="display:flex;align-items:center;gap:12px;">
                  <span style="color:var(--accent);">${icon('cpu', 20)}</span>
                  <div>
                    <div style="font-size:13.5px;font-weight:600;color:var(--ink);">${escapeHtml(t(lang, 'settings.uploadGguf'))}</div>
                    <div style="font-size:12px;color:var(--ink-muted);">${escapeHtml(pick(lang, '拖入或选择 .gguf 文件。验证通过的模型保存在本机学习库目录，不包含在备份内。', 'Drop or choose a .gguf file. Verified models stay in your local vault folder and are excluded from backups.'))}</div>
                  </div>
                </div>
                <button type="button" id="btn-upload-gguf" class="btn btn-secondary btn-sm">
                  ${icon('upload', 14)}
                  <span>${escapeHtml(pick(lang, '选择 .gguf', 'Choose .gguf'))}</span>
                </button>
                <input id="input-gguf-file" type="file" accept=".gguf" hidden>
              </div>
            </div>

            <div class="settings-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
                <div class="settings-row-info">
                  <div class="settings-row-title">${escapeHtml(t(lang, 'settings.rebuildRwkv'))}</div>
                  <div class="settings-row-desc">${escapeHtml(pick(lang, '按时间顺序回放历史复习事件，重建每张卡片的隐状态向量', 'Replay historical review events sequentially to rebuild per-card RWKV hidden states'))}</div>
                </div>
                <button type="button" id="btn-rebuild-rwkv" class="btn ${rebuilding ? 'btn-danger' : 'btn-secondary'} btn-sm">
                  ${icon(rebuilding ? 'x' : 'refresh', 14)}
                  <span>${escapeHtml(rebuilding ? t(lang, 'common.cancel') : t(lang, 'settings.rebuildRwkv'))}</span>
                </button>
              </div>
              ${(rebuilding || rebuildTotal > 0) ? `
                <div class="rebuild-progress">
                  <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--ink-muted);">
                    <span>${escapeHtml(rebuilding ? pick(lang, '正在重建隐状态…', 'Rebuilding states…') : pick(lang, '最近一次重建进度', 'Rebuild progress'))}</span>
                    <span class="tabular">${rebuildDone} / ${rebuildTotal} (${rebuildPct}%)</span>
                  </div>
                  <div class="deck-progress-track">
                    <div class="deck-progress-fill" style="width:${rebuildPct}%"></div>
                  </div>
                </div>
              ` : ''}
            </div>
          </div>
        </section>

        <!-- 4. Import, Export & Backup -->
        <section class="settings-section">
          <h2 class="settings-section-title">${escapeHtml(t(lang, 'settings.dataTransfer'))}</h2>
          <div class="settings-card">
            <div class="settings-row">
              <div class="settings-row-info">
                <div class="settings-row-title">${escapeHtml(t(lang, 'decks.importApkg'))}</div>
                <div class="settings-row-desc">${escapeHtml(t(lang, 'settings.importApkgDesc'))}</div>
              </div>
              <div class="settings-row-control">
                <button type="button" id="btn-settings-import-apkg" class="btn btn-secondary btn-sm">
                  ${icon('upload', 14)}
                  <span>${escapeHtml(t(lang, 'decks.importApkg'))}</span>
                </button>
              </div>
            </div>

            <div class="settings-row">
              <div class="settings-row-info">
                <div class="settings-row-title">${escapeHtml(t(lang, 'decks.exportApkg'))}</div>
                <div class="settings-row-desc">${escapeHtml(t(lang, 'settings.exportApkgDesc'))}</div>
              </div>
              <div class="settings-row-control">
                <button type="button" id="btn-settings-export-apkg" class="btn btn-secondary btn-sm">
                  ${icon('download', 14)}
                  <span>${escapeHtml(t(lang, 'decks.exportApkg'))}</span>
                </button>
              </div>
            </div>

            <div class="settings-row">
              <div class="settings-row-info">
                <div class="settings-row-title">${escapeHtml(t(lang, 'settings.backupExport'))} / ${escapeHtml(t(lang, 'settings.backupRestore'))}</div>
                <div class="settings-row-desc mono" style="font-size:11.5px;">${escapeHtml(state.vault?.vault_path || '')}</div>
              </div>
              <div class="settings-row-control">
                <button type="button" id="btn-settings-backup-export" class="btn btn-secondary btn-sm">
                  ${icon('download', 14)}
                  <span>${escapeHtml(t(lang, 'settings.backupExport'))}</span>
                </button>
                <button type="button" id="btn-settings-backup-restore" class="btn btn-secondary btn-sm">
                  ${icon('upload', 14)}
                  <span>${escapeHtml(t(lang, 'settings.backupRestore'))}</span>
                </button>
                <input id="input-backup-file" type="file" accept=".tar.gz,.tgz,.tar" hidden>
              </div>
            </div>

            <div class="settings-row">
              <div class="settings-row-info">
                <div class="settings-row-title">${escapeHtml(t(lang, 'decks.seedDemo'))}</div>
                <div class="settings-row-desc">${escapeHtml(pick(lang, '载入包含多级卡组、KaTeX 数学公式、填空、语音与 45 天记录的演示库', 'Load bilingual demo decks with KaTeX math, cloze, audio, and 45-day study stats'))}</div>
              </div>
              <div class="settings-row-control">
                <button type="button" id="btn-settings-seed-demo" class="btn btn-soft btn-sm">
                  ${icon('sparkles', 14)}
                  <span>${escapeHtml(t(lang, 'decks.seedDemo'))}</span>
                </button>
              </div>
            </div>
          </div>
        </section>

      </div>
    </div>
  `;
}
