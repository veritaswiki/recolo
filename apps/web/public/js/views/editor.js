/**
 * Recolo Split-Pane Card & Template Editor Studio
 * - Preserves field & template textarea focus / IME composition seamlessly
 * - Rich formatting bar (Bold, Italic, Code, Code Block, Table, Furigana, Inline/Block Math,
 *   Next/Same Cloze gated strictly to Cloze note types, Media Image/Audio Upload, and Voice WAV Recorder)
 * - Clipboard image paste & drag-drop media directly into fields via `/api/upload/media`
 * - Per-field Sticky Pin (`pinnedFields`) for rapid batch card creation
 * - Live debounced Duplicate Front Detection (`editor.check_duplicate`) with jump-to-note link
 * - Front / Back / Stacked Both (`双面同屏`) Live Card Preview + `Templates & CSS` studio
 */

import { store, toast } from '../store.js';
import { t, pick, formatDeckPath, localizeNoteType, localizeFieldName } from '../i18n.js';
import { icon } from '../icons.js';
import { renderCardInto, stopCardAudio } from '../card_renderer.js';
import { escapeHtml, escapeAttr, modKeyLabel, openConfirmModal } from './shell.js';

let wiredContainer = null;
let currentActions = null;
let lastFocusedFieldIdx = 0;
let previewTimer = null;
let dupTimer = null;
let lastLeftSig = '';
let lastTopbarSig = '';
let lastDupSig = '';
let lastPreviewHeadSig = '';
let lastPreviewRenderSig = '';
let lastTagsSig = '';

/** Active in-browser PCM WAV microphone recorder session (if recording). */
let activeRecorder = null;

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
  lastDupSig = '';
  lastPreviewRenderSig = '';
  lastTagsSig = '';
}

export function getEditorTemplateDraft() {
  return { ...tplDraft };
}

export function hasUnsavedEditorChanges(state = store.get()) {
  return Boolean(state.editor?.dirty || tplDraft.dirty);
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

function scheduleDuplicateCheck(actions) {
  clearTimeout(dupTimer);
  dupTimer = setTimeout(() => {
    actions?.checkEditorDuplicate?.();
  }, 240);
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

function insertSnippetIntoActiveField(containerEl, snippet, selOffsetStart = snippet.length, selOffsetEnd = snippet.length, actions = currentActions) {
  const state = store.get();
  const fieldAreas = [...containerEl.querySelectorAll('textarea[data-field-idx]')];
  const ta = fieldAreas[lastFocusedFieldIdx] || fieldAreas[0];
  if (!(ta instanceof HTMLTextAreaElement)) return;

  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? ta.value.length;
  const val = ta.value;
  const nextVal = val.slice(0, start) + snippet + val.slice(end);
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
  if (idx === 0) scheduleDuplicateCheck(actions);
}

export function applyFormatToActiveField(containerEl, kind, actions = currentActions) {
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
  } else if (kind === 'italic') {
    const inner = selected || 'text';
    insert = `*${inner}*`;
    selOffsetStart = 1;
    selOffsetEnd = 1 + inner.length;
  } else if (kind === 'code') {
    const inner = selected || 'code';
    insert = `\`${inner}\``;
    selOffsetStart = 1;
    selOffsetEnd = 1 + inner.length;
  } else if (kind === 'code-block') {
    const inner = selected || 'fn main() {}';
    insert = `\n\`\`\`\n${inner}\n\`\`\`\n`;
    selOffsetStart = 5;
    selOffsetEnd = 5 + inner.length;
  } else if (kind === 'table') {
    const h1 = pick(state.lang, '概念', 'Term');
    const h2 = pick(state.lang, '说明', 'Notes');
    insert = `\n| ${h1} | ${h2} |\n| --- | --- |\n| A | B |\n`;
    selOffsetStart = insert.length;
    selOffsetEnd = insert.length;
  } else if (kind === 'furigana') {
    const inner = selected || '漢字';
    const reading = 'かんじ';
    insert = ` ${inner}[${reading}]`;
    selOffsetStart = 2 + inner.length;
    selOffsetEnd = 2 + inner.length + reading.length;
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
  } else if (kind === 'cloze' || kind === 'cloze-same') {
    let maxOrd = 0;
    for (const fval of state.editor.fieldValues || [val]) {
      for (const m of String(fval || '').matchAll(/\{\{c(\d+)::/g)) {
        const n = parseInt(m[1], 10);
        if (n > maxOrd) maxOrd = n;
      }
    }
    for (const m of val.matchAll(/\{\{c(\d+)::/g)) {
      const n = parseInt(m[1], 10);
      if (n > maxOrd) maxOrd = n;
    }
    const targetOrd = kind === 'cloze-same' ? Math.max(1, maxOrd) : maxOrd + 1;
    const inner = selected || pick(state.lang, '答案', 'answer');
    const prefix = `{{c${targetOrd}::`;
    insert = `${prefix}${inner}}}`;
    selOffsetStart = prefix.length;
    selOffsetEnd = prefix.length + inner.length;
  } else {
    return;
  }

  insertSnippetIntoActiveField(containerEl, insert, selOffsetStart, selOffsetEnd, actions);
}

/* --------------------------------------------------------------------------
   In-Browser 16-bit PCM `.wav` Voice Recorder (Universal Playback & Anki Export)
   -------------------------------------------------------------------------- */
function encodePcm16Wav(chunks, sampleRate) {
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;
  const targetRate = 22050;
  const ratio = sampleRate > targetRate ? sampleRate / targetRate : 1;
  const outSamples = Math.max(1, Math.floor(totalSamples / ratio));
  const outRate = ratio > 1 ? targetRate : sampleRate;

  const buffer = new ArrayBuffer(44 + outSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + outSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, outRate, true);
  view.setUint32(28, outRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, outSamples * 2, true);

  // Flatten input samples
  const merged = new Float32Array(totalSamples);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.length;
  }

  let byteOffset = 44;
  for (let i = 0; i < outSamples; i++) {
    const srcIdx = Math.min(totalSamples - 1, Math.floor(i * ratio));
    const s = Math.max(-1, Math.min(1, merged[srcIdx] || 0));
    view.setInt16(byteOffset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    byteOffset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

async function toggleVoiceRecording(containerEl, actions) {
  const lang = store.get().lang;

  if (activeRecorder) {
    const rec = activeRecorder;
    activeRecorder = null;
    try {
      rec.processor.disconnect();
      rec.source.disconnect();
      rec.stream.getTracks().forEach((tr) => tr.stop());
      await rec.ctx.close();
    } catch (_err) { /* ignore */ }

    syncRecButtonUi(containerEl, false);
    if (rec.chunks.length === 0) return;

    const wavBlob = encodePcm16Wav(rec.chunks, rec.sampleRate);
    const fname = `voice-${Date.now()}.wav`;
    const wavFile = new File([wavBlob], fname, { type: 'audio/wav' });
    await uploadAndInsertMedia(containerEl, wavFile, actions);
    return;
  }

  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    toast(pick(lang, '当前浏览器环境不支持麦克风录音，可直接上传音频文件', 'Microphone recording unavailable in this browser; upload an audio file instead'), { tone: 'warn' });
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    processor.onaudioprocess = (e) => {
      if (!activeRecorder) return;
      chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    };
    source.connect(processor);
    processor.connect(ctx.destination);
    activeRecorder = { stream, ctx, source, processor, chunks, sampleRate: ctx.sampleRate };
    syncRecButtonUi(containerEl, true);
    toast(pick(lang, '正在录音…再次点击「停止录音」自动保存并插入', 'Recording… click Stop again to save & insert WAV'), { tone: 'info' });
  } catch (_err) {
    toast(pick(lang, '无法访问麦克风，请检查权限或直接上传音频文件', 'Could not access microphone; check permission or upload an audio file'), { tone: 'warn' });
  }
}

function syncRecButtonUi(containerEl, recording) {
  const btn = containerEl.querySelector('#btn-editor-record-audio');
  if (!(btn instanceof HTMLElement)) return;
  const lang = store.get().lang;
  btn.classList.toggle('btn-recording', recording);
  const span = btn.querySelector('span');
  if (span) span.textContent = recording ? t(lang, 'editor.stopRecord') : t(lang, 'editor.recordAudio');
}

async function uploadAndInsertMedia(containerEl, file, actions) {
  if (!file || !actions?.uploadEditorMedia) return;
  const res = await actions.uploadEditorMedia(file);
  if (!res || !res.filename) return;
  const isAudio = /^audio\//i.test(res.mime || file.type || '') || /\.(mp3|wav|m4a|ogg|oga|opus|flac|aac)$/i.test(res.filename);
  const snippet = isAudio
    ? `[sound:${res.filename}]`
    : `![${res.filename}](${res.url || `/media/${encodeURIComponent(res.filename)}`})`;
  insertSnippetIntoActiveField(containerEl, snippet, snippet.length, snippet.length, actions);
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
      return;
    }

    if (target instanceof HTMLInputElement && target.id === 'input-editor-media') {
      const file = target.files?.[0];
      target.value = '';
      if (file) uploadAndInsertMedia(containerEl, file, currentActions);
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
      if (idx === 0) scheduleDuplicateCheck(currentActions);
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

  // Clipboard image/audio paste inside field textareas
  containerEl.addEventListener('paste', (ev) => {
    const target = ev.target;
    if (!(target instanceof HTMLTextAreaElement) || !target.hasAttribute('data-field-idx')) return;
    const files = [...(ev.clipboardData?.files || [])];
    const mediaFile = files.find((f) => /^(image|audio)\//i.test(f.type));
    if (mediaFile && currentActions) {
      ev.preventDefault();
      lastFocusedFieldIdx = Number(target.getAttribute('data-field-idx')) || 0;
      uploadAndInsertMedia(containerEl, mediaFile, currentActions);
    }
  });

  // Drag & drop image/audio directly into field textareas
  containerEl.addEventListener('drop', (ev) => {
    const ta = ev.target instanceof Element ? ev.target.closest('textarea[data-field-idx]') : null;
    if (!(ta instanceof HTMLTextAreaElement) || !currentActions) return;
    const files = [...(ev.dataTransfer?.files || [])];
    const mediaFile = files.find((f) => /\.(png|jpe?g|webp|gif|svg|mp3|wav|m4a|ogg|oga|opus|flac|aac|webm)$/i.test(f.name));
    if (mediaFile) {
      ev.preventDefault();
      ev.stopPropagation();
      lastFocusedFieldIdx = Number(ta.getAttribute('data-field-idx')) || 0;
      uploadAndInsertMedia(containerEl, mediaFile, currentActions);
    }
  });

  containerEl.addEventListener('keydown', (ev) => {
    const target = ev.target;
    if (ev.isComposing || !currentActions) return;

    // Field textarea rich formatting & save shortcuts
    if (target instanceof HTMLTextAreaElement && target.hasAttribute('data-field-idx')) {
      const mod = ev.metaKey || ev.ctrlKey;
      const k = (ev.key || '').toLowerCase();
      if (mod && !ev.altKey && !ev.shiftKey && k === 'b') {
        ev.preventDefault();
        applyFormatToActiveField(containerEl, 'bold', currentActions);
        return;
      }
      if (mod && !ev.altKey && !ev.shiftKey && k === 'i') {
        ev.preventDefault();
        applyFormatToActiveField(containerEl, 'italic', currentActions);
        return;
      }
      if (mod && ev.shiftKey && k === 'c') {
        const nt = getActiveNoteType(store.get());
        if (isClozeNoteType(nt)) {
          ev.preventDefault();
          applyFormatToActiveField(containerEl, ev.altKey ? 'cloze-same' : 'cloze', currentActions);
        }
        return;
      }
      if (mod && ev.key === 'Enter') {
        ev.preventDefault();
        currentActions.saveEditorNote();
        return;
      }
    }

    if (!(target instanceof HTMLInputElement) || target.id !== 'editor-tag-input') return;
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

    if (target.closest('#btn-editor-upload-media')) {
      const inp = containerEl.querySelector('#input-editor-media');
      if (inp instanceof HTMLInputElement) inp.click();
      return;
    }

    if (target.closest('#btn-editor-record-audio')) {
      toggleVoiceRecording(containerEl, currentActions);
      return;
    }

    const pinBtn = target.closest('[data-pin-field]');
    if (pinBtn) {
      const idx = Number(pinBtn.getAttribute('data-pin-field'));
      if (Number.isInteger(idx)) {
        store.set((prev) => {
          const curPins = { ...(prev.editor.pinnedFields || {}) };
          if (curPins[idx]) delete curPins[idx];
          else curPins[idx] = true;
          return { editor: { ...prev.editor, pinnedFields: curPins } };
        });
        pinBtn.classList.toggle('is-pinned', Boolean(store.get().editor.pinnedFields?.[idx]));
      }
      return;
    }

    const dupOpenBtn = target.closest('[data-open-dup-note]');
    if (dupOpenBtn) {
      const nuid = dupOpenBtn.getAttribute('data-open-dup-note') || '';
      if (nuid) currentActions.openCardEditor(nuid);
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
      if (side === 'front' || side === 'back' || side === 'both') {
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

  let pageEl = containerEl.querySelector('[data-editor-page="1"]');
  if (!pageEl) {
    lastTopbarSig = '';
    lastLeftSig = '';
    lastDupSig = '';
    lastPreviewHeadSig = '';
    lastPreviewRenderSig = '';
    lastTagsSig = '';

    containerEl.innerHTML = `
      <div class="page-container page-container-wide page-container-fill" data-editor-page="1">
        <div class="editor-shell">
          <div class="editor-topbar" data-editor-topbar></div>
          <div data-editor-dup-slot></div>
          <div class="editor-split">
            <div class="editor-pane-left" data-editor-left></div>
            <div class="editor-pane-right">
              <div class="editor-preview-panel">
                <div class="editor-preview-header" data-preview-header></div>
                <div class="editor-preview-canvas">
                  <div class="card-surface-shell is-compact" style="width:100%;max-width:560px;" data-preview-shell>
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

  // 1. Topbar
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

  // 1b. Duplicate Front Warning Banner
  const dup = ed.duplicateInfo;
  const dupCount = Number(dup?.duplicate_count || 0);
  const dupSig = `${lang}|${ed.tab}|${dupCount}|${dup?.first_note_uid || ''}|${dup?.first_deck_path || ''}`;
  if (dupSig !== lastDupSig) {
    lastDupSig = dupSig;
    const dupSlot = pageEl.querySelector('[data-editor-dup-slot]');
    if (dupSlot) {
      if (ed.tab === 'fields' && dupCount > 0) {
        const deckSuffix = dup?.first_deck_path ? ` (${formatDeckPath(dup.first_deck_path)})` : '';
        dupSlot.innerHTML = `
          <div class="editor-dup-banner" role="status">
            <span style="display:inline-flex;align-items:center;gap:7px;">
              ${icon('alert', 15)}
              <span>${escapeHtml(t(lang, 'editor.dupDetected', { count: dupCount }) + deckSuffix)}</span>
            </span>
            ${dup?.first_note_uid ? `
              <button type="button" class="btn btn-secondary btn-sm" data-open-dup-note="${escapeAttr(dup.first_note_uid)}">
                <span>${escapeHtml(t(lang, 'editor.openExisting'))}</span>
                ${icon('arrowRight', 13)}
              </button>
            ` : ''}
          </div>
        `;
      } else {
        dupSlot.innerHTML = '';
      }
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
    const pins = ed.pinnedFields || {};

    if (ed.tab === 'fields') {
      leftEl.innerHTML = `
        <div class="editor-format-bar" role="toolbar" aria-label="Formatting">
          <button type="button" class="btn btn-ghost btn-sm" data-fmt="bold" title="${escapeAttr(`${t(lang, 'editor.bold')} (${modKeyLabel('B')})`)}">
            ${icon('bold', 14)}
            <span>${escapeHtml(t(lang, 'editor.bold'))}</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-fmt="italic" title="${escapeAttr(`${t(lang, 'editor.italic')} (${modKeyLabel('I')})`)}">
            ${icon('italic', 14)}
            <span>${escapeHtml(t(lang, 'editor.italic'))}</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-fmt="code" title="${escapeAttr(t(lang, 'editor.code'))}">
            ${icon('code', 14)}
            <span>${escapeHtml(t(lang, 'editor.code'))}</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-fmt="table" title="${escapeAttr(t(lang, 'editor.table'))}">
            ${icon('table', 14)}
            <span>${escapeHtml(t(lang, 'editor.table'))}</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-fmt="furigana" title="${escapeAttr(t(lang, 'editor.furigana'))}">
            <span class="mono" style="font-size:11.5px;font-weight:600;">あ</span>
            <span>${escapeHtml(t(lang, 'editor.furigana'))}</span>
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
            <button type="button" id="btn-insert-cloze" class="btn btn-soft btn-sm" data-fmt="cloze" title="${escapeAttr(`${t(lang, 'editor.addCloze')} (${modKeyLabel('Shift+C')})`)}">
              <span>${escapeHtml(t(lang, 'editor.addCloze'))}</span>
            </button>
            <button type="button" class="btn btn-ghost btn-sm" data-fmt="cloze-same" title="${escapeAttr(`${t(lang, 'editor.sameCloze')} (${modKeyLabel('Alt+Shift+C')})`)}">
              <span>${escapeHtml(t(lang, 'editor.sameCloze'))}</span>
            </button>
          ` : ''}
          <button type="button" id="btn-editor-upload-media" class="btn btn-ghost btn-sm" title="${escapeAttr(t(lang, 'editor.uploadMedia'))}">
            ${icon('image', 14)}
            <span>${escapeHtml(t(lang, 'editor.uploadMedia'))}</span>
          </button>
          <button type="button" id="btn-editor-record-audio" class="btn btn-ghost btn-sm${activeRecorder ? ' btn-recording' : ''}" title="${escapeAttr(t(lang, 'editor.recordAudio'))}">
            ${icon('mic', 14)}
            <span>${escapeHtml(activeRecorder ? t(lang, 'editor.stopRecord') : t(lang, 'editor.recordAudio'))}</span>
          </button>
          <input id="input-editor-media" type="file" accept="image/*,audio/*,.png,.jpg,.jpeg,.webp,.gif,.svg,.mp3,.wav,.m4a,.ogg,.opus,.flac" hidden>
        </div>
        ${fieldsList.map((fname, idx) => `
          <div class="editor-field-card">
            <div class="field-label">
              <label for="editor-field-${idx}">${escapeHtml(localizeFieldName(lang, fname))}</label>
              <span style="display:inline-flex;align-items:center;gap:6px;">
                <span class="field-hint">${escapeHtml(fname)}</span>
                <button type="button" class="field-pin-btn${pins[idx] ? ' is-pinned' : ''}" data-pin-field="${idx}" title="${escapeAttr(t(lang, 'editor.pinField'))}" aria-label="${escapeAttr(t(lang, 'editor.pinField'))}">
                  ${icon('pin', 12)}
                </button>
              </span>
            </div>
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

  // Sync tag chips & programmatic field values incrementally when in Fields mode
  if (ed.tab === 'fields' && leftEl) {
    renderTagChips(leftEl, ed.tags);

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

  // 3. Preview Header (Front / Back / Both toggle + Cloze ordinal switcher)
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
            <button type="button" class="segmented-item${ed.previewSide === 'both' ? ' is-active' : ''}" data-preview-side="both" style="height:24px;padding:0 10px;font-size:12px;">
              ${escapeHtml(t(lang, 'editor.bothSides'))}
            </button>
          </div>
        </div>
      `;
    }
  }

  // 4. Right Pane Live Card Surface (Front, Back, or Stacked Both)
  const hasAnyContent = (ed.fieldValues || []).some((v) => String(v || '').trim().length > 0);
  // Only display the native renderer's result, including for unsaved templates.
  const frontHtml = ed.preview?.front_html || '';
  const backHtml = ed.preview?.back_html || '';
  const frontAudio = ed.preview?.front_audio ?? [];
  const backAudio = ed.preview?.back_audio ?? [];
  const css = ed.preview?.css ?? nt?.css ?? '';
  const previewRenderSig = JSON.stringify([hasAnyContent, ed.previewSide, lang, frontHtml, backHtml, frontAudio, backAudio, css]);
  if (previewRenderSig !== lastPreviewRenderSig) {
    lastPreviewRenderSig = previewRenderSig;
    const surfaceEl = pageEl.querySelector('#editor-preview-surface');
    if (surfaceEl) {
      stopCardAudio(surfaceEl);
      const prevBothFront = surfaceEl.querySelector('[data-preview-both-front]');
      const prevBothBack = surfaceEl.querySelector('[data-preview-both-back]');
      if (prevBothFront) stopCardAudio(prevBothFront);
      if (prevBothBack) stopCardAudio(prevBothBack);

      if (!hasAnyContent && !frontHtml && !backHtml && !frontAudio.length && !backAudio.length) {
        surfaceEl.innerHTML = `<div style="padding:36px 16px;text-align:center;color:var(--ink-subtle);font-size:13.5px;">${escapeHtml(pick(lang, '在左侧输入内容后，此处将实时渲染卡片效果（支持 Markdown、KaTeX 公式、注音、图片与语音）', 'Type in the fields on the left to preview live card rendering (Markdown, KaTeX math, furigana, images & audio).'))}</div>`;
      } else if (ed.previewSide === 'both') {
        surfaceEl.innerHTML = `
          <div class="editor-preview-stack">
            <div>
              <div class="editor-preview-side-tag">${escapeHtml(t(lang, 'inspector.front'))}</div>
              <div data-preview-both-front></div>
            </div>
            <div style="border-top:1px dashed var(--border);padding-top:12px;">
              <div class="editor-preview-side-tag">${escapeHtml(t(lang, 'inspector.back'))}</div>
              <div data-preview-both-back></div>
            </div>
          </div>
        `;
        renderCardInto(surfaceEl.querySelector('[data-preview-both-front]'), { html: frontHtml, css, audio: frontAudio, lang, side: 'front' });
        renderCardInto(surfaceEl.querySelector('[data-preview-both-back]'), { html: backHtml, css, audio: backAudio, lang, side: 'back' });
      } else {
        const html = ed.previewSide === 'back' ? backHtml : frontHtml;
        renderCardInto(surfaceEl, {
          html,
          css,
          audio: ed.previewSide === 'back' ? backAudio : frontAudio,
          lang,
          side: ed.previewSide === 'back' ? 'back' : 'front',
        });
      }
    }
  }
}
