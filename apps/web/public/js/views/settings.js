/**
 * Recolo Settings, FSRS-7 Optimizer & Vault Health Studio
 * Sections:
 *  1. Appearance & Experience (Language, Theme, Reduced Motion, Compact Focus, Auto-Play Audio)
 *  2. Study Day & Limits (Rollover Hour, System Timezone, Default Deck Limits)
 *  3. Scheduler & Calibration (Desired Retention, FSRS-7 Fit Evaluator/Optimizer, Hybrid RWKV .gguf)
 *  4. Data & Backup (.apkg Import/Export, Full Backup/Restore, Media Health Check, Demo Vault)
 */

import { store } from '../store.js';
import { t, pick, formatDeckPath } from '../i18n.js';
import { icon } from '../icons.js';
import { isCloud } from '../rpc.js';
import { escapeHtml, escapeAttr, openConfirmModal, openLimitsModal } from './shell.js';

const COMPACT_FOCUS_KEY = 'recolo.web.compactFocus.v1';

const SETTINGS_SECTIONS = [
  { id: 'appearance', icon: 'sun', zh: '外观与体验', en: 'Appearance', shortZh: '外观', shortEn: 'Display' },
  { id: 'study-day', icon: 'clock', zh: '学习日与限额', en: 'Study Day & Limits', shortZh: '学习', shortEn: 'Study' },
  { id: 'scheduler', icon: 'cpu', zh: '调度与校准', en: 'Scheduler & FSRS-7', shortZh: '调度', shortEn: 'FSRS' },
  { id: 'data', icon: 'database', zh: '数据与备份', en: 'Data & Backup', shortZh: '数据', shortEn: 'Data' },
];
const VALID_SECTION_IDS = new Set(SETTINGS_SECTIONS.map((s) => s.id));

let wiredContainer = null;
let currentActions = null;
let lastRenderSig = '';
let rebuilding = false;
let cancelRebuildRequested = false;
let activeSectionId = SETTINGS_SECTIONS[0].id;
let scrollSpyRaf = 0;
let scrollSpyLockUntil = 0;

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

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Approximate relative FSRS interval multiplier vs 90% retention for live slider feedback.
 */
function estimateRetentionIntervalRatio(r) {
  const clamped = Math.max(0.70, Math.min(0.98, Number(r) || 0.90));
  const decay = -0.5;
  const factor = Math.pow(0.9, 1 / decay) - 1;
  const num = Math.pow(clamped, 1 / decay) - 1;
  return factor > 0 ? Math.round((num / factor) * 100) / 100 : 1.0;
}

function shouldReduceMotion() {
  if (store.get().reducedMotion) return true;
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch (_err) {
    return false;
  }
}

function getStickyNavOffset(containerEl) {
  const nav = containerEl.querySelector('.settings-nav');
  if (!nav) return 16;
  const navStyle = window.getComputedStyle(nav);
  // Horizontal top pill bar mode (< 920px): top is 0 and full nav height overlays top edge
  if (navStyle.position === 'sticky' && parseFloat(navStyle.top) <= 2) {
    return Math.ceil(nav.getBoundingClientRect().height) + 12;
  }
  return 20;
}

function ensureNavItemVisible(containerEl, sectionId) {
  const nav = containerEl.querySelector('.settings-nav');
  if (!nav) return;
  const btn = nav.querySelector(`[data-settings-jump="${sectionId}"]`);
  if (!btn) return;
  if (nav.scrollHeight > nav.clientHeight + 1) {
    const nRect = nav.getBoundingClientRect();
    const bRect = btn.getBoundingClientRect();
    const pad = 10;
    if (bRect.top < nRect.top + pad) {
      nav.scrollTop -= (nRect.top + pad - bRect.top);
    } else if (bRect.bottom > nRect.bottom - pad) {
      nav.scrollTop += (bRect.bottom - (nRect.bottom - pad));
    }
  }
}

function applyActiveNav(containerEl, sectionId, { scrollPill = false } = {}) {
  if (!VALID_SECTION_IDS.has(sectionId)) return;
  activeSectionId = sectionId;
  const buttons = containerEl.querySelectorAll('[data-settings-jump]');
  for (const btn of buttons) {
    const isActive = btn.getAttribute('data-settings-jump') === sectionId;
    btn.classList.toggle('is-active', isActive);
    if (isActive) {
      btn.setAttribute('aria-current', 'location');
    } else {
      btn.removeAttribute('aria-current');
    }
  }
  if (scrollPill) {
    ensureNavItemVisible(containerEl, sectionId);
  }
}

function jumpToSettingsSection(containerEl, sectionId) {
  if (!VALID_SECTION_IDS.has(sectionId)) return;
  const target = containerEl.querySelector(`#settings-sec-${sectionId}`);
  if (!target) return;

  applyActiveNav(containerEl, sectionId, { scrollPill: true });

  const reduce = shouldReduceMotion();
  const containerRect = containerEl.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const offset = getStickyNavOffset(containerEl);
  const maxScroll = Math.max(0, containerEl.scrollHeight - containerEl.clientHeight);
  const desiredTop = Math.max(0, Math.min(maxScroll, containerEl.scrollTop + (targetRect.top - containerRect.top) - offset));

  scrollSpyLockUntil = Date.now() + (reduce ? 80 : 600);
  if (typeof containerEl.scrollTo === 'function') {
    containerEl.scrollTo({ top: desiredTop, behavior: reduce ? 'auto' : 'smooth' });
  } else {
    containerEl.scrollTop = desiredTop;
  }
}

function syncScrollSpy(containerEl) {
  const page = containerEl.querySelector('[data-settings-page="1"]');
  if (!page) return;
  if (Date.now() < scrollSpyLockUntil) return;

  const sections = [...page.querySelectorAll('[data-settings-section]')];
  if (sections.length === 0) return;

  const maxScroll = containerEl.scrollHeight - containerEl.clientHeight;
  let nextId = sections[0].getAttribute('data-settings-section') || SETTINGS_SECTIONS[0].id;

  if (maxScroll > 4 && containerEl.scrollTop >= maxScroll - 24) {
    nextId = sections[sections.length - 1].getAttribute('data-settings-section') || nextId;
  } else if (containerEl.scrollTop > 4) {
    const containerTop = containerEl.getBoundingClientRect().top;
    const threshold = containerTop + getStickyNavOffset(containerEl) + 28;
    for (const sec of sections) {
      if (sec.getBoundingClientRect().top <= threshold) {
        nextId = sec.getAttribute('data-settings-section') || nextId;
      } else {
        break;
      }
    }
  }

  if (nextId !== activeSectionId) {
    applyActiveNav(containerEl, nextId, { scrollPill: true });
  }
}

function buildFocusSelector(el) {
  if (!(el instanceof HTMLElement)) return null;
  if (el.id) {
    const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(el.id)
      : el.id.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
    return `#${escapedId}`;
  }
  for (const attr of [
    'data-set-lang',
    'data-set-theme',
    'data-scheduler-mode',
    'data-action',
    'data-settings-jump',
  ]) {
    const val = el.getAttribute(attr);
    if (val !== null) {
      const escapedVal = String(val).replaceAll('\\', '\\\\').replaceAll('"', '\\"');
      return `[${attr}="${escapedVal}"]`;
    }
  }
  return null;
}

function captureViewSnapshot(containerEl) {
  const nav = containerEl.querySelector('.settings-nav');
  const navList = containerEl.querySelector('.settings-nav-list');
  const activeEl = document.activeElement;
  let focus = null;

  if (activeEl instanceof HTMLElement && containerEl.contains(activeEl)) {
    const selector = buildFocusSelector(activeEl);
    if (selector) {
      focus = {
        selector,
        selStart: (activeEl instanceof HTMLInputElement && typeof activeEl.selectionStart === 'number')
          ? activeEl.selectionStart
          : null,
        selEnd: (activeEl instanceof HTMLInputElement && typeof activeEl.selectionEnd === 'number')
          ? activeEl.selectionEnd
          : null,
      };
    }
  }

  return {
    scrollTop: containerEl.scrollTop,
    navScrollTop: nav ? nav.scrollTop : 0,
    navScrollLeft: navList ? navList.scrollLeft : 0,
    focus,
  };
}

function restoreViewSnapshot(containerEl, snap) {
  if (!snap) return;
  containerEl.scrollTop = snap.scrollTop;

  const nav = containerEl.querySelector('.settings-nav');
  if (nav) nav.scrollTop = snap.navScrollTop;

  const navList = containerEl.querySelector('.settings-nav-list');
  if (navList) navList.scrollLeft = snap.navScrollLeft;

  if (snap.focus?.selector) {
    const nextEl = containerEl.querySelector(snap.focus.selector);
    if (nextEl instanceof HTMLElement) {
      try {
        nextEl.focus({ preventScroll: true });
      } catch (_err) {
        nextEl.focus();
      }
      if (
        nextEl instanceof HTMLInputElement &&
        snap.focus.selStart !== null &&
        snap.focus.selEnd !== null &&
        nextEl.type !== 'range' &&
        nextEl.type !== 'number' &&
        nextEl.type !== 'file'
      ) {
        try {
          nextEl.setSelectionRange(snap.focus.selStart, snap.focus.selEnd);
        } catch (_err) { /* ignore */ }
      }
    }
  }
}

function wireSettingsEvents(containerEl) {
  if (wiredContainer === containerEl) return;
  wiredContainer = containerEl;

  const unlockScrollSpy = () => {
    scrollSpyLockUntil = 0;
  };
  containerEl.addEventListener('wheel', unlockScrollSpy, { passive: true });
  containerEl.addEventListener('touchstart', unlockScrollSpy, { passive: true });
  containerEl.addEventListener('scrollend', unlockScrollSpy, { passive: true });

  containerEl.addEventListener('scroll', () => {
    if (scrollSpyRaf) return;
    scrollSpyRaf = window.requestAnimationFrame(() => {
      scrollSpyRaf = 0;
      syncScrollSpy(containerEl);
    });
  }, { passive: true });

  containerEl.addEventListener('input', (ev) => {
    const target = ev.target;
    if (target instanceof HTMLInputElement && target.id === 'range-desired-retention') {
      const pct = Number(target.value || 90);
      const valEl = containerEl.querySelector('[data-retention-live-val]');
      const ratioEl = containerEl.querySelector('[data-retention-live-ratio]');
      if (valEl) valEl.textContent = `${pct}%`;
      if (ratioEl) {
        const ratio = estimateRetentionIntervalRatio(pct / 100);
        ratioEl.textContent = `×${ratio.toFixed(2)}`;
      }
    }
  });

  containerEl.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;

    const jumpBtn = target.closest('[data-settings-jump]');
    if (jumpBtn) {
      ev.preventDefault();
      const secId = jumpBtn.getAttribute('data-settings-jump');
      if (secId) jumpToSettingsSection(containerEl, secId);
      return;
    }

    if (!currentActions) return;
    const state = store.get();
    const lang = state.lang;
    const meta = state.vault?.meta || {};
    const preset = state.vault?.presets?.[0] || null;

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

    if (target.closest('#toggle-auto-audio')) {
      currentActions.setAutoPlayAudio(!state.autoPlayAudio);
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

    // FSRS-7 Retention & On-Device Optimizer controls
    if (target.closest('#btn-save-preset')) {
      const retSlider = containerEl.querySelector('#range-desired-retention');
      const maxInp = containerEl.querySelector('#input-max-interval');
      const desired = Math.max(70, Math.min(97, Number(retSlider?.value || 90))) / 100;
      const maxDays = Math.max(1, Math.min(36500, parseInt(maxInp?.value || '36500', 10) || 36500));
      currentActions.updatePreset({
        ...(preset?.uid ? { preset_uid: preset.uid } : {}),
        desired_retention: desired,
        max_interval_days: maxDays,
      });
      return;
    }

    if (target.closest('#btn-fsrs-evaluate')) {
      currentActions.evaluateFsrs({ presetUid: preset?.uid || '', optimize: false, apply: false });
      return;
    }

    if (target.closest('#btn-fsrs-optimize')) {
      currentActions.evaluateFsrs({ presetUid: preset?.uid || '', optimize: true, apply: true });
      return;
    }

    if (target.closest('#btn-fsrs-reset')) {
      openConfirmModal({
        title: t(lang, 'settings.resetFsrs'),
        description: pick(
          lang,
          '将当前预设的 34 维 FSRS-7 权重恢复为内置默认参数。',
          'Restore all 34 FSRS-7 weights on the active preset to built-in defaults.'
        ),
        confirmLabel: t(lang, 'common.confirm'),
        onConfirm: () => currentActions.updatePreset({
          ...(preset?.uid ? { preset_uid: preset.uid } : {}),
          reset_defaults: true,
        }),
      });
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

    // Media Health Check
    if (target.closest('#btn-media-check')) {
      currentActions.checkMediaHealth({ deleteUnused: false });
      return;
    }

    if (target.closest('#btn-media-clean')) {
      const unusedCount = Number(state.settingsUi?.mediaHealth?.unused_files?.length || 0);
      openConfirmModal({
        title: t(lang, 'settings.cleanMedia'),
        description: pick(
          lang,
          `将从媒体目录中移除 ${unusedCount} 个未被任何卡片引用的孤立文件。`,
          `Remove ${unusedCount} unreferenced media file(s) from the vault media directory.`
        ),
        confirmLabel: t(lang, 'common.delete'),
        danger: true,
        onConfirm: () => currentActions.checkMediaHealth({ deleteUnused: true }),
      });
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
            'This loads demo decks, math/cloze/audio cards, and 45-day review history into the vault.'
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

function renderSectionHead(iconName, titleText) {
  return `
    <div class="settings-section-head">
      <span class="settings-section-icon" aria-hidden="true">${icon(iconName, 15)}</span>
      <h2 class="settings-section-title">${escapeHtml(titleText)}</h2>
    </div>
  `;
}

/**
 * Render Settings & Vault Studio into `containerEl`.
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
  const preset = state.vault?.presets?.[0] || null;
  const sui = state.settingsUi || {};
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

  // Fast path: update RWKV rebuild progress bar in-place without rebuilding Settings DOM!
  const existingPage = containerEl.querySelector('[data-settings-page="1"]');
  const baseSig = `${lang}|${state.theme}|${state.reducedMotion}|${state.autoPlayAudio}|${compactFocus}|${rolloverHour}|${followTz}|${activeScheduler}|${rwkvStatus}|${rwkvModel}|${rebuilding}|${decks.length}|${defaultDeck?.full_path}|${defaultDeck?.new_limit}|${defaultDeck?.review_limit}|${preset?.desired_retention}|${preset?.max_interval_days}|${sui.fsrsBusy}|${sui.fsrsEval ? `${sui.fsrsEval.evaluated_reviews}:${sui.fsrsEval.log_loss_after}:${sui.fsrsEval.applied}` : ''}|${sui.mediaBusy}|${sui.mediaHealth ? `${sui.mediaHealth.total_files_on_disk}:${sui.mediaHealth.unused_files?.length}:${sui.mediaHealth.deleted_unused}` : ''}|${state.vault?.vault_path || ''}`;

  if (existingPage && baseSig === lastRenderSig) {
    const countEl = existingPage.querySelector('[data-rebuild-count]');
    const fillEl = existingPage.querySelector('[data-rebuild-fill]');
    if (countEl) countEl.textContent = `${rebuildDone} / ${rebuildTotal} (${rebuildPct}%)`;
    if (fillEl instanceof HTMLElement) fillEl.style.width = `${rebuildPct}%`;
    return;
  }

  // Capture focus & scroll positions before re-rendering an already-mounted Settings view.
  const viewSnap = existingPage ? captureViewSnapshot(containerEl) : null;
  if (!existingPage && containerEl.scrollTop <= 4) {
    activeSectionId = SETTINGS_SECTIONS[0].id;
  } else if (!VALID_SECTION_IDS.has(activeSectionId)) {
    activeSectionId = SETTINGS_SECTIONS[0].id;
  }
  lastRenderSig = baseSig;

  const navItemsHtml = SETTINGS_SECTIONS.map((sec) => {
    const label = pick(lang, sec.zh, sec.en);
    const shortLabel = pick(lang, sec.shortZh, sec.shortEn);
    const isActive = sec.id === activeSectionId;
    return `
      <button type="button" class="settings-nav-item${isActive ? ' is-active' : ''}" data-settings-jump="${sec.id}" title="${escapeAttr(label)}" aria-label="${escapeAttr(label)}"${isActive ? ' aria-current="location"' : ''}>
        ${icon(sec.icon, 15)}
        <span class="settings-nav-text-full" aria-hidden="true">${escapeHtml(label)}</span>
        <span class="settings-nav-text-short" aria-hidden="true">${escapeHtml(shortLabel)}</span>
      </button>
    `;
  }).join('');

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

  const desiredRetPct = Math.round(Number(preset?.desired_retention ?? 0.90) * 100);
  const maxIvlDays = Number(preset?.max_interval_days ?? 36500);
  const ivlRatio = Number(preset?.interval_ratio_vs_90 ?? estimateRetentionIntervalRatio(desiredRetPct / 100));

  const fe = sui.fsrsEval;
  const fsrsMetricsHtml = fe
    ? `
      <div class="fsrs-metrics-grid" data-fsrs-eval-result>
        <div class="fsrs-metric-box">
          <span class="fsrs-metric-lbl">${escapeHtml(pick(lang, '评估样本', 'Reviews'))}</span>
          <span class="fsrs-metric-val">${Number(fe.evaluated_reviews || 0)}</span>
        </div>
        <div class="fsrs-metric-box">
          <span class="fsrs-metric-lbl">Log-Loss</span>
          <span class="fsrs-metric-val">${Number(fe.log_loss_before || 0).toFixed(4)}${fe.optimized ? ` → ${Number(fe.log_loss_after || 0).toFixed(4)}` : ''}</span>
        </div>
        <div class="fsrs-metric-box">
          <span class="fsrs-metric-lbl">RMSE</span>
          <span class="fsrs-metric-val">${Number(fe.rmse_before || 0).toFixed(4)}${fe.optimized ? ` → ${Number(fe.rmse_after || 0).toFixed(4)}` : ''}</span>
        </div>
        <div class="fsrs-metric-box">
          <span class="fsrs-metric-lbl">${escapeHtml(pick(lang, '实测 / 预测保持率', 'Actual / Pred'))}</span>
          <span class="fsrs-metric-val">${(Number(fe.empirical_retention || 0) * 100).toFixed(1)}% / ${(Number((fe.optimized ? fe.predicted_retention_after : fe.predicted_retention_before) || 0) * 100).toFixed(1)}%</span>
        </div>
      </div>
    `
    : '';

  const mh = sui.mediaHealth;
  const unusedCount = Number(mh?.unused_files?.length || 0);
  const missingCount = Number(mh?.missing_files?.length || 0);
  const mediaHealthHtml = mh
    ? `
      <div class="fsrs-metrics-grid" data-media-health-result>
        <div class="fsrs-metric-box">
          <span class="fsrs-metric-lbl">${escapeHtml(pick(lang, '磁盘文件', 'On Disk'))}</span>
          <span class="fsrs-metric-val">${Number(mh.total_files_on_disk || 0)} (${escapeHtml(formatBytes(mh.total_bytes_on_disk))})</span>
        </div>
        <div class="fsrs-metric-box">
          <span class="fsrs-metric-lbl">${escapeHtml(pick(lang, '已引用', 'Referenced'))}</span>
          <span class="fsrs-metric-val">${Number(mh.referenced_count || 0)}</span>
        </div>
        <div class="fsrs-metric-box">
          <span class="fsrs-metric-lbl">${escapeHtml(pick(lang, '缺失引用', 'Missing'))}</span>
          <span class="fsrs-metric-val ${missingCount > 0 ? 'settings-metric-danger' : 'settings-metric-ok'}">${missingCount}</span>
        </div>
        <div class="fsrs-metric-box">
          <span class="fsrs-metric-lbl">${escapeHtml(pick(lang, '未引用文件', 'Unused'))}</span>
          <span class="fsrs-metric-val ${unusedCount > 0 ? 'settings-metric-warn' : 'settings-metric-ok'}">${unusedCount}</span>
        </div>
      </div>
    `
    : '';

  containerEl.innerHTML = `
    <div class="page-container settings-page" data-settings-page="1">
      <div class="settings-layout">

        <nav class="settings-nav" aria-label="${escapeAttr(pick(lang, '设置分区导航', 'Settings sections'))}">
          <div class="settings-nav-label" aria-hidden="true">${escapeHtml(pick(lang, '设置分区', 'Sections'))}</div>
          <div class="settings-nav-list">
            ${navItemsHtml}
          </div>
        </nav>

        <div class="settings-sections settings-shell">

          <!-- 1. Appearance & Experience -->
          <section id="settings-sec-appearance" class="settings-section" data-settings-section="appearance">
            ${renderSectionHead('sun', pick(lang, '外观与体验', 'Appearance'))}
            <div class="settings-card">
              <div class="settings-row settings-row--control">
                <div class="settings-row-info">
                  <div class="settings-row-title">${escapeHtml(t(lang, 'settings.language'))}</div>
                  <div class="settings-row-desc">${escapeHtml(t(lang, 'settings.languageDesc'))}</div>
                </div>
                <div class="settings-row-control">
                  <div class="segmented" role="group" aria-label="${escapeAttr(t(lang, 'settings.language'))}">
                    <button type="button" class="segmented-item${lang === 'zh' ? ' is-active' : ''}" data-set-lang="zh" aria-pressed="${lang === 'zh' ? 'true' : 'false'}">简体中文</button>
                    <button type="button" class="segmented-item${lang === 'en' ? ' is-active' : ''}" data-set-lang="en" aria-pressed="${lang === 'en' ? 'true' : 'false'}">English</button>
                  </div>
                </div>
              </div>

              <div class="settings-row settings-row--control">
                <div class="settings-row-info">
                  <div class="settings-row-title">${escapeHtml(t(lang, 'settings.theme'))}</div>
                  <div class="settings-row-desc">${escapeHtml(t(lang, 'settings.themeDesc'))}</div>
                </div>
                <div class="settings-row-control">
                  <div class="segmented" role="group" aria-label="${escapeAttr(t(lang, 'settings.theme'))}">
                    <button type="button" class="segmented-item${state.theme === 'light' ? ' is-active' : ''}" data-set-theme="light" aria-pressed="${state.theme === 'light' ? 'true' : 'false'}">
                      ${icon('sun', 13)}
                      <span>${escapeHtml(t(lang, 'settings.themeLight'))}</span>
                    </button>
                    <button type="button" class="segmented-item${state.theme === 'dark' ? ' is-active' : ''}" data-set-theme="dark" aria-pressed="${state.theme === 'dark' ? 'true' : 'false'}">
                      ${icon('moon', 13)}
                      <span>${escapeHtml(t(lang, 'settings.themeDark'))}</span>
                    </button>
                  </div>
                </div>
              </div>

              <div class="settings-row settings-row--inline">
                <div class="settings-row-info">
                  <div class="settings-row-title">${escapeHtml(t(lang, 'settings.reducedMotion'))}</div>
                  <div class="settings-row-desc">${escapeHtml(t(lang, 'settings.reducedMotionDesc'))}</div>
                </div>
                <div class="settings-row-control">
                  <button type="button" id="toggle-reduced-motion" class="toggle-switch${state.reducedMotion ? ' is-on' : ''}" role="switch" aria-checked="${state.reducedMotion ? 'true' : 'false'}" aria-label="${escapeAttr(t(lang, 'settings.reducedMotion'))}"></button>
                </div>
              </div>

              <div class="settings-row settings-row--inline">
                <div class="settings-row-info">
                  <div class="settings-row-title">${escapeHtml(pick(lang, '复习时自动专注', 'Auto-enter focus mode'))}</div>
                  <div class="settings-row-desc">${escapeHtml(pick(lang, '开始复习时自动隐藏侧栏与顶栏', 'Hide chrome when starting a review session'))}</div>
                </div>
                <div class="settings-row-control">
                  <button type="button" id="toggle-compact-focus" class="toggle-switch${compactFocus ? ' is-on' : ''}" role="switch" aria-checked="${compactFocus ? 'true' : 'false'}" aria-label="${escapeAttr(pick(lang, '复习时自动专注', 'Auto focus mode'))}"></button>
                </div>
              </div>

              <div class="settings-row settings-row--inline">
                <div class="settings-row-info">
                  <div class="settings-row-title">${escapeHtml(pick(lang, '自动播放音频', 'Auto-play card audio'))}</div>
                  <div class="settings-row-desc">${escapeHtml(pick(lang, '展示正反面时播放首段音频（R 重播）', 'Play first clip on front/back (press R to replay)'))}</div>
                </div>
                <div class="settings-row-control">
                  <button type="button" id="toggle-auto-audio" class="toggle-switch${state.autoPlayAudio ? ' is-on' : ''}" role="switch" aria-checked="${state.autoPlayAudio ? 'true' : 'false'}" aria-label="${escapeAttr(t(lang, 'review.autoAudio'))}"></button>
                </div>
              </div>
            </div>
          </section>

          <!-- 2. Study Day & Limits -->
          <section id="settings-sec-study-day" class="settings-section" data-settings-section="study-day">
            ${renderSectionHead('clock', pick(lang, '学习日与限额', 'Study Day & Limits'))}
            <div class="settings-card">
              <div class="settings-row settings-row--inline">
                <div class="settings-row-info">
                  <div class="settings-row-title">${escapeHtml(t(lang, 'settings.rollover'))}</div>
                  <div class="settings-row-desc">${escapeHtml(t(lang, 'settings.rolloverDesc'))}</div>
                </div>
                <div class="settings-row-control">
                  <select id="select-rollover-hour" class="select select-sm settings-select-hour" aria-label="${escapeAttr(t(lang, 'settings.rollover'))}">
                    ${hourOptions}
                  </select>
                </div>
              </div>

              <div class="settings-row settings-row--inline">
                <div class="settings-row-info">
                  <div class="settings-row-title">${escapeHtml(t(lang, 'settings.followTz'))}</div>
                  <div class="settings-row-desc">${escapeHtml(t(lang, 'settings.followTzDesc'))}</div>
                </div>
                <div class="settings-row-control">
                  <button type="button" id="toggle-follow-tz" class="toggle-switch${followTz ? ' is-on' : ''}" role="switch" aria-checked="${followTz ? 'true' : 'false'}" aria-label="${escapeAttr(t(lang, 'settings.followTz'))}"></button>
                </div>
              </div>

              ${defaultDeck ? `
                <div class="settings-row settings-row--control">
                  <div class="settings-row-info">
                    <div class="settings-row-title">${escapeHtml(t(lang, 'decks.limits'))} (${escapeHtml(formatDeckPath(defaultDeck.full_path))})</div>
                    <div class="settings-row-desc tabular">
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

          <!-- 3. Scheduler Engine & FSRS-7 Calibration -->
          <section id="settings-sec-scheduler" class="settings-section" data-settings-section="scheduler">
            ${renderSectionHead('cpu', pick(lang, '调度与校准', 'Scheduler & FSRS-7'))}
            <div class="settings-card">
              <div class="settings-row settings-row--stack">
                <div class="settings-row-info">
                  <div class="settings-row-title settings-row-title-group">
                    <span>${escapeHtml(t(lang, 'settings.desiredRetention'))}</span>
                    <span class="pill pill-sm pill-accent tabular" data-retention-live-val>${desiredRetPct}%</span>
                    <span class="pill pill-sm pill-neutral tabular" title="${escapeAttr(pick(lang, '相对 90% 基准的间隔倍率', 'Interval multiplier vs 90% baseline'))}" data-retention-live-ratio>×${ivlRatio.toFixed(2)}</span>
                  </div>
                  <div class="settings-row-desc">${escapeHtml(pick(lang, '调高强化记忆，调低减少每日复习量', 'Higher shortens intervals; lower reduces daily load'))}</div>
                </div>
                <div class="settings-retention-controls">
                  <input id="range-desired-retention" class="range-slider" type="range" min="70" max="97" step="1" value="${desiredRetPct}" aria-label="${escapeAttr(t(lang, 'settings.desiredRetention'))}">
                  <div class="settings-interval-wrap">
                    <input id="input-max-interval" class="input input-sm tabular settings-max-interval-input" type="number" min="1" max="36500" value="${maxIvlDays}" title="${escapeAttr(t(lang, 'settings.maxInterval'))}" aria-label="${escapeAttr(t(lang, 'settings.maxInterval'))}">
                    <span class="settings-unit" aria-hidden="true">${escapeHtml(pick(lang, '天', 'd'))}</span>
                  </div>
                  <button type="button" id="btn-save-preset" class="btn btn-accent btn-sm">${escapeHtml(t(lang, 'common.save'))}</button>
                </div>
              </div>

              <div class="settings-row settings-row--stack">
                <div class="settings-row-head">
                  <div class="settings-row-info">
                    <div class="settings-row-title">${escapeHtml(pick(lang, 'FSRS-7 校准与参数优化', 'FSRS-7 Calibration & Optimizer'))}</div>
                    <div class="settings-row-desc">${escapeHtml(pick(lang, '回放复习记录，评估误差并拟合权重', 'Replay review history to evaluate fit and fit weights'))}</div>
                  </div>
                  <div class="settings-row-actions">
                    <button type="button" id="btn-fsrs-evaluate" class="btn btn-secondary btn-sm" ${sui.fsrsBusy ? 'disabled' : ''}>
                      ${icon('activity', 14)}
                      <span>${escapeHtml(t(lang, 'settings.evaluateFsrs'))}</span>
                    </button>
                    <button type="button" id="btn-fsrs-optimize" class="btn btn-soft btn-sm" ${sui.fsrsBusy ? 'disabled' : ''}>
                      ${icon('sparkles', 14)}
                      <span>${escapeHtml(t(lang, 'settings.optimizeFsrs'))}</span>
                    </button>
                    <button type="button" id="btn-fsrs-reset" class="btn btn-ghost btn-sm" ${sui.fsrsBusy ? 'disabled' : ''}>
                      <span>${escapeHtml(t(lang, 'settings.resetFsrs'))}</span>
                    </button>
                  </div>
                </div>
                ${fsrsMetricsHtml}
              </div>

              ${isCloud ? `
                <div class="settings-row settings-row--stack settings-cloud-note">
                  <div class="settings-row-info">
                    <div class="settings-row-title">FSRS-7 · Codex Sites</div>
                    <div class="settings-row-desc">${escapeHtml(pick(lang,
                      '按账号保存在云端。上限 4 MiB 数据、40 个媒体（共 10 MiB）；RWKV 或更大库请用本地版。',
                      'Saved per account. Limits: 4 MiB data, 40 media files (10 MiB total). Use local app for RWKV or larger vaults.'))}</div>
                  </div>
                </div>
              ` : `
              <div class="settings-row settings-row--control">
                <div class="settings-row-info">
                  <div class="settings-row-title settings-row-title-group">
                    <span>${escapeHtml(t(lang, 'settings.activeEngine'))}</span>
                    ${rwkvStatusBadge}
                  </div>
                  <div class="settings-row-desc">${escapeHtml(pick(lang, '本地引擎支持 FSRS-7 与 Hybrid RWKV', 'Local engine runs FSRS-7 and Hybrid RWKV'))}</div>
                </div>
                <div class="settings-row-control">
                  <div class="segmented" role="group" aria-label="${escapeAttr(t(lang, 'settings.activeEngine'))}">
                    <button type="button" class="segmented-item${activeScheduler !== 'rwkv' ? ' is-active' : ''}" data-scheduler-mode="fsrs7" aria-pressed="${activeScheduler !== 'rwkv' ? 'true' : 'false'}">FSRS-7</button>
                    <button type="button" class="segmented-item${activeScheduler === 'rwkv' ? ' is-active' : ''}" data-scheduler-mode="rwkv" aria-pressed="${activeScheduler === 'rwkv' ? 'true' : 'false'}">Hybrid RWKV</button>
                  </div>
                </div>
              </div>

              <div class="settings-row settings-row--stack">
                <div class="upload-dropzone" id="gguf-dropzone">
                  <div class="settings-dropzone-main">
                    <span class="settings-dropzone-icon">${icon('cpu', 19)}</span>
                    <div class="settings-dropzone-copy">
                      <div class="settings-row-title">${escapeHtml(t(lang, 'settings.uploadGguf'))}</div>
                      <div class="settings-row-desc">${escapeHtml(pick(lang, '拖入或选择 .gguf。模型仅保存在本机，不随备份导出。', 'Drop or select a .gguf file. Stored locally and excluded from backups.'))}</div>
                    </div>
                  </div>
                  <button type="button" id="btn-upload-gguf" class="btn btn-secondary btn-sm">
                    ${icon('upload', 14)}
                    <span>${escapeHtml(pick(lang, '选择 .gguf', 'Choose .gguf'))}</span>
                  </button>
                  <input id="input-gguf-file" type="file" accept=".gguf" hidden>
                </div>
              </div>

              <div class="settings-row settings-row--stack">
                <div class="settings-row-head">
                  <div class="settings-row-info">
                    <div class="settings-row-title">${escapeHtml(t(lang, 'settings.rebuildRwkv'))}</div>
                    <div class="settings-row-desc">${escapeHtml(pick(lang, '按时间回放历史记录，重建卡片隐状态', 'Replay history to rebuild per-card RWKV hidden states'))}</div>
                  </div>
                  <div class="settings-row-actions">
                    <button type="button" id="btn-rebuild-rwkv" class="btn ${rebuilding ? 'btn-danger' : 'btn-secondary'} btn-sm">
                      ${icon(rebuilding ? 'x' : 'refresh', 14)}
                      <span>${escapeHtml(rebuilding ? t(lang, 'common.cancel') : t(lang, 'settings.rebuildRwkv'))}</span>
                    </button>
                  </div>
                </div>
                ${(rebuilding || rebuildTotal > 0) ? `
                  <div class="rebuild-progress">
                    <div class="settings-rebuild-meta">
                      <span>${escapeHtml(rebuilding ? pick(lang, '正在重建隐状态…', 'Rebuilding states…') : pick(lang, '最近重建进度', 'Rebuild progress'))}</span>
                      <span class="tabular" data-rebuild-count>${rebuildDone} / ${rebuildTotal} (${rebuildPct}%)</span>
                    </div>
                    <div class="deck-progress-track">
                      <div class="deck-progress-fill" data-rebuild-fill style="width:${rebuildPct}%"></div>
                    </div>
                  </div>
                ` : ''}
              </div>
              `}
            </div>
          </section>

          <!-- 4. Data, Backup & Vault Media Health -->
          <section id="settings-sec-data" class="settings-section" data-settings-section="data">
            ${renderSectionHead('database', pick(lang, '数据与备份', 'Data & Backup'))}
            <div class="settings-card">
              <div class="settings-row settings-row--control">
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

              <div class="settings-row settings-row--control">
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

              <div class="settings-row settings-row--stack">
                <div class="settings-row-info">
                  <div class="settings-row-title">${escapeHtml(t(lang, 'settings.backupExport'))} / ${escapeHtml(t(lang, 'settings.backupRestore'))}</div>
                  ${state.vault?.vault_path ? `<div class="settings-vault-path">${escapeHtml(state.vault.vault_path)}</div>` : ''}
                </div>
                <div class="settings-row-actions">
                  <button type="button" id="btn-settings-backup-export" class="btn btn-secondary btn-sm">
                    ${icon('download', 14)}
                    <span>${escapeHtml(t(lang, 'settings.backupExport'))}</span>
                  </button>
                  <button type="button" id="btn-settings-backup-restore" class="btn btn-secondary btn-sm">
                    ${icon('upload', 14)}
                    <span>${escapeHtml(t(lang, 'settings.backupRestore'))}</span>
                  </button>
                  <input id="input-backup-file" type="file" accept=".tar.gz,.tgz${isCloud ? '' : ',.tar'}" hidden>
                </div>
              </div>

              <div class="settings-row settings-row--stack">
                <div class="settings-row-head">
                  <div class="settings-row-info">
                    <div class="settings-row-title">${escapeHtml(t(lang, 'settings.mediaHealth'))}</div>
                    <div class="settings-row-desc">${escapeHtml(pick(lang, '检查缺失引用与未使用的媒体文件', 'Find missing references and unused media files'))}</div>
                  </div>
                  <div class="settings-row-actions">
                    <button type="button" id="btn-media-check" class="btn btn-secondary btn-sm" ${sui.mediaBusy ? 'disabled' : ''}>
                      ${icon('shield', 14)}
                      <span>${escapeHtml(t(lang, 'settings.checkMedia'))}</span>
                    </button>
                    ${unusedCount > 0 ? `
                      <button type="button" id="btn-media-clean" class="btn btn-danger btn-sm" ${sui.mediaBusy ? 'disabled' : ''}>
                        ${icon('trash', 14)}
                        <span>${escapeHtml(t(lang, 'settings.cleanMedia'))} (${unusedCount})</span>
                      </button>
                    ` : ''}
                  </div>
                </div>
                ${mediaHealthHtml}
              </div>

              ${state.vault?.can_seed_demo === false ? '' : `
              <div class="settings-row settings-row--control">
                <div class="settings-row-info">
                  <div class="settings-row-title">${escapeHtml(t(lang, 'decks.seedDemo'))}</div>
                  <div class="settings-row-desc">${escapeHtml(pick(lang, '载入多级卡组、公式、填空、音频与 45 天记录', 'Load demo decks with math, cloze, audio, and 45-day stats'))}</div>
                </div>
                <div class="settings-row-control">
                  <button type="button" id="btn-settings-seed-demo" class="btn btn-soft btn-sm">
                    ${icon('sparkles', 14)}
                    <span>${escapeHtml(t(lang, 'decks.seedDemo'))}</span>
                  </button>
                </div>
              </div>
              `}
            </div>
          </section>

        </div>
      </div>
    </div>
  `;

  if (viewSnap) {
    restoreViewSnapshot(containerEl, viewSnap);
  }
}
