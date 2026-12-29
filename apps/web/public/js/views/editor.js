/**
 * Recolo Split-Pane Card & Template Editor Studio
 * - Preserves field & template textarea focus / IME composition seamlessly
 * - Quick formatting bar (`Bold`, `Code`, `Inline Math`, `Block Math`, and `+ Cloze` ONLY for Cloze note types)
 * - Interactive tag chips editor + debounced (90ms) Blood `editor.preview` Live Card Preview
 * - Full `Templates & CSS` (`qfmt`, `afmt`, `css`) monospace studio with live preview
 */

import { store } from '../store.js';
import { t, pick, formatDeckPath, localizeNoteType, localizeFieldName } from '../i18n.js';
import { icon } from '../icons.js';
import { renderCardInto } from '../card_renderer.js';
import { escapeHtml, escapeAttr, modKeyLabel, openConfirmModal } from './shell.js';

let wiredContainer = null;
let currentActions = null;
let lastFocusedFieldIdx = 0;
let previewTimer = null;
let lastLeftSig = '';
let lastTopbarSig = '';
let lastPreviewHeadSig = '';
let lastPreviewRenderSig = '';
let lastTagsSig = '';

/** Local unsaved template draft keyed by `${noteTypeUid}:${templateOrdinal}`. */
let tplDraft = {
  key: '',
  revision: '',
  qfmt: '',
  afmt: '',
  css: '',
  dirty: false,
};

export function resetEditorTemplateDraft() {
  clearTimeout(previewTimer);
  tplDraft = { key: '', revision: '', qfmt: '', afmt: '', css: '', dirty: false };
}

export function markTemplateSaved(draft, revision) {
  if (draft.key !== tplDraft.key) return;
  tplDraft.revision = revision;
  tplDraft.dirty = ['qfmt', 'afmt', 'css'].some((key) => draft[key] !== tplDraft[key]);
}

export function forceResetEditorInputs() {
  clearTimeout(previewTimer);
  lastLeftSig = '';
  lastPreviewRenderSig = '';
  lastTagsSig = '';
}

export function getEditorTemplateDraft() {
  return { ...tplDraft };
}

function isClozeNoteType(nt) {
  if (!nt) return false;
  if (String(nt.kind || '').toLowerCase() === 'cloze') return true;
  return /cloze/i.test(String(nt.name || ''));
}

function getActiveNoteType(state) {
  const nts = state.vault?.note_types || [];
  return nts.find((n) => n.uid === state.editor.noteTypeUid) || nts[0] || null;
}

function ensureTemplateDraft(nt, ordinal) {
  if (!nt) return;
  const templates = Array.isArray(nt.templates) ? nt.templates : [];
  const tpl = templates.find((x) => Number(x.ordinal) === Number(ordinal)) || templates[0] || { qfmt: '', afmt: '' };
  const key = `${nt.uid}:${tpl.ordinal ?? ordinal}`;
  if (!tplDraft.dirty && (tplDraft.key !== key || tplDraft.revision !== nt.revision)) {
    if (tplDraft.key === key && store.get().editor.tab === 'template') lastLeftSig = '';
    tplDraft = {
      key,
      revision: nt.revision,
      qfmt: tpl.qfmt || '',
      afmt: tpl.afmt || '',
      css: nt.css || '',
      dirty: false,
    };
  }
}

function autosizeTextarea(el) {
  if (!(el instanceof HTMLTextAreaElement)) return;
  el.style.height = 'auto';
  el.style.height = `${Math.max(92, Math.min(340, el.scrollHeight + 4))}px`;
}

function schedulePreview(actions) {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    actions?.requestEditorPreview();
  }, 90);
}

function confirmDraftChange(shouldConfirm, onConfirm) {
  const { editor, lang } = store.get();
  if (editor.saving) return;
  if (!shouldConfirm) return onConfirm();
  openConfirmModal({
    title: pick(lang, '放弃未保存的内容？', 'Discard unsaved content?'),
    description: pick(lang, '切换后会丢弃模板草稿和新类型中没有的字段。', 'Switching discards template edits and fields absent from the new type.'),
    confirmLabel: pick(lang, '放弃并切换', 'Discard and switch'),
    danger: true,
    onConfirm,
  });
}

function applyFormatToActiveField(containerEl, kind, actions) {
  const state = store.get();
  const fieldAreas = [...containerEl.querySelectorAll('textarea[data-field-idx]')];
  const ta = fieldAreas[lastFocusedFieldIdx] || fieldAreas[0];
  if (!(ta instanceof HTMLTextAreaElement)) return;

  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? ta.value.length;
  const val = ta.value;
  const selected = val.slice(start, end);

  let insert = '';
  let selOffsetStart = 0;
  let selOffsetEnd = 0;

  if (kind === 'bold') {
    const inner = selected || 'text';
    insert = `**${inner}**`;
    selOffsetStart = 2;
    selOffsetEnd = 2 + inner.length;
  } else if (kind === 'code') {
    const inner = selected || 'code';
    insert = `\`${inner}\``;
    selOffsetStart = 1;
    selOffsetEnd = 1 + inner.length;
  } else if (kind === 'math-inline') {
    const inner = selected || 'x^2';
    insert = `$${inner}$`;
    selOffsetStart = 1;
    selOffsetEnd = 1 + inner.length;
  } else if (kind === 'math-block') {
    const inner = selected || '\\int_0^\\infty e^{-x^2}\\,dx';
    insert = `\n$$\n${inner}\n$$\n`;
    selOffsetStart = 4;
    selOffsetEnd = 4 + inner.length;
  } else if (kind === 'cloze') {
    // Pick next cloze ordinal (max existing + 1, or 1 if none)
    let maxOrd = 0;
    for (const m of val.matchAll(/\{\{c(\d+)::/g)) {
      const n = parseInt(m[1], 10);
      if (n > maxOrd) maxOrd = n;
    }
    const nextOrd = maxOrd + 1;
    const inner = selected || pick(state.lang, '答案', 'answer');
    const prefix = `{{c${nextOrd}::`;
    insert = `${prefix}${inner}}}`;
    selOffsetStart = prefix.length;
    selOffsetEnd = prefix.length + inner.length;
  }

  const nextVal = val.slice(0, start) + insert + val.slice(end);
  ta.value = nextVal;
  autosizeTextarea(ta);

  const idx = Number(ta.getAttribute('data-field-idx')) || 0;
  const nextFields = [...(state.editor.fieldValues || [])];
  nextFields[idx] = nextVal;
  store.set((prev) => ({
    editor: { ...prev.editor, fieldValues: nextFields, dirty: true },
  }));

  ta.focus();
  ta.setSelectionRange(start + selOffsetStart, start + selOffsetEnd);
  schedulePreview(actions);
}

function addTagValue(rawTag, actions) {
  const cleaned = String(rawTag || '').trim().replace(/^#+/, '').replace(/\s+/g, '-');
  if (!cleaned) return;
  const curTags = store.get().editor.tags || [];
  if (curTags.includes(cleaned)) return;
  store.set((prev) => ({
    editor: { ...prev.editor, tags: [...prev.editor.tags, cleaned], dirty: true },
  }));
  schedulePreview(actions);
}

export function commitPendingTag() {
  const pending = store.get().editor.pendingTag;
  if (!pending) return;
  addTagValue(pending, currentActions);
  store.set((prev) => ({ editor: { ...prev.editor, pendingTag: '' } }));
  const input = document.getElementById('editor-tag-input');
  if (input instanceof HTMLInputElement) input.value = '';
}

function wireEditorEvents(containerEl) {
  if (wiredContainer === containerEl) return;
  wiredContainer = containerEl;

  containerEl.addEventListener('focusin', (ev) => {
    const target = ev.target;
    if (target instanceof HTMLTextAreaElement && target.hasAttribute('data-field-idx')) {
      lastFocusedFieldIdx = Number(target.getAttribute('data-field-idx')) || 0;
    }
  });

  containerEl.addEventListener('change', (ev) => {
    const target = ev.target;
    if (!currentActions) return;

    if (target instanceof HTMLSelectElement && target.id === 'editor-deck') {
      store.set((prev) => ({
        editor: { ...prev.editor, deckUid: target.value, dirty: true },
      }));
      schedulePreview(currentActions);
      return;
    }

    if (target instanceof HTMLSelectElement && target.id === 'editor-notetype') {
      const ntUid = target.value;
      const nts = store.get().vault?.note_types || [];
      const nt = nts.find((n) => n.uid === ntUid);
      const oldVals = store.get().editor.fieldValues || [];
      const nextVals = (nt?.fields || []).map((_, i) => oldVals[i] || '');
      target.value = store.get().editor.noteTypeUid;
      if (!nt || target.value === ntUid) return;
      const losesFields = oldVals.slice(nextVals.length).some((value) => value.length > 0);
      confirmDraftChange(tplDraft.dirty || losesFields, () => {
        resetEditorTemplateDraft();
        store.set((prev) => ({
          editor: {
            ...prev.editor,
            noteTypeUid: ntUid,
            fieldValues: nextVals,
            templateOrdinal: nt.templates?.[0]?.ordinal ?? 0,
            clozeOrdinal: 1,
            preview: null,
            dirty: true,
          },
        }));
        currentActions.requestEditorPreview();
      });
    }
  });

  containerEl.addEventListener('input', (ev) => {
    const target = ev.target;
    if (!currentActions) return;

    if (target instanceof HTMLInputElement && target.id === 'editor-tag-input') {
      store.set((prev) => ({ editor: { ...prev.editor, pendingTag: target.value } }));
      return;
    }

    if (target instanceof HTMLTextAreaElement && target.hasAttribute('data-field-idx')) {
      autosizeTextarea(target);
      const idx = Number(target.getAttribute('data-field-idx')) || 0;
      const prevVals = store.get().editor.fieldValues || [];
      const nextVals = [...prevVals];
      nextVals[idx] = target.value;
      store.set((prev) => ({
        editor: { ...prev.editor, fieldValues: nextVals, dirty: true },
      }));
      schedulePreview(currentActions);
      return;
    }

    if (target instanceof HTMLTextAreaElement && target.hasAttribute('data-tpl-field')) {
      const which = target.getAttribute('data-tpl-field');
      if (which === 'qfmt' || which === 'afmt' || which === 'css') {
        tplDraft[which] = target.value;
        tplDraft.dirty = true;
        store.set((prev) => ({ editor: { ...prev.editor } }));
        schedulePreview(currentActions);
      }
    }
  });

  containerEl.addEventListener('keydown', (ev) => {
    const target = ev.target;
    if (!(target instanceof HTMLInputElement) || target.id !== 'editor-tag-input') return;
    if (ev.isComposing) return;

    if (ev.key === 'Enter' || ev.key === ',') {
      ev.preventDefault();
      commitPendingTag();
    } else if (ev.key === 'Backspace' && target.value === '') {
      const tags = store.get().editor.tags || [];
      if (tags.length > 0) {
        store.set((prev) => ({
          editor: { ...prev.editor, tags: prev.editor.tags.slice(0, -1), dirty: true },
        }));
        schedulePreview(currentActions);
      }
    }
  });

  containerEl.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target || !currentActions) return;
    const state = store.get();
    const lang = state.lang;

    const tabBtn = target.closest('[data-editor-tab]');
    if (tabBtn) {
      const tab = tabBtn.getAttribute('data-editor-tab');
      if (tab === 'fields' || tab === 'template') {
        commitPendingTag();
        store.set((prev) => ({
          editor: { ...prev.editor, tab },
        }));
        currentActions.requestEditorPreview();
      }
      return;
    }

    const fmtBtn = target.closest('[data-fmt]');
    if (fmtBtn) {
      applyFormatToActiveField(containerEl, fmtBtn.getAttribute('data-fmt') || '', currentActions);
      return;
    }

    const rmTagBtn = target.closest('[data-remove-tag]');
    if (rmTagBtn) {
      const tg = rmTagBtn.getAttribute('data-remove-tag');
      store.set((prev) => ({
        editor: {
          ...prev.editor,
          tags: (prev.editor.tags || []).filter((x) => x !== tg),
          dirty: true,
        },
      }));
      schedulePreview(currentActions);
      return;
    }

    const sideBtn = target.closest('[data-preview-side]');
    if (sideBtn) {
      const side = sideBtn.getAttribute('data-preview-side');
      if (side === 'front' || side === 'back') {
        store.set((prev) => ({
          editor: { ...prev.editor, previewSide: side },
        }));
      }
      return;
    }

    const clozeBtn = target.closest('[data-cloze-ord]');
    if (clozeBtn) {
      const ord = Number(clozeBtn.getAttribute('data-cloze-ord')) || 1;
      store.set((prev) => ({
        editor: { ...prev.editor, clozeOrdinal: ord },
      }));
      currentActions.requestEditorPreview();
      return;
    }

    const tplOrdBtn = target.closest('[data-tpl-ord]');
    if (tplOrdBtn) {
      const ord = Number(tplOrdBtn.getAttribute('data-tpl-ord')) || 0;
      if (ord === state.editor.templateOrdinal) return;
      confirmDraftChange(tplDraft.dirty, () => {
        resetEditorTemplateDraft();
        store.set((prev) => ({
          editor: { ...prev.editor, templateOrdinal: ord, preview: null },
        }));
        currentActions.requestEditorPreview();
      });
      return;
    }

    if (target.closest('#editor-save')) {
      currentActions.saveEditorNote();
      return;
    }

    if (target.closest('#editor-save-template')) {
      currentActions.saveEditorTemplate(getEditorTemplateDraft());
      return;
    }

    if (target.closest('[data-action="editor-new-note"]')) {
      currentActions.startNewNote();
      return;
    }

    if (target.closest('[data-action="editor-delete-note"]')) {
      const noteUid = state.editor.noteUid;
      if (!noteUid || state.editor.saving) return;
      openConfirmModal({
        title: pick(lang, '删除当前笔记？', 'Delete this note?'),
        description: pick(
          lang,
          '该笔记及其生成的卡片将从学习库中移除。此操作无法在页面上撤销。',
          'This removes the note and its cards from your collection. You cannot undo it here.'
        ),
        confirmLabel: t(lang, 'common.delete'),
        danger: true,
        onConfirm: () => currentActions.deleteEditorNote(noteUid),
      });
    }
  });
}

function renderTagChips(containerEl, tags) {
  const box = containerEl.querySelector('[data-tags-chips]');
  if (!box) return;
  const sig = (tags || []).join('\u0000');
  if (sig === lastTagsSig) return;
  lastTagsSig = sig;
  box.innerHTML = (tags || [])
    .map((tg) => `
      <span class="tag-chip">
        <span>#${escapeHtml(tg)}</span>
        <button type="button" class="tag-chip-remove" data-remove-tag="${escapeAttr(tg)}" aria-label="Remove ${escapeAttr(tg)}">
          ${icon('x', 11)}
        </button>
      </span>
    `)
    .join('');
}

/**
 * Render Split-Pane Card & Template Studio into `containerEl`.
 * @param {HTMLElement} containerEl
 * @param {ReturnType<typeof store.get>} state
 * @param {Record<string, any>} actions
 */
export function renderEditorView(containerEl, state, actions) {
  currentActions = actions;
  wireEditorEvents(containerEl);

  const lang = state.lang;
  const decks = state.vault?.decks || [];
  const noteTypes = state.vault?.note_types || [];

  if (!state.ready && !state.vault) {
    containerEl.innerHTML = `
      <div class="page-container page-container-wide">
        <div class="skeleton" style="height:56px;border-radius:var(--r-lg);margin-bottom:14px;"></div>
        <div class="editor-split">
          <div class="skeleton" style="height:360px;border-radius:var(--r-lg);"></div>
          <div class="skeleton" style="height:360px;border-radius:var(--r-lg);"></div>
        </div>
      </div>
    `;
    return;
  }

  if (decks.length === 0 || noteTypes.length === 0) {
    containerEl.innerHTML = `
      <div class="page-container">
        <div class="empty-state">
          <div class="empty-state-icon">${icon('editor', 24)}</div>
          <h2 class="empty-state-title">${escapeHtml(pick(lang, '请先创建一个卡组', 'Create a deck first'))}</h2>
          <p class="empty-state-desc">${escapeHtml(pick(lang, '在新建卡片前，你需要至少一个卡组，也可以先载入示例学习库。', 'You need at least one deck before creating notes, or you can load the showcase demo vault.'))}</p>
          <div class="empty-state-actions">
            <button type="button" class="btn btn-accent btn-pill" data-action="go-decks-new">${escapeHtml(t(lang, 'decks.newDeck'))}</button>
          </div>
        </div>
      </div>
    `;
    containerEl.querySelector('[data-action="go-decks-new"]')?.addEventListener('click', () => {
      actions.openNewDeckForm();
    });
    return;
  }

  const ed = state.editor;
  const nt = getActiveNoteType(state);
  ensureTemplateDraft(nt, ed.templateOrdinal);

  // Mount persistent shell once per visit
  let pageEl = containerEl.querySelector('[data-editor-page="1"]');
  if (!pageEl) {
    lastTopbarSig = '';
    lastLeftSig = '';
    lastPreviewHeadSig = '';
    lastPreviewRenderSig = '';
    lastTagsSig = '';

    containerEl.innerHTML = `
      <div class="page-container page-container-wide page-container-fill" data-editor-page="1">
        <div class="editor-shell">
          <div class="editor-topbar" data-editor-topbar></div>
          <div class="editor-split">
            <div class="editor-pane-left" data-editor-left></div>
            <div class="editor-pane-right">
              <div class="editor-preview-panel">
                <div class="editor-preview-header" data-preview-header></div>
                <div class="editor-preview-canvas">
                  <div class="card-surface-shell is-compact" style="width:100%;max-width:560px;">
                    <div id="editor-preview-surface" style="width:100%;"></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    pageEl = containerEl.querySelector('[data-editor-page="1"]');
  }

  // 1. Topbar (re-render only when selectors, tab, dirty, saving, or lang change)
  const deckListKey = decks.map((d) => `${d.uid}:${d.full_path}`).join(',');
  const ntListKey = noteTypes.map((n) => `${n.uid}:${n.name}`).join(',');
  const topbarSig = `${lang}|${ed.noteUid}|${ed.deckUid}|${nt?.uid || ''}|${ed.tab}|${ed.dirty}|${Boolean(ed.pendingTag)}|${ed.saving}|${tplDraft.dirty}|${deckListKey}|${ntListKey}`;
  if (topbarSig !== lastTopbarSig) {
    lastTopbarSig = topbarSig;
    const topbarEl = pageEl.querySelector('[data-editor-topbar]');
    const isDirty = Boolean(ed.dirty || ed.pendingTag || tplDraft.dirty);
    if (topbarEl) {
      topbarEl.innerHTML = `
        <div class="editor-topbar-group">
          <select id="editor-deck" class="select select-sm" aria-label="${escapeAttr(t(lang, 'browser.col.deck'))}">
            ${decks.some((d) => d.uid === ed.deckUid) ? '' : `<option value="" selected disabled>${escapeHtml(pick(lang, '请选择卡组', 'Choose a deck'))}</option>`}
            ${decks.map((d) => `<option value="${escapeAttr(d.uid)}"${d.uid === ed.deckUid ? ' selected' : ''}>${escapeHtml(formatDeckPath(d.full_path))}</option>`).join('')}
          </select>
          <select id="editor-notetype" class="select select-sm" aria-label="${escapeAttr(t(lang, 'inspector.noteType'))}" ${ed.noteUid ? 'disabled' : ''}>
            ${noteTypes.map((n) => `<option value="${escapeAttr(n.uid)}"${n.uid === nt?.uid ? ' selected' : ''}>${escapeHtml(localizeNoteType(lang, n.name))}</option>`).join('')}
          </select>
          <div class="segmented" role="tablist">
            <button type="button" class="segmented-item${ed.tab === 'fields' ? ' is-active' : ''}" data-editor-tab="fields" role="tab" aria-selected="${ed.tab === 'fields'}">
              ${icon('edit', 13)}
              <span>${escapeHtml(t(lang, 'editor.fieldsTab'))}</span>
            </button>
            <button type="button" class="segmented-item${ed.tab === 'template' ? ' is-active' : ''}" data-editor-tab="template" role="tab" aria-selected="${ed.tab === 'template'}">
              ${icon('code', 13)}
              <span>${escapeHtml(t(lang, 'editor.templateTab'))}</span>
            </button>
          </div>
        </div>
        <div class="editor-topbar-group">
          ${isDirty ? `<span style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--warn);"><span class="dirty-dot"></span>${escapeHtml(t(lang, 'editor.unsaved'))}</span>` : ''}
          ${ed.noteUid ? `
            <button type="button" class="btn btn-ghost btn-sm" data-action="editor-new-note">
              ${icon('plus', 13)}
              <span>${escapeHtml(t(lang, 'editor.newNote'))}</span>
            </button>
            <button type="button" class="btn btn-danger btn-sm" data-action="editor-delete-note">
              ${icon('trash', 13)}
              <span>${escapeHtml(t(lang, 'editor.deleteNote'))}</span>
            </button>
          ` : ''}
          ${ed.tab === 'fields' ? `
            <button type="button" id="editor-save" class="btn btn-accent btn-sm" ${ed.saving ? 'disabled' : ''}>
              ${icon('check', 14)}
              <span>${escapeHtml(ed.saving ? t(lang, 'editor.saving') : t(lang, 'editor.save'))}</span>
              <kbd class="kbd" style="background:rgba(255,255,255,0.18);border-color:rgba(255,255,255,0.22);color:inherit;box-shadow:none;">${escapeHtml(modKeyLabel('S'))}</kbd>
            </button>
          ` : `
            <button type="button" id="editor-save-template" class="btn btn-accent btn-sm" ${ed.saving ? 'disabled' : ''}>
              ${icon('check', 14)}
              <span>${escapeHtml(ed.saving ? t(lang, 'editor.saving') : t(lang, 'editor.saveTemplate'))}</span>
              <kbd class="kbd" style="background:rgba(255,255,255,0.18);border-color:rgba(255,255,255,0.22);color:inherit;box-shadow:none;">${escapeHtml(modKeyLabel('S'))}</kbd>
            </button>
          `}
        </div>
      `;
    }
  }

  // 2. Left Pane (Fields OR Templates & CSS) — keyed so typing NEVER destroys inputs!
  const fieldsList = Array.isArray(nt?.fields) ? nt.fields : ['Front', 'Back'];
  const templates = Array.isArray(nt?.templates) ? nt.templates : [];
  const leftSig = `${ed.tab}|${ed.noteUid}|${nt?.uid || ''}|${ed.templateOrdinal}|${lang}|${fieldsList.join(',')}`;
  const leftEl = pageEl.querySelector('[data-editor-left]');

  if (leftEl && leftSig !== lastLeftSig) {
    lastLeftSig = leftSig;
    lastTagsSig = '';
    const showCloze = isClozeNoteType(nt);

    if (ed.tab === 'fields') {
      leftEl.innerHTML = `
        <div class="editor-format-bar" role="toolbar" aria-label="Formatting">
          <button type="button" class="btn btn-ghost btn-sm" data-fmt="bold" title="${escapeAttr(t(lang, 'editor.bold'))}">
            ${icon('bold', 14)}
            <span>${escapeHtml(t(lang, 'editor.bold'))}</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-fmt="code" title="${escapeAttr(t(lang, 'editor.code'))}">
            ${icon('code', 14)}
            <span>${escapeHtml(t(lang, 'editor.code'))}</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-fmt="math-inline" title="${escapeAttr(t(lang, 'editor.inlineMath'))}">
            <span class="mono" style="font-weight:600;">$x$</span>
            <span>${escapeHtml(t(lang, 'editor.inlineMath'))}</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-fmt="math-block" title="${escapeAttr(t(lang, 'editor.blockMath'))}">
            <span class="mono" style="font-weight:600;">$$</span>
            <span>${escapeHtml(t(lang, 'editor.blockMath'))}</span>
          </button>
          ${showCloze ? `
            <button type="button" id="btn-insert-cloze" class="btn btn-soft btn-sm" data-fmt="cloze">
              <span>${escapeHtml(t(lang, 'editor.addCloze'))}</span>
            </button>
          ` : ''}
        </div>
        ${fieldsList.map((fname, idx) => `
          <div class="editor-field-card">
            <label class="field-label" for="editor-field-${idx}">
              <span>${escapeHtml(localizeFieldName(lang, fname))}</span>
              <span class="field-hint">${escapeHtml(fname)}</span>
            </label>
            <textarea id="editor-field-${idx}" class="textarea" data-field-idx="${idx}" rows="3" placeholder="${escapeAttr(localizeFieldName(lang, fname))}…">${escapeHtml(ed.fieldValues[idx] || '')}</textarea>
          </div>
        `).join('')}
        <div class="editor-field-card">
          <label class="field-label" for="editor-tag-input">
            <span>${escapeHtml(t(lang, 'editor.tags'))}</span>
            <span class="field-hint">Enter</span>
          </label>
          <div class="editor-tags-box">
            <span data-tags-chips style="display:contents;"></span>
            <input id="editor-tag-input" class="editor-tag-input" type="text" autocomplete="off" value="${escapeAttr(ed.pendingTag || '')}" placeholder="${escapeAttr(t(lang, 'editor.tagsPlaceholder'))}">
          </div>
        </div>
      `;

      leftEl.querySelectorAll('textarea[data-field-idx]').forEach((ta) => autosizeTextarea(ta));
    } else {
      const tplTabsHtml = templates.length > 1
        ? `
          <div class="segmented" style="align-self:flex-start;">
            ${templates.map((tpl) => `
              <button type="button" class="segmented-item${Number(tpl.ordinal) === Number(ed.templateOrdinal) ? ' is-active' : ''}" data-tpl-ord="${Number(tpl.ordinal)}">
                ${escapeHtml(tpl.name || `Card ${Number(tpl.ordinal) + 1}`)}
              </button>
            `).join('')}
          </div>
        `
        : '';

      leftEl.innerHTML = `
        ${tplTabsHtml}
        <div class="editor-field-card">
          <label class="field-label" for="editor-qfmt">${escapeHtml(t(lang, 'editor.frontTemplate'))}</label>
          <textarea id="editor-qfmt" class="textarea code-textarea" data-tpl-field="qfmt" spellcheck="false">${escapeHtml(tplDraft.qfmt)}</textarea>
        </div>
        <div class="editor-field-card">
          <label class="field-label" for="editor-afmt">${escapeHtml(t(lang, 'editor.backTemplate'))}</label>
          <textarea id="editor-afmt" class="textarea code-textarea" data-tpl-field="afmt" spellcheck="false">${escapeHtml(tplDraft.afmt)}</textarea>
        </div>
        <div class="editor-field-card">
          <label class="field-label" for="editor-css">${escapeHtml(t(lang, 'editor.stylingCss'))}</label>
          <textarea id="editor-css" class="textarea code-textarea" data-tpl-field="css" spellcheck="false">${escapeHtml(tplDraft.css)}</textarea>
        </div>
      `;
    }
  }

  // Sync tag chips incrementally when in Fields mode
  if (ed.tab === 'fields' && leftEl) {
    renderTagChips(leftEl, ed.tags);

    // Sync programmatic note load into existing textareas when not actively focused
    const areas = leftEl.querySelectorAll('textarea[data-field-idx]');
    areas.forEach((ta) => {
      if (!(ta instanceof HTMLTextAreaElement)) return;
      if (document.activeElement === ta) return;
      const idx = Number(ta.getAttribute('data-field-idx')) || 0;
      const expected = String(ed.fieldValues[idx] || '');
      if (ta.value !== expected) {
        ta.value = expected;
        autosizeTextarea(ta);
      }
    });
  }

  // 3. Preview Header (Front/Back toggle + Cloze ordinal switcher)
  const clozeOrds = Array.isArray(ed.preview?.cloze_ordinals) && ed.preview.cloze_ordinals.length > 0
    ? ed.preview.cloze_ordinals
    : (isClozeNoteType(nt) ? [1] : []);
  const previewHeadSig = `${lang}|${ed.previewSide}|${ed.clozeOrdinal}|${clozeOrds.join(',')}|${nt?.name || ''}`;
  if (previewHeadSig !== lastPreviewHeadSig) {
    lastPreviewHeadSig = previewHeadSig;
    const headEl = pageEl.querySelector('[data-preview-header]');
    if (headEl) {
      const clozeSwitcher = isClozeNoteType(nt) && clozeOrds.length > 0
        ? `
          <div class="segmented" role="group" aria-label="Cloze ordinal">
            ${clozeOrds.map((ord) => `
              <button type="button" class="segmented-item${Number(ed.clozeOrdinal) === Number(ord) ? ' is-active' : ''}" data-cloze-ord="${Number(ord)}" style="height:24px;padding:0 8px;font-size:11.5px;">
                c${Number(ord)}
              </button>
            `).join('')}
          </div>
        `
        : '';

      headEl.innerHTML = `
        <div style="display:flex;align-items:center;gap:8px;">
          <span style="font-size:13px;font-weight:620;color:var(--ink);">${escapeHtml(t(lang, 'editor.livePreview'))}</span>
          ${nt ? `<span class="pill pill-sm pill-neutral">${escapeHtml(localizeNoteType(lang, nt.name))}</span>` : ''}
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${clozeSwitcher}
          <div class="segmented" role="group" aria-label="Preview side">
            <button type="button" class="segmented-item${ed.previewSide === 'front' ? ' is-active' : ''}" data-preview-side="front" style="height:24px;padding:0 10px;font-size:12px;">
              ${escapeHtml(t(lang, 'inspector.front'))}
            </button>
            <button type="button" class="segmented-item${ed.previewSide === 'back' ? ' is-active' : ''}" data-preview-side="back" style="height:24px;padding:0 10px;font-size:12px;">
              ${escapeHtml(t(lang, 'inspector.back'))}
            </button>
          </div>
        </div>
      `;
    }
  }

  // 4. Right Pane Live Card Surface
  const hasAnyContent = (ed.fieldValues || []).some((v) => String(v || '').trim().length > 0);
  // Only display the native renderer's result, including for unsaved templates.
  const html = (ed.previewSide === 'back' ? ed.preview?.back_html : ed.preview?.front_html) || '';
  const css = ed.preview?.css ?? nt?.css ?? '';
  const previewRenderSig = JSON.stringify([hasAnyContent, ed.previewSide, lang, html, css]);
  if (previewRenderSig !== lastPreviewRenderSig) {
    lastPreviewRenderSig = previewRenderSig;
    const surfaceEl = pageEl.querySelector('#editor-preview-surface');
    if (surfaceEl) {
      if (!hasAnyContent && !html) {
        surfaceEl.innerHTML = `<div style="padding:36px 16px;text-align:center;color:var(--ink-subtle);font-size:13.5px;">${escapeHtml(pick(lang, '在左侧输入内容后，此处将实时渲染卡片效果（支持 Markdown、KaTeX 公式与填空）', 'Type in the fields on the left to preview live card rendering (Markdown, KaTeX math & cloze).'))}</div>`;
      } else {
        renderCardInto(surfaceEl, {
          html,
          css,
          audio: [],
          lang,
          side: ed.previewSide,
        });
      }
    }
  }
}
