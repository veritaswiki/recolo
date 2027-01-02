/**
 * Recolo Interactive Card Surface Renderer
 * - Scopes author CSS safely inside `.recolo-note-scope`
 * - Rewrites media URLs (`recolo-asset://media/`, `media/`, bare filenames) to `/media/...`
 * - Renders offline KaTeX math on both `.recolo-math*`/`[data-latex]` and raw TeX delimiters
 * - Builds tactile custom audio player pills with scrubbing, speed cycling, and `R` hotkey replay
 * - Provides accurate LCS character-level diff HTML for Type-Answer feedback
 */

import { icon } from './icons.js';
import { pick } from './i18n.js';

const SPEED_STEPS = [1, 1.25, 1.5, 0.75];

/** @type {WeakMap<HTMLElement, { stopAll: () => void, replayFirst: () => boolean }>} */
const surfaceAudioRegistry = new WeakMap();

/** Track all mounted audio controller arrays so detached containers never leak playing audio. */
const mountedControllerSets = new Set();

/** Track currently playing HTMLAudioElement across the whole document so clips never overlap. */
let activeAudioEl = null;

/** Pending KaTeX nodes waiting if defer script hasn't finished yet. */
const pendingMathNodes = new Set();
let katexLoadWired = false;

/* --------------------------------------------------------------------------
   HTML Escaping & Media URL Rewriting
   -------------------------------------------------------------------------- */
function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function normalizeMediaUrl(raw, vaultMediaBase = '/media/', literalFilename = false) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^(https?:|data:|blob:|\/media\/|\/katex\/)/i.test(s)) return s;

  const base = vaultMediaBase.endsWith('/') ? vaultMediaBase : `${vaultMediaBase}/`;

  if (s.startsWith('recolo-asset://media/')) {
    const rest = s.slice('recolo-asset://media/'.length).replace(/^\/+/, '');
    return `${base}${encodeMediaPath(rest)}`;
  }
  if (s.startsWith('./media/')) {
    return `${base}${encodeMediaPath(s.slice('./media/'.length))}`;
  }
  if (s.startsWith('media/')) {
    return `${base}${encodeMediaPath(s.slice('media/'.length))}`;
  }
  if (s.startsWith('/')) {
    if (s.startsWith('/media/') || s.startsWith('/katex/')) return s;
    return '';
  }
  // Reject dangerous schemes (`javascript:`, `vbscript:`, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return '';
  return `${base}${encodeMediaPath(s, literalFilename)}`;
}

function encodeMediaPath(rel, literalFilename = false) {
  return rel
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .map((seg) => {
      if (literalFilename) return encodeURIComponent(seg.toWellFormed());
      try {
        return encodeURIComponent(decodeURIComponent(seg));
      } catch (_err) {
        return encodeURIComponent(seg);
      }
    })
    .join('/');
}

function audioDisplayName(src) {
  const clean = String(src || '').split('?')[0].split('#')[0];
  const parts = clean.split('/');
  const tail = parts[parts.length - 1] || clean;
  try {
    return decodeURIComponent(tail);
  } catch (_err) {
    return tail;
  }
}

/* --------------------------------------------------------------------------
   Safe Card CSS Scoper (prevents card CSS from leaking into app chrome)
   -------------------------------------------------------------------------- */
function scopeCardCss(rawCss, scopeSelector) {
  const css = String(rawCss || '').trim();
  if (!css) return '';

  // Strip external @import rules and comment blocks
  const cleaned = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@import\b[^;]+;/gi, '');

  return rewriteCssBlock(cleaned, scopeSelector);
}

function rewriteCssBlock(text, scopeSelector) {
  let out = '';
  let i = 0;
  const len = text.length;

  while (i < len) {
    // Skip whitespace
    while (i < len && /\s/.test(text[i])) {
      out += text[i++];
    }
    if (i >= len) break;

    // Handle @-rules (@media, @supports, @keyframes, @font-face, etc.)
    if (text[i] === '@') {
      const start = i;
      while (i < len && text[i] !== '{' && text[i] !== ';') i++;
      if (i < len && text[i] === ';') {
        out += text.slice(start, i + 1);
        i++;
        continue;
      }
      const header = text.slice(start, i).trim();
      const bodyStart = i + 1;
      let depth = 1;
      i++;
      while (i < len && depth > 0) {
        if (text[i] === '{') depth++;
        else if (text[i] === '}') depth--;
        i++;
      }
      const inner = text.slice(bodyStart, Math.max(bodyStart, i - 1));
      if (/^@(media|supports|layer|container)\b/i.test(header)) {
        out += `${header} { ${rewriteCssBlock(inner, scopeSelector)} }\n`;
      } else {
        // @keyframes / @font-face keep intact
        out += `${header} { ${inner} }\n`;
      }
      continue;
    }

    // Regular selector { declarations }
    const selStart = i;
    while (i < len && text[i] !== '{') i++;
    if (i >= len) break;
    const selectorList = text.slice(selStart, i).trim();
    const bodyStart = i + 1;
    let depth = 1;
    i++;
    while (i < len && depth > 0) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') depth--;
      i++;
    }
    const decls = text.slice(bodyStart, Math.max(bodyStart, i - 1)).trim();
    if (!selectorList || !decls) continue;

    const scopedSelectors = selectorList
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((sel) => {
        if (sel.includes(scopeSelector)) return sel;
        if (/^(html|body|:root|\.card)$/i.test(sel)) return scopeSelector;
        if (sel.startsWith('.card ')) return `${scopeSelector} ${sel.slice(6)}`;
        if (sel.startsWith('body ')) return `${scopeSelector} ${sel.slice(5)}`;
        return `${scopeSelector} ${sel}`;
      });

    if (scopedSelectors.length > 0) {
      out += `${scopedSelectors.join(', ')} { ${decls} }\n`;
    }
  }

  return out;
}

/* --------------------------------------------------------------------------
   Offline KaTeX Typesetting + Graceful Unicode Fallback
   -------------------------------------------------------------------------- */
function fallbackUnicodeMath(latex) {
  return String(latex || '')
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1)/($2)')
    .replace(/\\sqrt\{([^}]+)\}/g, '\u221a($1)')
    .replace(/\\times/g, '\u00d7')
    .replace(/\\cdot/g, '\u00b7')
    .replace(/\\pm/g, '\u00b1')
    .replace(/\\leq?/g, '\u2264')
    .replace(/\\geq?/g, '\u2265')
    .replace(/\\neq?/g, '\u2260')
    .replace(/\\approx/g, '\u2248')
    .replace(/\\equiv/g, '\u2261')
    .replace(/\\sum/g, '\u2211')
    .replace(/\\prod/g, '\u220f')
    .replace(/\\int/g, '\u222b')
    .replace(/\\alpha/g, '\u03b1')
    .replace(/\\beta/g, '\u03b2')
    .replace(/\\gamma/g, '\u03b3')
    .replace(/\\delta/g, '\u03b4')
    .replace(/\\Delta/g, '\u0394')
    .replace(/\\theta/g, '\u03b8')
    .replace(/\\lambda/g, '\u03bb')
    .replace(/\\mu/g, '\u03bc')
    .replace(/\\pi/g, '\u03c0')
    .replace(/\\sigma/g, '\u03c3')
    .replace(/\\omega/g, '\u03c9')
    .replace(/\\Omega/g, '\u03a9')
    .replace(/\\infty/g, '\u221e')
    .replace(/\\leftrightarrow/g, '\u2194')
    .replace(/\\Rightarrow/g, '\u21d2')
    .replace(/\\rightarrow/g, '\u2192')
    .replace(/\\leftarrow/g, '\u2190')
    .replace(/\\in\b/g, '\u2208')
    .replace(/\\subset/g, '\u2282')
    .replace(/\\forall/g, '\u2200')
    .replace(/\\exists/g, '\u2203')
    .replace(/\\,/g, ' ');
}

function renderMathElement(el) {
  if (!el || el.getAttribute('data-recolo-math-rendered') === '1') return;
  const latex = el.hasAttribute('data-latex')
    ? el.getAttribute('data-latex') || ''
    : (el.textContent || '');
  const displayMode =
    el.classList.contains('recolo-math-display') ||
    el.classList.contains('math-display') ||
    el.getAttribute('data-display') === 'true';

  if (typeof window !== 'undefined' && window.katex && typeof window.katex.render === 'function') {
    try {
      window.katex.render(latex, el, {
        displayMode,
        throwOnError: false,
        strict: 'ignore',
      });
      el.setAttribute('data-recolo-math-rendered', '1');
      pendingMathNodes.delete(el);
      return;
    } catch (_err) {
      /* fallback below */
    }
  } else {
    el.setAttribute('data-latex', latex);
    pendingMathNodes.add(el);
    wireDeferredKatex();
  }

  el.textContent = fallbackUnicodeMath(latex);
}

function wireDeferredKatex() {
  if (katexLoadWired || typeof window === 'undefined') return;
  katexLoadWired = true;
  const flush = () => {
    if (!window.katex || typeof window.katex.render !== 'function') return;
    for (const node of [...pendingMathNodes]) {
      if (node.isConnected) {
        node.removeAttribute('data-recolo-math-rendered');
        renderMathElement(node);
      } else {
        pendingMathNodes.delete(node);
      }
    }
  };
  window.addEventListener('load', flush, { once: true });
  setTimeout(flush, 150);
  setTimeout(flush, 600);
}

const RAW_MATH_RE = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\s)(?:\\.|[^$\\])+(?<!\s)\$)/g;

function typesetScope(scopeEl) {
  // 1. Render explicit math spans emitted by Recolo's Blood domain renderer
  const explicitNodes = scopeEl.querySelectorAll(
    '.recolo-math, .recolo-math-inline, .recolo-math-display, .math-inline, .math-display, [data-latex]'
  );
  for (const node of explicitNodes) {
    renderMathElement(node);
  }

  // 2. Scan raw text nodes for inline/display TeX delimiters (outside code/pre/katex)
  const walker = document.createTreeWalker(scopeEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || (!node.nodeValue.includes('$') && !node.nodeValue.includes('\\(') && !node.nodeValue.includes('\\['))) {
        return NodeFilter.FILTER_REJECT;
      }
      let p = node.parentElement;
      while (p && p !== scopeEl) {
        const tag = p.tagName;
        if (
          tag === 'CODE' ||
          tag === 'PRE' ||
          tag === 'STYLE' ||
          tag === 'SCRIPT' ||
          p.classList.contains('katex') ||
          p.getAttribute('data-recolo-math-rendered') === '1'
        ) {
          return NodeFilter.FILTER_REJECT;
        }
        p = p.parentElement;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  /** @type {Text[]} */
  const textNodes = [];
  let cur;
  while ((cur = walker.nextNode())) {
    textNodes.push(/** @type {Text} */ (cur));
  }

  for (const textNode of textNodes) {
    const raw = textNode.nodeValue || '';
    RAW_MATH_RE.lastIndex = 0;
    let match;
    let lastIdx = 0;
    let frag = null;

    while ((match = RAW_MATH_RE.exec(raw)) !== null) {
      const token = match[0];
      let latex = '';
      let displayMode = false;

      if (token.startsWith('$$') && token.endsWith('$$')) {
        latex = token.slice(2, -2).trim();
        displayMode = true;
      } else if (token.startsWith('\\[') && token.endsWith('\\]')) {
        latex = token.slice(2, -2).trim();
        displayMode = true;
      } else if (token.startsWith('\\(') && token.endsWith('\\)')) {
        latex = token.slice(2, -2).trim();
        displayMode = false;
      } else if (token.startsWith('$') && token.endsWith('$')) {
        const afterChar = raw[match.index + token.length] || '';
        const inner = token.slice(1, -1).trim();
        // Reject currency pairs like "$5 ($10)" (digit immediately after closing $)
        // or "$50 and $20" (leading digits + prose words without TeX operators).
        if (/^\d/.test(afterChar)) continue;
        if (/^\d[\d,.]*\s+[A-Za-z\u4e00-\u9fff]/.test(inner) && !/[\\^_=+*/<>]/.test(inner)) continue;
        latex = inner;
        displayMode = false;
      }
      if (!latex) continue;

      if (!frag) frag = document.createDocumentFragment();
      if (match.index > lastIdx) {
        frag.appendChild(document.createTextNode(raw.slice(lastIdx, match.index)));
      }

      const span = document.createElement(displayMode ? 'div' : 'span');
      span.className = displayMode ? 'recolo-math-display' : 'recolo-math-inline';
      span.setAttribute('data-latex', latex);
      renderMathElement(span);
      frag.appendChild(span);

      lastIdx = match.index + token.length;
    }

    if (frag) {
      if (lastIdx < raw.length) {
        frag.appendChild(document.createTextNode(raw.slice(lastIdx)));
      }
      textNode.replaceWith(frag);
    }
  }
}

/* --------------------------------------------------------------------------
   Custom Interactive Audio Player Pills
   -------------------------------------------------------------------------- */
function formatClock(secs, { subSecond = false, isDuration = false } = {}) {
  if (!Number.isFinite(secs) || secs < 0) return subSecond ? '0.0s' : '0:00';
  if (subSecond) {
    const val = isDuration ? Math.max(0.1, Math.round(secs * 10) / 10) : Math.round(secs * 10) / 10;
    return `${val.toFixed(1)}s`;
  }
  const total = isDuration ? Math.max(1, Math.round(secs)) : Math.floor(secs);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function buildAudioPlayers(audioItems, lang, vaultMediaBase, preload = 'metadata') {
  const list = document.createElement('div');
  list.className = 'rc-audio-list';

  /** @type {Array<{ audio: HTMLAudioElement, replay: () => void, stop: () => void }>} */
  const controllers = [];
  const seen = new Set();

  for (const item of audioItems) {
    const rawPath = typeof item === 'string' ? item : (item?.src || item?.path || item?.file || '');
    // RPC strings are literal filenames, whereas embedded src attributes
    // are URLs. Deduplicate after encoding so "%20" and a space stay distinct.
    const src = normalizeMediaUrl(rawPath, vaultMediaBase, typeof item === 'string');
    if (!src || seen.has(src)) continue;
    seen.add(src);
    const displayLabel = item?.name || audioDisplayName(src);

    const audio = new Audio();
    audio.preload = preload;
    audio.src = src;

    const pill = document.createElement('div');
    pill.className = 'rc-audio-pill';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'rc-audio-play';
    playBtn.setAttribute('aria-label', pick(lang, '播放音频', 'Play audio'));
    playBtn.innerHTML = icon('play', 14);

    const trackWrap = document.createElement('div');
    trackWrap.className = 'rc-audio-track-wrap';

    const meta = document.createElement('div');
    meta.className = 'rc-audio-meta';

    const nameEl = document.createElement('span');
    nameEl.className = 'rc-audio-name';
    nameEl.textContent = displayLabel;
    nameEl.title = displayLabel;

    const timeEl = document.createElement('span');
    timeEl.className = 'rc-audio-time';
    timeEl.textContent = '0:00 / --:--';

    meta.append(nameEl, timeEl);

    const scrub = document.createElement('div');
    scrub.className = 'rc-audio-scrub';
    scrub.setAttribute('role', 'slider');
    scrub.setAttribute('tabindex', '0');
    scrub.setAttribute('aria-label', pick(lang, '音频进度', 'Audio progress'));
    scrub.setAttribute('aria-valuemin', '0');
    scrub.setAttribute('aria-valuemax', '100');
    scrub.setAttribute('aria-valuenow', '0');

    const scrubTrack = document.createElement('div');
    scrubTrack.className = 'rc-audio-scrub-track';
    const scrubFill = document.createElement('div');
    scrubFill.className = 'rc-audio-scrub-fill';
    scrubTrack.appendChild(scrubFill);
    scrub.appendChild(scrubTrack);

    trackWrap.append(meta, scrub);

    let speedIdx = 0;
    const speedBtn = document.createElement('button');
    speedBtn.type = 'button';
    speedBtn.className = 'rc-audio-speed';
    speedBtn.textContent = '1×';
    speedBtn.setAttribute('aria-label', pick(lang, '切换播放倍速', 'Playback speed'));

    pill.append(playBtn, trackWrap, speedBtn);
    list.appendChild(pill);

    const syncUI = () => {
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      const cur = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;
      scrubFill.style.width = `${pct}%`;
      scrub.setAttribute('aria-valuenow', String(Math.round(pct)));
      const subSecond = dur > 0 && dur < 1;
      timeEl.textContent = dur > 0
        ? `${formatClock(cur, { subSecond })} / ${formatClock(dur, { subSecond, isDuration: true })}`
        : `${formatClock(cur)} / --:--`;
      const playing = !audio.paused && !audio.ended;
      pill.classList.toggle('is-playing', playing);
      playBtn.innerHTML = icon(playing ? 'pause' : 'play', 14);
      playBtn.setAttribute('aria-label', playing ? pick(lang, '暂停音频', 'Pause audio') : pick(lang, '播放音频', 'Play audio'));
    };

    const startPlay = () => {
      if (activeAudioEl && activeAudioEl !== audio) {
        try {
          activeAudioEl.pause();
        } catch (_err) { /* ignore */ }
      }
      activeAudioEl = audio;
      audio.playbackRate = SPEED_STEPS[speedIdx];
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => { syncUI(); });
      }
      syncUI();
    };

    const stop = () => {
      try {
        audio.pause();
        audio.currentTime = 0;
      } catch (_err) { /* ignore */ }
      if (activeAudioEl === audio) activeAudioEl = null;
      syncUI();
    };

    const replay = () => {
      try {
        audio.currentTime = 0;
      } catch (_err) { /* ignore */ }
      startPlay();
    };

    playBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (audio.paused || audio.ended) {
        if (audio.ended) audio.currentTime = 0;
        startPlay();
      } else {
        audio.pause();
        syncUI();
      }
    });

    speedBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      speedIdx = (speedIdx + 1) % SPEED_STEPS.length;
      const rate = SPEED_STEPS[speedIdx];
      audio.playbackRate = rate;
      speedBtn.textContent = `${rate}×`;
    });

    const seekFromClientX = (clientX) => {
      const rect = scrub.getBoundingClientRect();
      if (rect.width <= 0 || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      audio.currentTime = ratio * audio.duration;
      syncUI();
    };

    let scrubbing = false;
    scrub.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      scrubbing = true;
      scrub.setPointerCapture?.(ev.pointerId);
      seekFromClientX(ev.clientX);
    });
    scrub.addEventListener('pointermove', (ev) => {
      if (!scrubbing) return;
      seekFromClientX(ev.clientX);
    });
    scrub.addEventListener('pointerup', (ev) => {
      scrubbing = false;
      scrub.releasePointerCapture?.(ev.pointerId);
    });
    scrub.addEventListener('keydown', (ev) => {
      if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
      if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        audio.currentTime = Math.min(audio.duration, audio.currentTime + 2);
        syncUI();
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        audio.currentTime = Math.max(0, audio.currentTime - 2);
        syncUI();
      }
    });

    audio.addEventListener('loadedmetadata', syncUI);
    audio.addEventListener('timeupdate', syncUI);
    audio.addEventListener('play', syncUI);
    audio.addEventListener('pause', syncUI);
    audio.addEventListener('ended', () => {
      if (activeAudioEl === audio) activeAudioEl = null;
      syncUI();
    });

    controllers.push({ audio, replay, stop });
  }

  return { list, controllers };
}

/* --------------------------------------------------------------------------
   Defense-in-Depth DOM Sanitizer + Media Rewriter
   -------------------------------------------------------------------------- */
function sanitizeAndRewriteDom(fragment, vaultMediaBase) {
  // Remove active/embedded dangerous tags if any slipped through
  const forbidden = fragment.querySelectorAll('script, iframe, object, embed, form, base, meta, link');
  for (const el of forbidden) el.remove();

  /** @type {string[]} */
  const extractedAudio = [];
  const hintAudio = new Map();

  const all = fragment.querySelectorAll('*');
  for (const el of all) {
    // Strip inline event handlers and javascript: hrefs
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === 'href' || name === 'xlink:href') {
        const compact = attr.value.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
        if (compact.startsWith('javascript:') || compact.startsWith('vbscript:') || compact.startsWith('data:')) {
          el.removeAttribute(attr.name);
        }
      }
    }

    const tag = el.tagName;
    if (tag === 'IMG' || tag === 'VIDEO' || tag === 'SOURCE') {
      const rawSrc = el.getAttribute('src');
      if (rawSrc) {
        const rewritten = normalizeMediaUrl(rawSrc, vaultMediaBase);
        if (rewritten) el.setAttribute('src', rewritten);
        else el.removeAttribute('src');
      }
      if (tag === 'IMG') {
        el.setAttribute('loading', 'lazy');
        el.setAttribute('decoding', 'async');
      }
    } else if (tag === 'AUDIO') {
      const rawSrc = el.getAttribute('src') || el.querySelector('source')?.getAttribute('src') || '';
      const hint = el.closest('details.recolo-hint');
      if (rawSrc && hint) {
        if (!hintAudio.has(hint)) hintAudio.set(hint, new Set());
        hintAudio.get(hint).add(rawSrc);
      } else if (rawSrc) extractedAudio.push(rawSrc);
      el.remove();
    } else if (tag === 'A') {
      el.setAttribute('rel', 'noopener noreferrer');
      if (el.getAttribute('href')?.startsWith('http')) {
        el.setAttribute('target', '_blank');
      }
    }
  }

  return { extractedAudio, hintAudio };
}

/* --------------------------------------------------------------------------
   Public API
   -------------------------------------------------------------------------- */

/**
 * Stop any currently playing audio bound inside `containerEl` and release its controllers.
 * @param {HTMLElement | null} containerEl
 */
export function stopCardAudio(containerEl) {
  if (!containerEl) return;
  const reg = surfaceAudioRegistry.get(containerEl);
  if (reg) {
    reg.stopAll();
    surfaceAudioRegistry.delete(containerEl);
  }
}

/**
 * Stop and release all mounted card audio players across the entire document.
 */
export function stopAllCardAudio() {
  for (const controllers of [...mountedControllerSets]) {
    for (const c of controllers) c.stop();
    mountedControllerSets.delete(controllers);
  }
  if (activeAudioEl) {
    try {
      activeAudioEl.pause();
      activeAudioEl.currentTime = 0;
    } catch (_err) { /* ignore */ }
    activeAudioEl = null;
  }
}

/**
 * Replay the first custom audio player inside `containerEl` (for `R` hotkey).
 * @param {HTMLElement | null} containerEl
 * @returns {boolean} true if an audio clip was found and triggered
 */
export function replayCardAudio(containerEl) {
  if (!containerEl) return false;
  const reg = surfaceAudioRegistry.get(containerEl);
  return reg ? reg.replayFirst() : false;
}

/**
 * Mount a rendered Recolo card (HTML + scoped CSS + KaTeX + custom audio players) into `containerEl`.
 * @param {HTMLElement | null} containerEl
 * @param {{
 *   html?: string,
 *   css?: string,
 *   audio?: Array<string | { src?: string, path?: string, name?: string }>,
 *   lang?: string,
 *   side?: 'front' | 'back',
 *   vaultMediaBase?: string,
 *   autoPlay?: boolean,
 * }} [options]
 */
export function renderCardInto(containerEl, options = {}) {
  if (!containerEl) return;

  const {
    html = '',
    css = '',
    audio = [],
    lang = 'zh',
    side = 'front',
    vaultMediaBase = '/media/',
    autoPlay = false,
  } = options;

  // Clean up any existing audio players before remounting
  stopCardAudio(containerEl);

  const surface = document.createElement('div');
  surface.className = 'recolo-card-surface rc-enter';
  surface.dataset.side = side;

  // 1. Scoped author CSS
  const scopedCss = scopeCardCss(css, '.recolo-note-scope');
  if (scopedCss) {
    const styleEl = document.createElement('style');
    styleEl.setAttribute('data-recolo-card-css', '1');
    styleEl.textContent = scopedCss;
    surface.appendChild(styleEl);
  }

  // 2. Sanitized HTML content with media URL rewriting
  const scope = document.createElement('div');
  scope.className = 'recolo-note-scope';
  scope.lang = lang === 'en' ? 'en' : 'zh-Hans';

  const tpl = document.createElement('template');
  tpl.innerHTML = String(html || '');
  const { extractedAudio, hintAudio } = sanitizeAndRewriteDom(tpl.content, vaultMediaBase);
  scope.appendChild(tpl.content);

  // 3. Offline KaTeX math typesetting
  typesetScope(scope);

  surface.appendChild(scope);

  // 4. Deduplicated custom audio player pills
  const mergedAudio = [...(Array.isArray(audio) ? audio : []), ...extractedAudio.map(src => ({ src }))];
  const { list, controllers } = buildAudioPlayers(mergedAudio, lang, vaultMediaBase);
  // Autoplay and the R shortcut only target recordings from the visible side.
  const firstController = controllers[0];
  if (firstController) surface.appendChild(list);
  for (const [hint, paths] of hintAudio) {
    const clips = buildAudioPlayers(Array.from(paths, src => ({ src })), lang, vaultMediaBase, 'none');
    if (!clips.controllers.length) continue;
    (hint.querySelector('.recolo-hint-body') || hint).appendChild(clips.list);
    hint.addEventListener('toggle', () => {
      if (!hint.open) for (const clip of clips.controllers) clip.stop();
    });
    controllers.push(...clips.controllers);
  }
  if (controllers.length) {
    mountedControllerSets.add(controllers);
    surfaceAudioRegistry.set(containerEl, {
      stopAll: () => {
        for (const c of controllers) c.stop();
        mountedControllerSets.delete(controllers);
      },
      replayFirst: () => {
        if (!firstController) return false;
        firstController.replay();
        return true;
      },
    });
  }

  containerEl.replaceChildren(surface);

  if (autoPlay && firstController) {
    requestAnimationFrame(() => {
      if (containerEl.isConnected) {
        firstController.replay();
      }
    });
  }
}

/**
 * Compute an aligned monospace character-level diff HTML block (`.recolo-type-diff`)
 * matching Recolo's `.typeGood`, `.typeBad`, and `.typeMissed` token styling.
 * @param {string} typed
 * @param {string} expected
 * @returns {string}
 */
export function renderTypeDiffHtml(typed, expected) {
  const a = [...String(typed ?? '')];
  const b = [...String(expected ?? '')];

  if (a.length === 0 && b.length === 0) {
    return '';
  }

  // Fast exact match
  if (a.join('') === b.join('')) {
    return `<div class="recolo-type-diff"><div class="recolo-type-diff-row"><span class="typeGood">${escapeHtml(b.join(''))}</span></div></div>`;
  }

  // Standard LCS dynamic programming (guard against pathological huge strings)
  const MAX_LEN = 256;
  const sa = a.slice(0, MAX_LEN);
  const sb = b.slice(0, MAX_LEN);
  const n = sa.length;
  const m = sb.length;

  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (sa[i] === sb[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }

  /** @type {Array<{ cls: string, text: string }>} */
  const typedRuns = [];
  /** @type {Array<{ cls: string, text: string }>} */
  const expectedRuns = [];

  const pushRun = (arr, cls, ch) => {
    const last = arr[arr.length - 1];
    if (last && last.cls === cls) last.text += ch;
    else arr.push({ cls, text: ch });
  };

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (sa[i] === sb[j]) {
      pushRun(typedRuns, 'typeGood', sa[i]);
      pushRun(expectedRuns, 'typeGood', sb[j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      pushRun(typedRuns, 'typeBad', sa[i]);
      i++;
    } else {
      pushRun(expectedRuns, 'typeMissed', sb[j]);
      j++;
    }
  }
  while (i < n) pushRun(typedRuns, 'typeBad', sa[i++]);
  while (j < m) pushRun(expectedRuns, 'typeMissed', sb[j++]);

  const renderRuns = (runs) =>
    runs.map((r) => `<span class="${r.cls}">${escapeHtml(r.text)}</span>`).join('');

  return (
    `<div class="recolo-type-diff">` +
    (typedRuns.length > 0 ? `<div class="recolo-type-diff-row">${renderRuns(typedRuns)}</div>` : '') +
    (typedRuns.length > 0 && expectedRuns.length > 0 ? `<div class="recolo-type-diff-sep"></div>` : '') +
    (expectedRuns.length > 0 ? `<div class="recolo-type-diff-row">${renderRuns(expectedRuns)}</div>` : '') +
    `</div>`
  );
}
