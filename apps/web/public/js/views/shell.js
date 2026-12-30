/**
 * Recolo 3-Pane Resizable Workspace Shell, Modals, Toasts & Shared UI Primitives
 * Persistent shell DOM prevents input focus/IME loss while keeping 60fps reactivity.
 */

import { store, dismissToast, applyThemeAndLang, savePersistedPrefs } from '../store.js';
import { getLastCoreMs } from '../rpc.js';
import { t, pick, formatDeckPath } from '../i18n.js';
import { icon } from '../icons.js';
import { stopCardAudio } from '../card_renderer.js';
import { renderDecksView, closeDeckPopover } from './decks.js';
import { renderReviewView } from './review.js';
import { renderBrowserView } from './browser.js';
import { renderInspectorView } from './inspector.js';
import { renderEditorView } from './editor.js';
import { renderStatisticsView } from './statistics.js';
import { renderSettingsView } from './settings.js';
import { renderPaletteOverlay, isPaletteMounted } from './palette.js';

/* --------------------------------------------------------------------------
   Shared Safe HTML / Color Helpers
   -------------------------------------------------------------------------- */

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function escapeAttr(str) {
  return escapeHtml(str);
}

/**
 * Deterministic warm deck identity color CSS variable (`--deck-0`..`--deck-5`),
 * keyed by the top-level hierarchy segment so child decks share their family hue.
 * @param {string} path
 * @returns {string}
 */
export function deckColorVar(path) {
  const root = String(path || 'default').split('::')[0];
  let hash = 5381;
  for (let i = 0; i < root.length; i++) {
    hash = ((hash << 5) + hash + root.charCodeAt(i)) >>> 0;
  }
  return `var(--deck-${hash % 6})`;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

export function modKeyLabel(key) {
  return isMac ? `⌘${key}` : `Ctrl+${key}`;
}

/* --------------------------------------------------------------------------
   Accessible Dialog Modal System (`#modal-root`) with Tab Focus Trap
   -------------------------------------------------------------------------- */

let activeModal = null;

export function isModalOpen() {
  return activeModal !== null;
}

export function closeModal() {
  if (!activeModal) return;
  const prev = activeModal;
  activeModal = null;
  if (prev.backdrop && prev.backdrop.isConnected) {
    prev.backdrop.remove();
  }
  if (typeof prev.onClose === 'function') {
    try {
      prev.onClose();
    } catch (_err) { /* ignore */ }
  }
  if (prev.restoreFocus && typeof prev.restoreFocus.focus === 'function' && prev.restoreFocus.isConnected) {
    prev.restoreFocus.focus();
  }
}

/**
 * Open a dialog modal inside `#modal-root` with full ARIA focus trapping.
 * @param {{
 *   title: string,
 *   bodyHtml: string,
 *   footerHtml?: string,
 *   size?: 'sm' | 'md',
 *   onMount?: (dialogEl: HTMLElement, close: () => void) => void,
 *   onClose?: () => void,
 * }} opts
 */
export function openModal({ title, bodyHtml, footerHtml = '', size = 'sm', onMount, onClose }) {
  closeModal();
  closeDeckPopover();
  const root = document.getElementById('modal-root');
  if (!root) return;

  const lang = store.get().lang;
  const restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.setAttribute('data-modal-dialog', '1');
  backdrop.innerHTML = `
    <div class="modal-dialog${size === 'md' ? ' modal-md' : ''}" role="dialog" aria-modal="true" aria-label="${escapeAttr(title)}">
      <div class="modal-header">
        <h3 class="modal-title">${escapeHtml(title)}</h3>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-modal-close aria-label="${escapeAttr(t(lang, 'common.close'))}">
          ${icon('x', 16)}
        </button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      ${footerHtml ? `<div class="modal-footer">${footerHtml}</div>` : ''}
    </div>
  `;

  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) {
      closeModal();
    }
  });

  backdrop.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Tab') return;
    const dlg = backdrop.querySelector('.modal-dialog');
    if (!dlg) return;
    const focusables = [...dlg.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )];
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (!dlg.contains(document.activeElement)) {
      ev.preventDefault();
      (ev.shiftKey ? last : first).focus();
      return;
    }
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  });

  const closeBtn = backdrop.querySelector('[data-modal-close]');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => closeModal());
  }

  root.appendChild(backdrop);
  const dialogEl = backdrop.querySelector('.modal-dialog');
  activeModal = { backdrop, dialogEl, onClose, restoreFocus };

  if (typeof onMount === 'function' && dialogEl) {
    onMount(dialogEl, closeModal);
  }

  // Focus first interactive field inside dialog if none focused yet
  requestAnimationFrame(() => {
    if (!dialogEl || !dialogEl.isConnected) return;
    if (!dialogEl.contains(document.activeElement)) {
      const target = dialogEl.querySelector('input:not([type="hidden"]), select, textarea, button[data-autofocus], .modal-footer .btn-accent, .modal-footer .btn-primary, .modal-footer .btn-danger, [data-modal-close]');
      if (target instanceof HTMLElement) target.focus();
    }
  });
}

export function openConfirmModal({ title, description, confirmLabel, cancelLabel, danger = false, onConfirm }) {
  const lang = store.get().lang;
  openModal({
    title,
    bodyHtml: `<p style="font-size:13.5px;color:var(--ink-muted);line-height:1.6;">${escapeHtml(description)}</p>`,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-action="cancel">${escapeHtml(cancelLabel || t(lang, 'common.cancel'))}</button>
      <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-accent'}" data-action="confirm" data-autofocus>${escapeHtml(confirmLabel || t(lang, 'common.confirm'))}</button>
    `,
    onMount(dialogEl, close) {
      dialogEl.querySelector('[data-action="cancel"]')?.addEventListener('click', close);
      dialogEl.querySelector('[data-action="confirm"]')?.addEventListener('click', async () => {
        close();
        if (typeof onConfirm === 'function') await onConfirm();
      });
    },
  });
}

export function openPromptModal({ title, label, placeholder = '', initialValue = '', confirmLabel, cancelLabel, onConfirm }) {
  const lang = store.get().lang;
  openModal({
    title,
    bodyHtml: `
      <form data-prompt-form class="field-group">
        ${label ? `<label class="field-label" for="modal-prompt-input">${escapeHtml(label)}</label>` : ''}
        <input id="modal-prompt-input" class="input" type="text" value="${escapeAttr(initialValue)}" placeholder="${escapeAttr(placeholder)}" autocomplete="off">
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-action="cancel">${escapeHtml(cancelLabel || t(lang, 'common.cancel'))}</button>
      <button type="button" class="btn btn-accent" data-action="confirm">${escapeHtml(confirmLabel || t(lang, 'common.confirm'))}</button>
    `,
    onMount(dialogEl, close) {
      const input = dialogEl.querySelector('#modal-prompt-input');
      const form = dialogEl.querySelector('[data-prompt-form]');
      const submit = async () => {
        const val = input ? input.value.trim() : '';
        if (!val) {
          input?.focus();
          return;
        }
        close();
        if (typeof onConfirm === 'function') await onConfirm(val);
      };
      dialogEl.querySelector('[data-action="cancel"]')?.addEventListener('click', close);
      dialogEl.querySelector('[data-action="confirm"]')?.addEventListener('click', submit);
      form?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        submit();
      });
      if (input instanceof HTMLInputElement) {
        input.focus();
        input.select();
      }
    },
  });
}

export function openLimitsModal(deck, lang, onSave) {
  const newLimit = Number.isFinite(Number(deck?.new_limit)) ? Number(deck.new_limit) : 20;
  const reviewLimit = Number.isFinite(Number(deck?.review_limit)) ? Number(deck.review_limit) : 200;
  openModal({
    title: `${t(lang, 'decks.limits')} — ${formatDeckPath(deck?.full_path || deck?.name || '')}`,
    bodyHtml: `
      <form data-limits-form style="display:flex;flex-direction:column;gap:14px;">
        <div class="field-group">
          <label class="field-label" for="modal-new-limit">${escapeHtml(t(lang, 'decks.newLimit'))}</label>
          <input id="modal-new-limit" class="input tabular" type="number" min="0" max="9999" value="${newLimit}">
        </div>
        <div class="field-group">
          <label class="field-label" for="modal-review-limit">${escapeHtml(t(lang, 'decks.reviewLimit'))}</label>
          <input id="modal-review-limit" class="input tabular" type="number" min="0" max="99999" value="${reviewLimit}">
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-action="cancel">${escapeHtml(t(lang, 'common.cancel'))}</button>
      <button type="button" class="btn btn-accent" data-action="confirm">${escapeHtml(t(lang, 'common.save'))}</button>
    `,
    onMount(dialogEl, close) {
      const newEl = dialogEl.querySelector('#modal-new-limit');
      const revEl = dialogEl.querySelector('#modal-review-limit');
      const form = dialogEl.querySelector('[data-limits-form]');
      const submit = async () => {
        const nl = Math.max(0, Math.min(9999, parseInt(newEl?.value || '0', 10) || 0));
        const rl = Math.max(0, Math.min(99999, parseInt(revEl?.value || '0', 10) || 0));
        close();
        if (typeof onSave === 'function') await onSave(nl, rl);
      };
      dialogEl.querySelector('[data-action="cancel"]')?.addEventListener('click', close);
      dialogEl.querySelector('[data-action="confirm"]')?.addEventListener('click', submit);
      form?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        submit();
      });
    },
  });
}

export function openMoveDeckModal(decks, lang, onSelect) {
  const optionsHtml = (decks || [])
    .map((d) => `<option value="${escapeAttr(d.uid)}">${escapeHtml(formatDeckPath(d.full_path || d.name))}</option>`)
    .join('');

  openModal({
    title: t(lang, 'browser.bulkMove'),
    bodyHtml: `
      <form data-move-form class="field-group">
        <label class="field-label" for="modal-move-deck">${escapeHtml(pick(lang, '选择目标卡组', 'Target deck'))}</label>
        <select id="modal-move-deck" class="select">${optionsHtml}</select>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-action="cancel">${escapeHtml(t(lang, 'common.cancel'))}</button>
      <button type="button" class="btn btn-accent" data-action="confirm">${escapeHtml(t(lang, 'common.confirm'))}</button>
    `,
    onMount(dialogEl, close) {
      const sel = dialogEl.querySelector('#modal-move-deck');
      const submit = async () => {
        const uid = sel?.value || '';
        if (!uid) return;
        close();
        if (typeof onSelect === 'function') await onSelect(uid);
      };
      dialogEl.querySelector('[data-action="cancel"]')?.addEventListener('click', close);
      dialogEl.querySelector('[data-action="confirm"]')?.addEventListener('click', submit);
      dialogEl.querySelector('[data-move-form]')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        submit();
      });
    },
  });
}

export function openSetDueModal({ count = 1, lang = 'zh', onConfirm }) {
  openModal({
    title: `${t(lang, 'browser.bulkSetDue')} (${count})`,
    bodyHtml: `
      <form data-set-due-form class="field-group">
        <label class="field-label" for="modal-due-days">${escapeHtml(pick(lang, '距今多少天后到期（0 = 立即到期）', 'Due in N days from today (0 = due now)'))}</label>
        <input id="modal-due-days" class="input tabular" type="number" min="0" max="3650" value="0">
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-action="cancel">${escapeHtml(t(lang, 'common.cancel'))}</button>
      <button type="button" class="btn btn-accent" data-action="confirm">${escapeHtml(t(lang, 'common.confirm'))}</button>
    `,
    onMount(dialogEl, close) {
      const inp = dialogEl.querySelector('#modal-due-days');
      const submit = async () => {
        const days = Math.max(0, Math.min(3650, parseInt(inp?.value || '0', 10) || 0));
        close();
        if (typeof onConfirm === 'function') await onConfirm(days);
      };
      dialogEl.querySelector('[data-action="cancel"]')?.addEventListener('click', close);
      dialogEl.querySelector('[data-action="confirm"]')?.addEventListener('click', submit);
      dialogEl.querySelector('[data-set-due-form]')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        submit();
      });
      if (inp instanceof HTMLInputElement) {
        inp.focus();
        inp.select();
      }
    },
  });
}

export function openCustomStudyModal({ deckPrefix = '', lang = 'zh', onStart }) {
  const scopeLabel = deckPrefix ? formatDeckPath(deckPrefix) : t(lang, 'nav.allDecks');
  openModal({
    title: `${t(lang, 'custom.title')} — ${scopeLabel}`,
    size: 'md',
    bodyHtml: `
      <form data-custom-study-form style="display:flex;flex-direction:column;gap:12px;">
        <label class="custom-study-option is-selected" data-cs-card="study_ahead">
          <input type="radio" name="cs_mode" value="study_ahead" checked style="margin-top:3px;accent-color:var(--accent);">
          <div style="flex:1;display:flex;flex-direction:column;gap:4px;">
            <div style="font-weight:620;font-size:13.5px;color:var(--ink);">${escapeHtml(t(lang, 'custom.mode.ahead'))}</div>
            <div style="font-size:12px;color:var(--ink-muted);">${escapeHtml(t(lang, 'custom.mode.aheadDesc'))}</div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;">
              <span style="font-size:12px;color:var(--ink-muted);">${escapeHtml(pick(lang, '未来天数', 'Ahead days'))}:</span>
              <input id="cs-ahead-days" class="input input-sm tabular" type="number" min="1" max="365" value="3" style="width:78px;">
              <span style="font-size:12px;color:var(--ink-muted);">${escapeHtml(pick(lang, '最多抽取', 'Max cards'))}:</span>
              <input id="cs-ahead-count" class="input input-sm tabular" type="number" min="1" max="200" value="20" style="width:78px;">
            </div>
          </div>
        </label>

        <label class="custom-study-option" data-cs-card="preview_lapsed">
          <input type="radio" name="cs_mode" value="preview_lapsed" style="margin-top:3px;accent-color:var(--accent);">
          <div style="flex:1;display:flex;flex-direction:column;gap:4px;">
            <div style="font-weight:620;font-size:13.5px;color:var(--ink);">${escapeHtml(t(lang, 'custom.mode.lapsed'))}</div>
            <div style="font-size:12px;color:var(--ink-muted);">${escapeHtml(t(lang, 'custom.mode.lapsedDesc'))}</div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;">
              <span style="font-size:12px;color:var(--ink-muted);">${escapeHtml(pick(lang, '回溯天数', 'Lookback days'))}:</span>
              <input id="cs-lapsed-days" class="input input-sm tabular" type="number" min="1" max="90" value="7" style="width:78px;">
              <span style="font-size:12px;color:var(--ink-muted);">${escapeHtml(pick(lang, '最多抽取', 'Max cards'))}:</span>
              <input id="cs-lapsed-count" class="input input-sm tabular" type="number" min="1" max="200" value="25" style="width:78px;">
            </div>
          </div>
        </label>

        <label class="custom-study-option" data-cs-card="increase_limits">
          <input type="radio" name="cs_mode" value="increase_limits" style="margin-top:3px;accent-color:var(--accent);">
          <div style="flex:1;display:flex;flex-direction:column;gap:4px;">
            <div style="font-weight:620;font-size:13.5px;color:var(--ink);">${escapeHtml(t(lang, 'custom.mode.limits'))}</div>
            <div style="font-size:12px;color:var(--ink-muted);">${escapeHtml(t(lang, 'custom.mode.limitsDesc'))}</div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;">
              <span style="font-size:12px;color:var(--ink-muted);">+${escapeHtml(t(lang, 'decks.new'))}:</span>
              <input id="cs-extra-new" class="input input-sm tabular" type="number" min="0" max="500" value="10" style="width:78px;">
              <span style="font-size:12px;color:var(--ink-muted);">+${escapeHtml(t(lang, 'decks.due'))}:</span>
              <input id="cs-extra-rev" class="input input-sm tabular" type="number" min="0" max="2000" value="50" style="width:78px;">
            </div>
          </div>
        </label>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-action="cancel">${escapeHtml(t(lang, 'common.cancel'))}</button>
      <button type="button" id="btn-custom-study-confirm" class="btn btn-accent" data-action="confirm">${escapeHtml(t(lang, 'custom.start'))}</button>
    `,
    onMount(dialogEl, close) {
      const form = dialogEl.querySelector('[data-custom-study-form]');
      const syncHighlight = () => {
        const selected = form?.querySelector('input[name="cs_mode"]:checked')?.value || 'study_ahead';
        dialogEl.querySelectorAll('[data-cs-card]').forEach((el) => {
          el.classList.toggle('is-selected', el.getAttribute('data-cs-card') === selected);
        });
      };
      form?.addEventListener('change', syncHighlight);

      const submit = async () => {
        const mode = form?.querySelector('input[name="cs_mode"]:checked')?.value || 'study_ahead';
        const payload = { mode, deck_prefix: deckPrefix };
        if (mode === 'study_ahead') {
          payload.ahead_days = Math.max(1, parseInt(dialogEl.querySelector('#cs-ahead-days')?.value || '3', 10) || 3);
          payload.count = Math.max(1, parseInt(dialogEl.querySelector('#cs-ahead-count')?.value || '20', 10) || 20);
        } else if (mode === 'preview_lapsed') {
          payload.days = Math.max(1, parseInt(dialogEl.querySelector('#cs-lapsed-days')?.value || '7', 10) || 7);
          payload.count = Math.max(1, parseInt(dialogEl.querySelector('#cs-lapsed-count')?.value || '25', 10) || 25);
        } else {
          payload.extra_new = Math.max(0, parseInt(dialogEl.querySelector('#cs-extra-new')?.value || '10', 10) || 10);
          payload.extra_review = Math.max(0, parseInt(dialogEl.querySelector('#cs-extra-rev')?.value || '50', 10) || 50);
        }
        close();
        if (typeof onStart === 'function') await onStart(payload);
      };

      dialogEl.querySelector('[data-action="cancel"]')?.addEventListener('click', close);
      dialogEl.querySelector('[data-action="confirm"]')?.addEventListener('click', submit);
      form?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        submit();
      });
    },
  });
}

export function openShortcutsModal(lang = store.get().lang) {
  const row = (label, keys) => `
    <div class="shortcuts-row">
      <span>${escapeHtml(label)}</span>
      <span style="display:inline-flex;gap:4px;">${keys.map((k) => `<kbd class="kbd">${escapeHtml(k)}</kbd>`).join('')}</span>
    </div>
  `;
  openModal({
    title: t(lang, 'shell.shortcuts'),
    size: 'md',
    bodyHtml: `
      <div class="shortcuts-grid">
        <div class="shortcuts-section">
          <div class="inspector-section-title">${escapeHtml(pick(lang, '全局与导航', 'Global & Navigation'))}</div>
          ${row(t(lang, 'shell.searchTrigger'), [modKeyLabel('K')])}
          ${row(t(lang, 'shell.newNote'), ['N'])}
          ${row(t(lang, 'nav.settings'), [modKeyLabel(',')])}
          ${row(pick(lang, '快速切页 (G 和弦)', 'Vim Go-to (G chord)'), ['G', 'D/R/B/E/S/P'])}
          ${row(t(lang, 'shell.shortcuts'), ['?'])}
        </div>
        <div class="shortcuts-section">
          <div class="inspector-section-title">${escapeHtml(pick(lang, '专注复习', 'Active Review'))}</div>
          ${row(t(lang, 'review.showAnswer'), [pick(lang, '空格', 'Space'), 'Enter'])}
          ${row(pick(lang, '评分（重来 ~ 简单）', 'Rate (Again .. Easy)'), ['1', '2', '3', '4'])}
          ${row(t(lang, 'review.undo'), [modKeyLabel('Z')])}
          ${row(t(lang, 'review.focus'), ['F'])}
          ${row(`${t(lang, 'review.edit')} / ${t(lang, 'review.replayAudio')}`, ['E', 'R'])}
          ${row(`${t(lang, 'review.bury')} / ${t(lang, 'review.suspend')}`, ['-', '@'])}
        </div>
        <div class="shortcuts-section">
          <div class="inspector-section-title">${escapeHtml(pick(lang, '编辑器与浏览器', 'Editor & Browser'))}</div>
          ${row(pick(lang, '保存卡片 / 模板', 'Save Note / Template'), [modKeyLabel('S'), modKeyLabel('Enter')])}
          ${row(pick(lang, '插入下一号填空', 'Next Cloze {{cN::}}'), [modKeyLabel('Shift+C')])}
          ${row(pick(lang, '插入同号填空', 'Same Cloze'), [modKeyLabel('Alt+Shift+C')])}
          ${row(pick(lang, '粗体 / 斜体', 'Bold / Italic'), [modKeyLabel('B'), modKeyLabel('I')])}
          ${row(pick(lang, '浏览器上下检视', 'Browser Step Row'), ['↑/↓', 'J/K'])}
        </div>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-primary" data-action="close-shortcuts" data-autofocus>${escapeHtml(t(lang, 'common.close'))}</button>`,
    onMount(dialogEl, close) {
      dialogEl.querySelector('[data-action="close-shortcuts"]')?.addEventListener('click', close);
    },
  });
}

/* --------------------------------------------------------------------------
   Deck Tree Visibility Helper
   -------------------------------------------------------------------------- */

export function computeDeckTreeRows(decks, collapsedSet) {
  const list = Array.isArray(decks) ? decks : [];
  const pathSet = new Set(list.map((d) => d.full_path));
  const hasChildrenMap = new Map();

  for (const d of list) {
    const p = String(d.full_path || '');
    const parts = p.split('::');
    for (let i = 1; i < parts.length; i++) {
      const anc = parts.slice(0, i).join('::');
      if (pathSet.has(anc)) {
        hasChildrenMap.set(anc, true);
      }
    }
  }

  const visible = [];
  for (const d of list) {
    const p = String(d.full_path || '');
    const parts = p.split('::');
    let hidden = false;
    for (let i = 1; i < parts.length; i++) {
      const anc = parts.slice(0, i).join('::');
      if (collapsedSet instanceof Set && collapsedSet.has(anc)) {
        hidden = true;
        break;
      }
    }
    if (hidden) continue;
    const depth = Number.isFinite(Number(d.depth)) ? Number(d.depth) : Math.max(0, parts.length - 1);
    const leaf = d.name || parts[parts.length - 1] || p;
    visible.push({
      deck: d,
      depth,
      leaf,
      hasChildren: Boolean(hasChildrenMap.get(p)),
      collapsed: collapsedSet instanceof Set && collapsedSet.has(p),
    });
  }
  return visible;
}

/* --------------------------------------------------------------------------
   Toast Renderer (`#toast-root`)
   -------------------------------------------------------------------------- */

let lastToastsRef = null;

function renderToasts(toasts) {
  if (toasts === lastToastsRef) return;
  lastToastsRef = toasts;
  const root = document.getElementById('toast-root');
  if (!root) return;

  root.replaceChildren();
  for (const item of toasts || []) {
    const el = document.createElement('div');
    el.className = `toast toast-${item.tone || 'info'}`;
    el.dataset.toastId = item.id;

    const msg = document.createElement('span');
    msg.className = 'toast-msg';
    msg.textContent = item.message;
    el.appendChild(msg);

    if (item.actionLabel && typeof item.onAction === 'function') {
      const actBtn = document.createElement('button');
      actBtn.type = 'button';
      actBtn.className = 'toast-action';
      actBtn.textContent = item.actionLabel;
      actBtn.addEventListener('click', () => {
        dismissToast(item.id);
        item.onAction();
      });
      el.appendChild(actBtn);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', t(store.get().lang, 'common.close'));
    closeBtn.innerHTML = icon('x', 13);
    closeBtn.addEventListener('click', () => dismissToast(item.id));
    el.appendChild(closeBtn);

    root.appendChild(el);
  }
}

/* --------------------------------------------------------------------------
   Persistent 3-Pane Shell Mount & Reactive Update
   -------------------------------------------------------------------------- */

const ROUTE_META = {
  decks: { icon: 'decks', labelKey: 'nav.decks' },
  review: { icon: 'review', labelKey: 'nav.review' },
  browser: { icon: 'browser', labelKey: 'nav.browser' },
  editor: { icon: 'editor', labelKey: 'nav.editor' },
  statistics: { icon: 'stats', labelKey: 'nav.statistics' },
  settings: { icon: 'settings', labelKey: 'nav.settings' },
};

/**
 * Mount the persistent 3-pane Recolo shell inside `#app`.
 * @param {HTMLElement} appEl
 * @param {Record<string, any>} actions
 */
export function mountShell(appEl, actions) {
  appEl.className = 'app-shell';
  appEl.innerHTML = `
    <div class="mobile-drawer-backdrop" id="mobile-drawer-backdrop"></div>
    <aside class="sidebar" id="sidebar" aria-label="Navigation"></aside>
    <div class="resize-handle resize-handle-sidebar" id="resize-sidebar" role="separator" aria-orientation="vertical" aria-label="Resize sidebar"></div>
    <div class="main-column">
      <div class="focus-progress" id="focus-progress" hidden>
        <div class="focus-progress-fill" id="focus-progress-fill" style="width:0%"></div>
      </div>
      <header class="topbar" id="topbar"></header>
      <main class="main-viewport" id="main-viewport"></main>
    </div>
    <div class="inspector-backdrop" id="inspector-backdrop"></div>
    <div class="resize-handle resize-handle-inspector" id="resize-inspector" role="separator" aria-orientation="vertical" aria-label="Resize inspector"></div>
    <aside class="inspector-pane" id="inspector-pane" aria-label="Inspector"></aside>
    <nav class="mobile-tabbar" id="mobile-tabbar" aria-label="Mobile navigation"></nav>
  `;

  const sidebarEl = appEl.querySelector('#sidebar');
  const topbarEl = appEl.querySelector('#topbar');
  const viewportEl = appEl.querySelector('#main-viewport');
  const inspectorEl = appEl.querySelector('#inspector-pane');
  const inspectorBackdrop = appEl.querySelector('#inspector-backdrop');
  const mobileTabbarEl = appEl.querySelector('#mobile-tabbar');
  const drawerBackdrop = appEl.querySelector('#mobile-drawer-backdrop');
  const resizeSidebarHandle = appEl.querySelector('#resize-sidebar');
  const resizeInspectorHandle = appEl.querySelector('#resize-inspector');
  const focusProgressEl = appEl.querySelector('#focus-progress');
  const focusProgressFill = appEl.querySelector('#focus-progress-fill');

  drawerBackdrop?.addEventListener('click', () => {
    store.set({ mobileDrawerOpen: false });
  });

  inspectorBackdrop?.addEventListener('click', () => {
    store.set({ inspectorOpen: false });
  });

  /* ---- Drag-to-resize handles (sidebar 196-340px, inspector 280-480px) ---- */
  function wireResizeHandle(handleEl, { min, max, defaultWidth, cssVar, stateKey, invert = false }) {
    if (!handleEl) return;

    handleEl.addEventListener('dblclick', () => {
      document.documentElement.style.setProperty(cssVar, `${defaultWidth}px`);
      store.set({ [stateKey]: defaultWidth });
      savePersistedPrefs(store.get());
    });

    handleEl.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      handleEl.setPointerCapture?.(ev.pointerId);
      handleEl.classList.add('is-dragging');
      appEl.classList.add('is-resizing');

      const startX = ev.clientX;
      const startW = Number(store.get()[stateKey]) || defaultWidth;
      let latestW = startW;

      const onMove = (moveEv) => {
        const dx = moveEv.clientX - startX;
        const raw = invert ? startW - dx : startW + dx;
        latestW = Math.max(min, Math.min(max, Math.round(raw)));
        document.documentElement.style.setProperty(cssVar, `${latestW}px`);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        handleEl.classList.remove('is-dragging');
        appEl.classList.remove('is-resizing');
        store.set({ [stateKey]: latestW });
        savePersistedPrefs(store.get());
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  wireResizeHandle(resizeSidebarHandle, {
    min: 196,
    max: 340,
    defaultWidth: 248,
    cssVar: '--sidebar-w',
    stateKey: 'sidebarWidth',
    invert: false,
  });

  wireResizeHandle(resizeInspectorHandle, {
    min: 280,
    max: 480,
    defaultWidth: 340,
    cssVar: '--inspector-w',
    stateKey: 'inspectorWidth',
    invert: true,
  });

  /* ---- Delegated Sidebar Clicks ---- */
  sidebarEl.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;

    const toggleCollapseBtn = target.closest('[data-toggle-deck]');
    if (toggleCollapseBtn) {
      ev.stopPropagation();
      const path = toggleCollapseBtn.getAttribute('data-toggle-deck') || '';
      actions.toggleDeckCollapse(path);
      return;
    }

    const navBtn = target.closest('[data-nav-route]');
    if (navBtn) {
      const route = navBtn.getAttribute('data-nav-route');
      store.set({ mobileDrawerOpen: false });
      if (route) actions.navigate(route);
      return;
    }

    const brandBtn = target.closest('[data-action="brand-home"]');
    if (brandBtn) {
      store.set({ selectedDeckPath: '', mobileDrawerOpen: false });
      actions.navigate('decks');
      return;
    }

    const collapseSidebarBtn = target.closest('#btn-sidebar-collapse');
    if (collapseSidebarBtn) {
      const isMobile = store.get().mobileDrawerOpen || (typeof window !== 'undefined' && window.innerWidth <= 820);
      if (isMobile) {
        store.set({ mobileDrawerOpen: false });
      } else {
        actions.toggleSidebar();
      }
      return;
    }

    const quickAddDeckBtn = target.closest('[data-action="sidebar-new-deck"]');
    if (quickAddDeckBtn) {
      store.set({ mobileDrawerOpen: false });
      actions.openNewDeckForm();
      return;
    }

    const deckRow = target.closest('[data-select-deck]');
    if (deckRow) {
      const path = deckRow.getAttribute('data-select-deck') || '';
      store.set({ mobileDrawerOpen: false });
      actions.selectSidebarDeck(path);
    }
  });

  /* ---- Delegated Topbar Clicks ---- */
  topbarEl.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;

    if (target.closest('#btn-mobile-menu')) {
      store.set((prev) => ({ mobileDrawerOpen: !prev.mobileDrawerOpen }));
      return;
    }
    if (target.closest('#btn-sidebar-toggle')) {
      actions.toggleSidebar();
      return;
    }
    if (target.closest('#btn-palette')) {
      actions.openPalette();
      return;
    }
    if (target.closest('#btn-new-note')) {
      actions.startNewNote();
      return;
    }
    if (target.closest('#btn-shortcuts')) {
      openShortcutsModal(store.get().lang);
      return;
    }
    if (target.closest('#btn-lang')) {
      const cur = store.get().lang;
      actions.setLanguage(cur === 'zh' ? 'en' : 'zh');
      return;
    }
    if (target.closest('#btn-theme')) {
      const cur = store.get().theme;
      actions.setTheme(cur === 'dark' ? 'light' : 'dark');
      return;
    }
    if (target.closest('#btn-inspector-toggle')) {
      actions.toggleInspector();
      return;
    }
    const clearScope = target.closest('[data-action="clear-scope"]');
    if (clearScope) {
      actions.selectSidebarDeck('');
    }
  });

  /* ---- Delegated Mobile Tabbar Clicks ---- */
  mobileTabbarEl.addEventListener('click', (ev) => {
    const btn = ev.target instanceof Element ? ev.target.closest('[data-mobile-route]') : null;
    if (!btn) return;
    const route = btn.getAttribute('data-mobile-route');
    if (route) {
      store.set({ mobileDrawerOpen: false });
      actions.navigate(route);
    }
  });

  let lastSidebarSig = '';
  let lastTopbarSig = '';
  let lastMobileSig = '';
  let lastRoute = '';
  let lastDropLang = '';
  let wasInspectorOpen = false;

  function renderSidebar(state) {
    const decks = state.vault?.decks || [];
    const totals = state.vault?.totals || { due: 0, new: 0, cards: 0 };
    const readyCount = Number(totals.due || 0) + Number(totals.new || 0);
    const coreMs = getLastCoreMs();
    const collapsedKey = [...(state.collapsedDecks || [])].sort().join('|');
    const decksKey = decks.map((d) => `${d.full_path}:${d.due_count}:${d.new_count}`).join(';');
    const sig = `${state.route}|${state.selectedDeckPath}|${state.lang}|${state.ready}|${Boolean(state.error)}|${readyCount}|${coreMs}|${collapsedKey}|${decksKey}`;
    if (sig === lastSidebarSig) return;
    lastSidebarSig = sig;

    const prevScroll = sidebarEl.querySelector('.sidebar-scroll')?.scrollTop || 0;
    const lang = state.lang;
    const treeRows = computeDeckTreeRows(decks, state.collapsedDecks);

    const primaryItems = [
      { route: 'decks', id: 'nav-decks', icon: 'decks', label: t(lang, 'nav.decks') },
      { route: 'review', id: 'nav-review', icon: 'review', label: t(lang, 'nav.review'), badge: readyCount },
      { route: 'browser', id: 'nav-browser', icon: 'browser', label: t(lang, 'nav.browser') },
      { route: 'editor', id: 'nav-editor', icon: 'editor', label: t(lang, 'nav.editor') },
      { route: 'statistics', id: 'nav-statistics', icon: 'stats', label: t(lang, 'nav.statistics') },
    ];

    const navHtml = primaryItems
      .map((item) => {
        const active = state.route === item.route;
        const badgeHtml = item.badge !== undefined
          ? `<span class="nav-badge${item.badge === 0 ? ' is-muted' : ''}">${item.badge}</span>`
          : '';
        return `
          <button type="button" id="${item.id}" class="nav-item${active ? ' is-active' : ''}" data-nav-route="${item.route}">
            ${icon(item.icon, 17)}
            <span class="nav-item-label">${escapeHtml(item.label)}</span>
            ${badgeHtml}
          </button>
        `;
      })
      .join('');

    const deckTreeHtml = treeRows.length > 0
      ? `
        <div class="deck-tree-item${!state.selectedDeckPath ? ' is-active' : ''}" style="--depth:0">
          <span class="deck-tree-toggle is-spacer"></span>
          <button type="button" class="deck-tree-select" data-select-deck="">
            ${icon('layers', 13)}
            <span class="deck-tree-name">${escapeHtml(t(lang, 'nav.allDecks'))}</span>
            <span class="deck-tree-count${readyCount === 0 ? ' is-zero' : ''}">${readyCount}</span>
          </button>
        </div>
        ${treeRows.map(({ deck, depth, leaf, hasChildren, collapsed }) => {
          const count = Number(deck.due_count || 0) + Number(deck.new_count || 0);
          const active = state.selectedDeckPath === deck.full_path;
          const toggleHtml = hasChildren
            ? `<button type="button" class="deck-tree-toggle" data-toggle-deck="${escapeAttr(deck.full_path)}" aria-expanded="${collapsed ? 'false' : 'true'}" aria-label="${escapeAttr(pick(lang, '展开/折叠子卡组', 'Toggle subdecks'))}">${icon(collapsed ? 'chevronRight' : 'chevronDown', 13)}</button>`
            : `<span class="deck-tree-toggle is-spacer"></span>`;
          return `
            <div class="deck-tree-item${active ? ' is-active' : ''}" style="--depth:${depth}">
              ${toggleHtml}
              <button type="button" class="deck-tree-select" data-select-deck="${escapeAttr(deck.full_path)}" title="${escapeAttr(formatDeckPath(deck.full_path))}">
                <span class="deck-tree-dot" style="--deck-color:${deckColorVar(deck.full_path)}"></span>
                <span class="deck-tree-name">${escapeHtml(leaf)}</span>
                <span class="deck-tree-count${count === 0 ? ' is-zero' : ''}">${count}</span>
              </button>
            </div>
          `;
        }).join('')}
      `
      : `<div style="padding:6px 10px;font-size:12px;color:var(--ink-subtle);">${escapeHtml(pick(lang, '尚无卡组', 'No decks yet'))}</div>`;

    const connected = state.ready && !state.error;
    const latencyStr = coreMs !== null ? `${coreMs.toFixed(1)}ms` : '—';
    const latencyTip = coreMs !== null ? t(lang, 'shell.coreLatency', { ms: coreMs.toFixed(1) }) : '';

    sidebarEl.innerHTML = `
      <div class="sidebar-header">
        <button type="button" class="brand-mark" data-action="brand-home" title="Recolo">
          <img class="brand-logo" src="/favicon.svg" alt="" width="24" height="24">
          <span class="brand-title">Recolo</span>
        </button>
        <button type="button" id="btn-sidebar-collapse" class="btn btn-ghost btn-icon btn-sm" title="${escapeAttr(t(lang, 'shell.toggleSidebar'))}" aria-label="${escapeAttr(t(lang, 'shell.toggleSidebar'))}">
          ${icon('sidebar', 16)}
        </button>
      </div>
      <div class="sidebar-scroll">
        <div class="sidebar-section">
          <nav class="sidebar-nav" aria-label="Primary">${navHtml}</nav>
        </div>
        <div class="sidebar-section">
          <div class="sidebar-section-header">
            <span class="sidebar-section-label">${escapeHtml(t(lang, 'nav.myDecks'))}</span>
            <button type="button" class="btn btn-ghost btn-icon btn-sm" data-action="sidebar-new-deck" title="${escapeAttr(t(lang, 'decks.newDeck'))}" aria-label="${escapeAttr(t(lang, 'decks.newDeck'))}">
              ${icon('plus', 14)}
            </button>
          </div>
          <div class="sidebar-decks">${deckTreeHtml}</div>
        </div>
      </div>
      <div class="sidebar-footer">
        <button type="button" id="nav-settings" class="nav-item${state.route === 'settings' ? ' is-active' : ''}" data-nav-route="settings">
          ${icon('settings', 17)}
          <span class="nav-item-label">${escapeHtml(t(lang, 'nav.settings'))}</span>
        </button>
        <div class="sidebar-status-row" title="${escapeAttr(state.vault?.vault_path || '')}">
          <span class="vault-pill truncate">
            <span class="vault-dot${connected ? '' : ' is-offline'}"></span>
            <span class="truncate">${escapeHtml(connected ? t(lang, 'shell.vaultConnected') : t(lang, 'shell.vaultOffline'))}</span>
          </span>
          <span class="latency-pill" title="${escapeAttr(latencyTip)}">${escapeHtml(latencyStr)}</span>
        </div>
      </div>
    `;

    const scrollEl = sidebarEl.querySelector('.sidebar-scroll');
    if (scrollEl && prevScroll > 0) scrollEl.scrollTop = prevScroll;
  }

  function renderTopbar(state) {
    const sig = `${state.route}|${state.selectedDeckPath}|${state.sidebarOpen}|${state.inspectorOpen}|${state.theme}|${state.lang}|${state.editor.noteUid}`;
    if (sig === lastTopbarSig) return;
    lastTopbarSig = sig;

    const lang = state.lang;
    const meta = ROUTE_META[state.route] || ROUTE_META.decks;
    const routeTitle = t(lang, meta.labelKey);

    let crumbHtml = '';
    if (state.selectedDeckPath && (state.route === 'decks' || state.route === 'review' || state.route === 'browser' || state.route === 'statistics')) {
      crumbHtml = `
        <span class="topbar-crumb">
          <span class="topbar-crumb-sep">/</span>
          <span class="truncate">${escapeHtml(formatDeckPath(state.selectedDeckPath))}</span>
        </span>
      `;
    } else if (state.route === 'editor') {
      crumbHtml = `
        <span class="topbar-crumb">
          <span class="topbar-crumb-sep">/</span>
          <span>${escapeHtml(state.editor.noteUid ? t(lang, 'editor.editingNote') : t(lang, 'editor.newNote'))}</span>
        </span>
      `;
    }

    topbarEl.innerHTML = `
      <div class="topbar-left">
        <button type="button" id="btn-mobile-menu" class="btn btn-ghost btn-icon mobile-menu-btn" aria-label="${escapeAttr(t(lang, 'shell.toggleSidebar'))}">
          ${icon('menu', 18)}
        </button>
        <button type="button" id="btn-sidebar-toggle" class="btn btn-ghost btn-icon desktop-sidebar-btn${state.sidebarOpen ? '' : ' is-active'}" title="${escapeAttr(t(lang, 'shell.toggleSidebar'))}" aria-label="${escapeAttr(t(lang, 'shell.toggleSidebar'))}">
          ${icon('sidebar', 17)}
        </button>
        <span class="topbar-route-icon">${icon(meta.icon, 17)}</span>
        <span class="topbar-title">${escapeHtml(routeTitle)}</span>
        ${crumbHtml}
      </div>
      <div class="topbar-right">
        <button type="button" id="btn-palette" class="search-trigger" title="${escapeAttr(`${t(lang, 'shell.searchTrigger')} (${modKeyLabel('K')})`)}">
          ${icon('search', 14)}
          <span class="search-trigger-text">${escapeHtml(t(lang, 'shell.searchTrigger'))}</span>
          <kbd class="kbd">${escapeHtml(modKeyLabel('K'))}</kbd>
        </button>
        <button type="button" id="btn-new-note" class="btn btn-secondary btn-sm" title="${escapeAttr(`${t(lang, 'shell.newNote')} (N)`)}">
          ${icon('plus', 14)}
          <span>${escapeHtml(t(lang, 'shell.newNote'))}</span>
        </button>
        <button type="button" id="btn-shortcuts" class="btn btn-ghost btn-icon" title="${escapeAttr(`${t(lang, 'shell.shortcuts')} (?)`)}" aria-label="${escapeAttr(t(lang, 'shell.shortcuts'))}">
          ${icon('help', 17)}
        </button>
        <button type="button" id="btn-lang" class="lang-toggle-btn" title="${escapeAttr(t(lang, 'shell.switchLang'))}" aria-label="${escapeAttr(t(lang, 'shell.switchLang'))}">
          ${lang === 'zh' ? '中 / EN' : 'EN / 中'}
        </button>
        <button type="button" id="btn-theme" class="btn btn-ghost btn-icon" title="${escapeAttr(t(lang, 'shell.toggleTheme'))}" aria-label="${escapeAttr(t(lang, 'shell.toggleTheme'))}">
          ${icon(state.theme === 'dark' ? 'sun' : 'moon', 17)}
        </button>
        <button type="button" id="btn-inspector-toggle" class="btn btn-ghost btn-icon${state.inspectorOpen ? ' is-active' : ''}" title="${escapeAttr(t(lang, 'shell.toggleInspector'))}" aria-label="${escapeAttr(t(lang, 'shell.toggleInspector'))}">
          ${icon('inspector', 17)}
        </button>
      </div>
    `;
  }

  function renderMobileTabbar(state) {
    const totals = state.vault?.totals || { due: 0, new: 0 };
    const readyCount = Number(totals.due || 0) + Number(totals.new || 0);
    const sig = `${state.route}|${state.lang}|${readyCount > 0}`;
    if (sig === lastMobileSig) return;
    lastMobileSig = sig;

    const lang = state.lang;
    const tabs = [
      { route: 'decks', icon: 'decks', label: t(lang, 'nav.decks') },
      { route: 'review', icon: 'review', label: t(lang, 'nav.review'), dot: readyCount > 0 },
      { route: 'browser', icon: 'browser', label: t(lang, 'nav.browser') },
      { route: 'editor', icon: 'editor', label: t(lang, 'nav.editor') },
      { route: 'statistics', icon: 'stats', label: t(lang, 'nav.statistics') },
    ];

    mobileTabbarEl.innerHTML = tabs
      .map((tab) => `
        <button type="button" class="mobile-tab${state.route === tab.route ? ' is-active' : ''}" data-mobile-route="${tab.route}">
          ${icon(tab.icon, 19)}
          <span>${escapeHtml(tab.label)}</span>
          ${tab.dot ? '<span class="mobile-tab-dot" aria-hidden="true"></span>' : ''}
        </button>
      `)
      .join('');
  }

  function syncFocusProgress(state) {
    const show = state.focusMode && state.route === 'review';
    focusProgressEl.hidden = !show;
    if (!show) return;
    const rem = state.vault?.active_card?.queue_remaining || { due: 0, new: 0, learning: 0 };
    const remaining = Number(rem.due || 0) + Number(rem.new || 0) + Number(rem.learning || 0);
    const done = Number(state.review.sessionDone || 0);
    const pct = remaining === 0 ? 100 : Math.min(100, Math.round((done / Math.max(1, done + remaining)) * 100));
    focusProgressFill.style.width = `${pct}%`;
  }

  function syncDropOverlayLang(lang) {
    if (lang === lastDropLang) return;
    lastDropLang = lang;
    const titleEl = document.querySelector('[data-drop-title]');
    const subEl = document.querySelector('[data-drop-sub]');
    if (titleEl) titleEl.textContent = t(lang, 'shell.dropTitle');
    if (subEl) subEl.textContent = t(lang, 'shell.dropSub');
  }

  function update(state) {
    applyThemeAndLang(state);
    syncDropOverlayLang(state.lang);

    // Shell state classes (non-destructive)
    const inFocus = Boolean(state.focusMode && state.route === 'review');
    const showInsp = Boolean(state.inspectorOpen) && !inFocus;
    appEl.classList.toggle('is-focus', inFocus);
    appEl.classList.toggle('sidebar-collapsed', !state.sidebarOpen);
    appEl.classList.toggle('inspector-open', showInsp);
    appEl.classList.toggle('mobile-drawer-open', Boolean(state.mobileDrawerOpen));

    if (wasInspectorOpen && !showInsp) {
      stopCardAudio(inspectorEl.querySelector('#inspector-card-surface'));
    }
    wasInspectorOpen = showInsp;

    renderSidebar(state);
    renderTopbar(state);
    renderMobileTabbar(state);
    syncFocusProgress(state);

    // Reset viewport scroll & close any deck portal popover on route switch
    if (state.route !== lastRoute) {
      closeDeckPopover();
      viewportEl.scrollTop = 0;
      lastRoute = state.route;
    }

    // Active route content
    switch (state.route) {
      case 'decks':
        renderDecksView(viewportEl, state, actions);
        break;
      case 'review':
        renderReviewView(viewportEl, state, actions);
        break;
      case 'browser':
        renderBrowserView(viewportEl, state, actions);
        break;
      case 'editor':
        renderEditorView(viewportEl, state, actions);
        break;
      case 'statistics':
        renderStatisticsView(viewportEl, state, actions);
        break;
      case 'settings':
        renderSettingsView(viewportEl, state, actions);
        break;
      default:
        renderDecksView(viewportEl, state, actions);
        break;
    }

    // Inspector pane
    if (showInsp) {
      renderInspectorView(inspectorEl, state, actions);
    }

    // Command Palette overlay
    if (state.paletteOpen || isPaletteMounted()) {
      renderPaletteOverlay(state, actions);
    }

    // Toast queue
    renderToasts(state.toasts);
  }

  return { update };
}
