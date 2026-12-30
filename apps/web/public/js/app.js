/**
 * Recolo Web Application Assembly, Centralized Actions, Keyboard Engine & Live SSE Sync
 * Consumes `recolo.rpc.v2` via `/api/rpc`, `/api/events`, and `/api/upload/*` / `/api/download/*`.
 */

import { rpc, uploadFile, subscribeEvents, clientId, isCloud } from './rpc.js';
import { store, toast, createInitialState, applyThemeAndLang, loadPersistedPrefs, savePersistedPrefs } from './store.js';
import { t, pick, formatDeckPath } from './i18n.js';
import { stopAllCardAudio } from './card_renderer.js';
import { mountShell, isModalOpen, closeModal, openConfirmModal, openShortcutsModal } from './views/shell.js';
import {
  openDeckInlineForm,
  closeDeckInlineForm,
  isDeckInlineFormOpen,
  closeDeckPopover,
  isDeckPopoverOpen,
} from './views/decks.js';
import { replayActiveReviewAudio, stopActiveReviewAudio } from './views/review.js';
import { stepBrowserSelection } from './views/browser.js';
import {
  getEditorTemplateDraft,
  resetEditorTemplateDraft,
  forceResetEditorInputs,
  hasUnsavedEditorChanges,
  markTemplateSaved,
  commitPendingTag,
} from './views/editor.js';
import { isCompactFocusEnabled, setSettingsRebuildState, isRebuildCancelled } from './views/settings.js';

const VALID_ROUTES = new Set(['decks', 'review', 'browser', 'editor', 'statistics', 'settings']);

let stateReqSeq = 0;
let editorLoadSeq = 0;
let reviewRenderSeq = 0;
let sseRefreshTimer = null;
let reviewMutating = false;
let browserReqSeq = 0;
let detailReqSeq = 0;
let previewReqSeq = 0;
let dupReqSeq = 0;
let statsReqSeq = 0;

function hasDraft() {
  const { editor } = store.get();
  return Boolean(editor.dirty || editor.pendingTag || getEditorTemplateDraft().dirty);
}

// Navigation keeps the draft alive. Only ask before replacing its contents.
function guardEditorReplacement(proceed) {
  const { editor, lang } = store.get();
  if (editor.saving) {
    toast(pick(lang, '正在保存，请稍候', 'Please wait for the save to finish'), { tone: 'info' });
    return;
  }
  if (!hasDraft()) return proceed();
  openConfirmModal({
    title: pick(lang, '放弃尚未保存的更改？', 'Discard unsaved changes?'),
    description: pick(lang, '当前笔记或模板的草稿将被替换。', 'This replaces the current note or template draft.'),
    confirmLabel: pick(lang, '放弃更改', 'Discard changes'),
    danger: true,
    onConfirm: proceed,
  });
}

function showError(err, fallbackZh = '操作失败', fallbackEn = 'Action failed') {
  const lang = store.get().lang;
  const messages = {
    STALE_REVIEW: pick(lang, '其他页面已修改复习记录或卡片，已请求刷新。请核对后再操作。', 'Another page changed this review. Check the refreshed card before continuing.'),
    STALE_NOTE: pick(lang, '这条笔记已在其他页面修改，草稿仍保留。请复制草稿后重新打开笔记。', 'This note changed in another tab. Your draft is intact. Copy it before reopening.'),
    STALE_TEMPLATE: pick(lang, '模板已在其他页面修改。请复制草稿后重新打开。', 'The template changed in another tab. Copy your draft before reopening.'),
  };
  if (err?.code === 'STALE_REVIEW') actions.refreshState({ includeReview: true, silent: true });
  const detail = messages[err?.code] || err?.message || pick(lang, fallbackZh, fallbackEn);
  toast(`${t(lang, 'common.errorPrefix')}${detail}`, { tone: 'error', duration: 5200 });
}

async function downloadArchive(url, filename) {
  let objectUrl;
  try {
    // Local exports can be very large. Cloud transfers are size-limited, so
    // inspect the response before saving a possible JSON error as a backup.
    if (isCloud) {
      const res = await fetch(url, { headers: { 'X-Recolo-Client': clientId } });
      if (!res.ok || !res.headers.get('Content-Disposition')?.startsWith('attachment')) {
        const failure = await res.json().catch(() => null);
        throw new Error(failure?.error?.message || pick(store.get().lang, '无法下载，请重新登录后再试。', 'Sign in and retry the download.'));
      }
      objectUrl = URL.createObjectURL(await res.blob());
    }
    const link = document.createElement('a');
    link.href = objectUrl || url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } catch (err) {
    showError(err);
  } finally {
    if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
  }
}

function getRouteFromLocation() {
  try {
    const raw = (window.location.pathname || '/').replace(/^\/+|\/+$/g, '').toLowerCase();
    if (VALID_ROUTES.has(raw)) return raw;
    const hash = (window.location.hash || '').replace(/^#\/?/, '').toLowerCase();
    if (VALID_ROUTES.has(hash)) return hash;
  } catch (_err) { /* ignore */ }
  return 'decks';
}

function hydrateUrlFiltersIntoStore() {
  try {
    const sp = new URLSearchParams(window.location.search || '');
    const deck = sp.get('deck') || '';
    const q = sp.get('q') || '';
    const st = sp.get('state') || '';
    if (deck || q || st) {
      store.set((prev) => ({
        ...(deck ? { selectedDeckPath: deck } : {}),
        browser: {
          ...prev.browser,
          ...(deck ? { deckPrefix: deck } : {}),
          ...(q ? { query: q } : {}),
          ...(st ? { state: st } : {}),
        },
        ...(deck ? { stats: { ...prev.stats, deckPrefix: deck } } : {}),
      }));
    }
  } catch (_err) { /* ignore */ }
}

function buildRouteUrl(route, state = store.get()) {
  const pathPart = route === 'decks' ? '/' : `/${route}`;
  const sp = new URLSearchParams();
  if (route === 'browser') {
    if (state.browser.deckPrefix) sp.set('deck', state.browser.deckPrefix);
    if (state.browser.query) sp.set('q', state.browser.query);
    if (state.browser.state && state.browser.state !== 'all') sp.set('state', state.browser.state);
  } else if (state.selectedDeckPath && (route === 'decks' || route === 'review' || route === 'statistics')) {
    sp.set('deck', state.selectedDeckPath);
  }
  const qs = sp.toString();
  return qs ? `${pathPart}?${qs}` : pathPart;
}

function pushRouteUrl(route, { replace = false } = {}) {
  try {
    const target = buildRouteUrl(route, store.get());
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== target) {
      if (replace) window.history.replaceState({ route }, '', target);
      else window.history.pushState({ route }, '', target);
    }
  } catch (_err) { /* ignore */ }
}

function mergeReviewSlice(slice, deckPrefix) {
  if (!slice || typeof slice !== 'object') return;
  if (deckPrefix !== store.get().selectedDeckPath) {
    actions.refreshState({ silent: true });
    return;
  }
  ++stateReqSeq;
  ++reviewRenderSeq;
  store.set((prev) => {
    const prevVault = prev.vault || {};
    const nextVault = {
      ...prevVault,
      can_undo: slice.can_undo !== undefined ? Boolean(slice.can_undo) : prevVault.can_undo,
      undo_event_uid: slice.undo_event_uid,
      study_day: slice.study_day ?? prevVault.study_day,
      totals: slice.totals ?? prevVault.totals,
      decks: slice.decks ?? prevVault.decks,
      active_card: slice.active_card !== undefined ? slice.active_card : prevVault.active_card,
    };
    return {
      vault: nextVault,
      loading: false,
      review: {
        ...prev.review,
        revealed: false,
        typedAnswer: '',
        renderedBack: null,
        exactMatch: null,
        cardStartedAt: Date.now(),
        flipping: false,
        animatingOut: false,
      },
    };
  });
}

function resetVaultViews() {
  ++stateReqSeq;
  ++browserReqSeq;
  ++detailReqSeq;
  ++previewReqSeq;
  ++editorLoadSeq;
  ++statsReqSeq;
  ++reviewRenderSeq;
  stopActiveReviewAudio();
  const { browser, review, stats, editor } = createInitialState();
  const patch = { vault: null, selectedDeckPath: '', inspectorOpen: false, browser, review, stats };
  if (!hasDraft()) {
    resetEditorTemplateDraft();
    forceResetEditorInputs();
    patch.editor = editor;
  }
  store.set(patch);
}

// Deck filters use names in RPC calls. Follow the same deck UID when a
// parent is renamed, or clear the filter when that deck has been removed.
function remapDeckPaths(state, vault, patch) {
  if (!state.vault?.decks?.length) return;
  const oldIds = new Map(state.vault.decks.map((d) => [d.full_path, d.uid]));
  const paths = new Map(vault.decks.map((d) => [d.uid, d.full_path]));
  const remap = (path) => oldIds.has(path) ? (paths.get(oldIds.get(path)) || '') : path;
  const selected = remap(state.selectedDeckPath);
  if (selected !== state.selectedDeckPath) patch.selectedDeckPath = selected;
  for (const key of ['browser', 'stats']) {
    const deckPrefix = remap(state[key].deckPrefix);
    if (deckPrefix !== state[key].deckPrefix) patch[key] = { ...state[key], deckPrefix };
  }
  if ([...state.collapsedDecks].some((path) => path !== remap(path))) {
    patch.collapsedDecks = new Set([...state.collapsedDecks].map(remap).filter(Boolean));
  }
}

function selectedCard(state, uid) {
  if (!uid) return null;
  if (state.vault?.active_card?.card_uid === uid) return state.vault.active_card;
  if (state.browser.cardDetail?.card_uid === uid) return state.browser.cardDetail;
  return state.browser.rows.find((row) => row.card_uid === uid);
}

function ensureEditorDefaults(vault) {
  if (!vault) return;
  const decks = vault.decks || [];
  const noteTypes = vault.note_types || [];
  const ed = store.get().editor;
  if (ed.noteUid || ed.saving || hasDraft()) return;
  const nextDeckUid = decks.some((d) => d.uid === ed.deckUid)
    ? ed.deckUid
    : (decks.find((d) => d.full_path === store.get().selectedDeckPath)?.uid || decks[0]?.uid || '');
  const nextNt = noteTypes.find((n) => n.uid === ed.noteTypeUid) || noteTypes[0] || null;
  const nextNtUid = nextNt?.uid || '';
  const fieldLen = Array.isArray(nextNt?.fields) ? nextNt.fields.length : 2;
  const nextFields = ed.fieldValues.length === fieldLen
    ? ed.fieldValues
    : Array.from({ length: fieldLen }, (_, i) => ed.fieldValues[i] || '');

  if (nextDeckUid !== ed.deckUid || nextNtUid !== ed.noteTypeUid || nextFields !== ed.fieldValues) {
    store.set((prev) => ({
      editor: {
        ...prev.editor,
        deckUid: nextDeckUid,
        noteTypeUid: nextNtUid,
        fieldValues: nextFields,
      },
    }));
  }
}

/* --------------------------------------------------------------------------
   Global Hidden File Picker for `.apkg`
   -------------------------------------------------------------------------- */
let apkgPickerEl = null;

function ensureApkgPicker() {
  if (apkgPickerEl && apkgPickerEl.isConnected) return apkgPickerEl;
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.apkg,.colpkg';
  inp.hidden = true;
  inp.id = 'global-apkg-input';
  inp.addEventListener('change', () => {
    const file = inp.files?.[0];
    inp.value = '';
    if (file) actions.importApkgFile(file);
  });
  document.body.appendChild(inp);
  apkgPickerEl = inp;
  return inp;
}

/* --------------------------------------------------------------------------
   Centralized Application Actions
   -------------------------------------------------------------------------- */
let hadStoredPrefsOnBoot = false;

export const actions = {
  async refreshState({ deckPrefix, includeReview, syncMeta = false, silent = false } = {}) {
    const st = store.get();
    const seq = ++stateReqSeq;
    const prefix = deckPrefix !== undefined ? deckPrefix : (st.selectedDeckPath || '');
    const needReview = includeReview !== undefined ? includeReview : (st.route === 'review' || !st.ready);
    if (!silent) store.set({ loading: true });

    try {
      const vault = await rpc('vault.state', {
        deck_prefix: prefix,
        include_review: needReview,
      }, { isCurrent: () => seq === stateReqSeq });

      if (seq !== stateReqSeq) return null;
      const latest = store.get();
      const patch = {
        ready: true,
        loading: false,
        error: null,
        vault,
      };

      remapDeckPaths(latest, vault, patch);
      if (syncMeta && vault?.meta && !hadStoredPrefsOnBoot) {
        if (vault.meta.theme === 'dark' || vault.meta.theme === 'light') patch.theme = vault.meta.theme;
        if (vault.meta.language === 'en' || vault.meta.language === 'zh') patch.lang = vault.meta.language;
        if (typeof vault.meta.reduced_motion === 'boolean') patch.reducedMotion = vault.meta.reduced_motion;
      }

      // Ignore older responses and preserve text typed while a refresh ran.
      const prevCard = latest.vault?.active_card;
      const nextCard = vault?.active_card;
      if (nextCard?.card_uid !== prevCard?.card_uid || nextCard?.revision !== prevCard?.revision) {
        ++reviewRenderSeq;
        stopActiveReviewAudio();
        patch.review = {
          ...latest.review,
          revealed: false,
          typedAnswer: '',
          renderedBack: null,
          exactMatch: null,
          cardStartedAt: Date.now(),
          flipping: false,
          animatingOut: false,
        };
      }

      store.set(patch);
      if (patch.collapsedDecks) savePersistedPrefs(store.get());
      if (needReview && patch.selectedDeckPath !== undefined && prefix !== patch.selectedDeckPath) {
        return actions.refreshState({ includeReview: true, silent });
      }
      ensureEditorDefaults(vault);
      return vault;
    } catch (err) {
      if (seq !== stateReqSeq) return null;
      store.set({ ready: true, loading: false, error: err?.message || 'Core unavailable' });
      if (!silent) showError(err, '无法连接到 Recolo', 'Could not reach Recolo');
      return null;
    }
  },

  navigate(route, { pushUrl = true } = {}) {
    if (!VALID_ROUTES.has(route)) route = 'decks';
    ++editorLoadSeq;
    const prevRoute = store.get().route;
    if (prevRoute !== route) {
      if (prevRoute === 'review') ++reviewRenderSeq;
      stopActiveReviewAudio();
      if (prevRoute === 'editor') stopAllCardAudio();
    }

    if (prevRoute === 'editor' && route !== 'editor') commitPendingTag();
    const patch = { route, mobileDrawerOpen: false };
    if (route !== 'review' && store.get().review.flipping) {
      patch.review = { ...store.get().review, flipping: false };
    }
    if (route !== 'review' && store.get().focusMode) {
      patch.focusMode = false;
    }
    store.set(patch);
    if (pushUrl) pushRouteUrl(route);

    if (route === 'review') {
      actions.refreshState({ includeReview: true, silent: true });
    } else if (route === 'browser') {
      actions.queryBrowser();
      actions.loadBrowserTags();
    } else if (route === 'statistics') {
      actions.loadStats();
    } else if (route === 'editor') {
      ensureEditorDefaults(store.get().vault);
      actions.requestEditorPreview();
    }
  },

  toggleSidebar() {
    store.set((prev) => ({ sidebarOpen: !prev.sidebarOpen }));
    savePersistedPrefs(store.get());
  },

  toggleInspector() {
    const next = !store.get().inspectorOpen;
    store.set({ inspectorOpen: next });
    if (next && store.get().route === 'browser' && !store.get().browser.activeCardUid) {
      const first = store.get().browser.rows?.[0];
      if (first) actions.inspectBrowserCard(first.card_uid);
    }
  },

  toggleFocusMode() {
    const st = store.get();
    if (st.route !== 'review') {
      actions.startStudy(st.selectedDeckPath || '', { enterFocus: true });
      return;
    }
    store.set((prev) => ({ focusMode: !prev.focusMode }));
  },

  openPalette() {
    closeModal();
    closeDeckPopover();
    store.set({ paletteOpen: true });
  },

  closePalette() {
    store.set({ paletteOpen: false });
  },

  toggleDeckCollapse(fullPath) {
    if (!fullPath) return;
    store.set((prev) => {
      const next = new Set(prev.collapsedDecks);
      if (next.has(fullPath)) next.delete(fullPath);
      else next.add(fullPath);
      return { collapsedDecks: next };
    });
    savePersistedPrefs(store.get());
  },

  selectSidebarDeck(fullPath) {
    const st = store.get();
    store.set({ selectedDeckPath: fullPath });
    if (st.route === 'browser') {
      store.set((prev) => ({
        browser: { ...prev.browser, deckPrefix: fullPath, offset: 0, selectedIds: new Set() },
      }));
      actions.queryBrowser({ deckPrefix: fullPath, offset: 0 });
      actions.loadBrowserTags(fullPath);
      pushRouteUrl('browser', { replace: true });
    } else if (st.route === 'statistics') {
      store.set((prev) => ({
        stats: { ...prev.stats, deckPrefix: fullPath },
      }));
      actions.loadStats({ deckPrefix: fullPath });
      pushRouteUrl('statistics', { replace: true });
    } else if (st.route === 'review') {
      actions.startStudy(fullPath);
    } else if (st.route !== 'decks') {
      actions.navigate('decks');
    } else {
      pushRouteUrl('decks', { replace: true });
    }
  },

  openNewDeckForm() {
    if (store.get().route !== 'decks') {
      actions.navigate('decks');
    }
    requestAnimationFrame(() => openDeckInlineForm());
  },

  /* ---- Decks CRUD ---- */
  async createDeck(name, parentPath = '') {
    try {
      const res = await rpc('deck.create', {
        name,
        ...(parentPath ? { parent_path: parentPath } : {}),
      });
      await actions.refreshState({ silent: true });
      const lang = store.get().lang;
      toast(pick(lang, `已创建卡组「${formatDeckPath(res?.full_path || name)}」`, `Created deck "${formatDeckPath(res?.full_path || name)}"`), { tone: 'ok' });
    } catch (err) {
      showError(err);
    }
  },

  async renameDeck(deckUid, name) {
    try {
      await rpc('deck.rename', { deck_uid: deckUid, name });
      await actions.refreshState({ silent: true });
      toast(pick(store.get().lang, '卡组名称已更新', 'Deck renamed'), { tone: 'ok' });
    } catch (err) {
      showError(err);
    }
  },

  async deleteDeck(deckUid) {
    try {
      await rpc('deck.delete', { deck_uid: deckUid });
      store.set({ selectedDeckPath: '' });
      await actions.refreshState({ silent: true });
      toast(pick(store.get().lang, '已删除卡组', 'Deck deleted'), { tone: 'ok' });
    } catch (err) {
      showError(err);
    }
  },

  async setDeckLimits(deckUid, newLimit, reviewLimit) {
    try {
      await rpc('deck.set_limits', {
        deck_uid: deckUid,
        new_limit: newLimit,
        review_limit: reviewLimit,
      });
      await actions.refreshState({ silent: true });
      toast(pick(store.get().lang, '每日限额已保存', 'Daily limits updated'), { tone: 'ok' });
    } catch (err) {
      showError(err);
    }
  },

  /* ---- Active Review & Custom Study ---- */
  async startStudy(deckPrefix = '', { enterFocus = false } = {}) {
    ++reviewRenderSeq;
    ++editorLoadSeq;
    stopActiveReviewAudio();
    const autoFocus = enterFocus || isCompactFocusEnabled();
    stopAllCardAudio();
    store.set((prev) => ({
      selectedDeckPath: deckPrefix,
      vault: prev.vault ? { ...prev.vault, active_card: null } : null,
      route: 'review',
      focusMode: autoFocus,
      mobileDrawerOpen: false,
      review: {
        ...prev.review,
        revealed: false,
        typedAnswer: '',
        renderedBack: null,
        exactMatch: null,
        cardStartedAt: Date.now(),
        flipping: false,
        animatingOut: false,
      },
    }));
    pushRouteUrl('review');
    await actions.refreshState({ deckPrefix, includeReview: true, silent: true });
  },

  async runCustomStudy(params) {
    markLocalMutation();
    const lang = store.get().lang;
    try {
      const res = await rpc('review.custom_study', params);
      const prefix = params?.deck_prefix || store.get().selectedDeckPath || '';
      store.set({
        selectedDeckPath: prefix,
        route: 'review',
        mobileDrawerOpen: false,
      });
      mergeReviewSlice(res);
      pushRouteUrl('review');
      const count = Number(res?.affected ?? 0);
      toast(
        pick(
          lang,
          `自定义学习已就绪（纳入 ${count} 项）`,
          `Custom study session ready (${count} item${count === 1 ? '' : 's'} queued)`
        ),
        { tone: 'ok' }
      );
    } catch (err) {
      showError(err);
    }
  },

  async revealAnswer() {
    const st = store.get();
    const card = st.vault?.active_card;
    if (!card || st.review.revealed || st.review.flipping || reviewMutating) return;
    const seq = ++reviewRenderSeq;

    const typed = st.review.typedAnswer || '';
    if (card.has_type_answer) {
      store.set((prev) => ({ review: { ...prev.review, flipping: true } }));
      try {
        const res = await rpc('review.render', {
          card_uid: card.card_uid,
          typed_answer: typed,
          expected_revision: card.revision,
        });
        if (seq !== reviewRenderSeq) return;
        store.set((prev) => ({
          review: {
            ...prev.review,
            revealed: true,
            flipping: false,
            renderedBack: res,
            exactMatch: typeof res?.exact_match === 'boolean' ? res.exact_match : null,
          },
        }));
      } catch (err) {
        if (seq !== reviewRenderSeq) return;
        store.set((prev) => ({
          review: { ...prev.review, flipping: false },
        }));
        showError(err);
      }
      return;
    }

    store.set((prev) => ({
      review: { ...prev.review, revealed: true, flipping: false },
    }));
  },

  async commitRating(rating) {
    if (reviewMutating) return;
    const st = store.get();
    const card = st.vault?.active_card;
    if (!card || !st.review.revealed) return;

    reviewMutating = true;
    stopActiveReviewAudio();
    const elapsedMs = Math.max(200, Math.min(300000, Date.now() - (st.review.cardStartedAt || Date.now())));

    store.set((prev) => ({ review: { ...prev.review, animatingOut: true } }));
    try {
      const slice = await rpc('review.commit', {
        card_uid: card.card_uid,
        expected_revision: card.revision,
        rating,
        duration_ms: elapsedMs,
        deck_prefix: st.selectedDeckPath || '',
      });
      store.set((prev) => ({
        review: {
          ...prev.review,
          sessionDone: prev.review.sessionDone + 1,
          sessionAgain: prev.review.sessionAgain + (rating === 1 ? 1 : 0),
          sessionGood: prev.review.sessionGood + (rating >= 3 ? 1 : 0),
          sessionHistory: [...(prev.review.sessionHistory || []), rating],
        },
      }));
      mergeReviewSlice(slice, st.selectedDeckPath);
    } catch (err) {
      store.set((prev) => ({ review: { ...prev.review, animatingOut: false } }));
      showError(err);
    } finally {
      reviewMutating = false;
    }
  },

  async undoReview() {
    if (reviewMutating) return;
    const st = store.get();
    if (!st.vault?.can_undo) return;

    reviewMutating = true;
    stopActiveReviewAudio();
    try {
      const slice = await rpc('review.undo', {
        expected_event_uid: st.vault.undo_event_uid,
        deck_prefix: st.selectedDeckPath || '',
      });
      store.set((prev) => {
        const hist = [...(prev.review.sessionHistory || [])];
        const lastRating = hist.pop();
        return {
          review: {
            ...prev.review,
            sessionDone: Math.max(0, prev.review.sessionDone - 1),
            sessionAgain: Math.max(0, prev.review.sessionAgain - (lastRating === 1 ? 1 : 0)),
            sessionGood: Math.max(0, prev.review.sessionGood - (lastRating && lastRating >= 3 ? 1 : 0)),
            sessionHistory: hist,
          },
        };
      });
      mergeReviewSlice(slice, st.selectedDeckPath);
      toast(pick(store.get().lang, '已撤销上一次复习', 'Undid last review'), { tone: 'info' });
    } catch (err) {
      showError(err);
    } finally {
      reviewMutating = false;
    }
  },

  async buryCurrentCard() {
    if (reviewMutating) return;
    const st = store.get();
    const card = st.vault?.active_card;
    if (!card) return;

    reviewMutating = true;
    stopActiveReviewAudio();
    try {
      const slice = await rpc('review.bury', {
        card_uid: card.card_uid,
        expected_revision: card.revision,
        deck_prefix: st.selectedDeckPath || '',
      });
      mergeReviewSlice(slice, st.selectedDeckPath);
      toast(pick(store.get().lang, '已搁置至明日', 'Card buried until tomorrow'), { tone: 'info' });
    } catch (err) {
      showError(err);
    } finally {
      reviewMutating = false;
    }
  },

  async suspendCurrentCard() {
    if (reviewMutating) return;
    const st = store.get();
    const card = st.vault?.active_card;
    if (!card) return;

    reviewMutating = true;
    stopActiveReviewAudio();
    const nextSuspended = !Boolean(card.suspended);
    try {
      const slice = await rpc('review.suspend', {
        card_uid: card.card_uid,
        expected_revision: card.revision,
        suspended: nextSuspended,
        deck_prefix: st.selectedDeckPath || '',
      });
      mergeReviewSlice(slice, st.selectedDeckPath);
      const lang = store.get().lang;
      toast(
        nextSuspended ? pick(lang, '已暂停该卡片', 'Card suspended') : pick(lang, '已恢复该卡片', 'Card unsuspended'),
        {
          tone: 'info',
          actionLabel: pick(lang, '撤回', 'Undo'),
          onAction: () => actions.suspendCardByUid(card.card_uid, !nextSuspended),
        }
      );
    } catch (err) {
      showError(err);
    } finally {
      reviewMutating = false;
    }
  },

  async buryCardByUid(cardUid) {
    try {
      const st = store.get();
      const slice = await rpc('review.bury', {
        card_uid: cardUid, deck_prefix: st.selectedDeckPath || '', expected_revision: selectedCard(st, cardUid)?.revision,
      });
      mergeReviewSlice(slice, st.selectedDeckPath);
      if (st.route === 'browser') {
        await actions.queryBrowser();
        if (store.get().browser.activeCardUid === cardUid) await actions.inspectBrowserCard(cardUid);
      }
      toast(pick(store.get().lang, '已搁置卡片', 'Card buried'), { tone: 'info' });
    } catch (err) {
      showError(err);
    }
  },

  async suspendCardByUid(cardUid, suspended) {
    try {
      const st = store.get();
      const slice = await rpc('review.suspend', {
        card_uid: cardUid, suspended, deck_prefix: st.selectedDeckPath || '', expected_revision: selectedCard(st, cardUid)?.revision,
      });
      mergeReviewSlice(slice, st.selectedDeckPath);
      if (st.route === 'browser') {
        await actions.queryBrowser();
        if (store.get().browser.activeCardUid === cardUid) await actions.inspectBrowserCard(cardUid);
      }
      const lang = store.get().lang;
      toast(suspended ? pick(lang, '已暂停卡片', 'Card suspended') : pick(lang, '已恢复卡片', 'Card unsuspended'), { tone: 'info' });
    } catch (err) {
      showError(err);
    }
  },

  /* ---- Card Browser, Tags & Inspector ---- */
  async loadBrowserTags(deckPrefix) {
    const pref = deckPrefix !== undefined ? deckPrefix : (store.get().browser.deckPrefix || '');
    try {
      const res = await rpc('tag.list', pref ? { deck_prefix: pref } : {});
      if (Array.isArray(res?.tags)) {
        store.set((prev) => ({
          browser: { ...prev.browser, availableTags: res.tags },
        }));
      }
    } catch (_err) { /* ignore non-critical tag list error */ }
  },

  async queryBrowser(overrides = {}) {
    const seq = ++browserReqSeq;
    const prevB = store.get().browser;
    const nextB = { ...prevB, ...overrides };

    store.set((prev) => ({
      browser: { ...prev.browser, ...overrides, loading: true },
    }));
    if (store.get().route === 'browser') {
      pushRouteUrl('browser', { replace: true });
    }

    try {
      const reqPayload = {
        deck_prefix: nextB.deckPrefix || '',
        query: nextB.query || '',
        state: nextB.state || 'all',
        tag: nextB.tag || '',
        sort_by: nextB.sortBy || 'due',
        offset: nextB.offset || 0,
        limit: nextB.limit || 50,
      };
      if (nextB.sortDir) reqPayload.sort_dir = nextB.sortDir;

      const res = await rpc('browser.query', reqPayload);
      if (seq !== browserReqSeq) return;
      const rows = Array.isArray(res?.rows) ? res.rows : [];
      const total = Number(res?.total || 0);
      if (rows.length === 0 && nextB.offset > 0 && nextB.offset >= total) {
        return actions.queryBrowser({ offset: total ? Math.floor((total - 1) / nextB.limit) * nextB.limit : 0 });
      }
      const active = store.get().browser.activeCardUid;
      const visible = new Set(rows.map((row) => row.card_uid));
      const clearDetail = active && !visible.has(active);
      if (clearDetail) ++detailReqSeq;
      store.set((prev) => ({
        browser: {
          ...prev.browser,
          ...(clearDetail ? { activeCardUid: '', cardDetail: null, detailLoading: false } : {}),
          loading: false,
          total,
          selectedIds: new Set([...prev.browser.selectedIds].filter((uid) => visible.has(uid))),
          offset: Number(res?.offset ?? nextB.offset ?? 0),
          limit: Number(res?.limit ?? nextB.limit ?? 50),
          rows,
        },
      }));
    } catch (err) {
      if (seq !== browserReqSeq) return;
      store.set((prev) => ({ browser: { ...prev.browser, loading: false } }));
      showError(err);
    }
  },

  async inspectBrowserCard(cardUid) {
    if (!cardUid) return;
    const seq = ++detailReqSeq;
    store.set((prev) => ({
      inspectorOpen: true,
      browser: {
        ...prev.browser,
        activeCardUid: cardUid,
        cardDetail: prev.browser.cardDetail?.card_uid === cardUid ? prev.browser.cardDetail : null,
        detailLoading: true,
      },
    }));

    try {
      const detail = await rpc('browser.card_detail', { card_uid: cardUid, history_offset: 0, history_limit: 50 });
      if (seq !== detailReqSeq) return;
      store.set((prev) => ({
        browser: {
          ...prev.browser,
          cardDetail: detail,
          detailLoading: false,
        },
      }));
    } catch (err) {
      if (seq !== detailReqSeq) return;
      store.set((prev) => ({
        browser: { ...prev.browser, activeCardUid: '', cardDetail: null, detailLoading: false },
      }));
      showError(err);
    }
  },

  async loadMoreCardHistory(cardUid, historyOffset) {
    if (!cardUid) return;
    try {
      const more = await rpc('browser.card_detail', {
        card_uid: cardUid,
        history_offset: historyOffset,
        history_limit: 50,
      });
      store.set((prev) => {
        const cur = prev.browser.cardDetail;
        if (!cur || cur.card_uid !== cardUid) return prev;
        return {
          browser: {
            ...prev.browser,
            cardDetail: {
              ...cur,
              total_history: more?.total_history ?? cur.total_history,
              history: [...(cur.history || []), ...(Array.isArray(more?.history) ? more.history : [])],
            },
          },
        };
      });
    } catch (err) {
      showError(err);
    }
  },

  async runBrowserBulk(params) {
    try {
      const res = await rpc('browser.bulk', params);
      const affected = Number(res?.affected ?? params.card_uids?.length ?? 0);
      store.set((prev) => ({
        browser: { ...prev.browser, selectedIds: new Set() },
      }));
      await Promise.all([
        actions.queryBrowser(),
        actions.loadBrowserTags(),
        actions.refreshState({ silent: true }),
      ]);
      const activeUid = store.get().browser.activeCardUid;
      if (activeUid && params.action !== 'delete') {
        actions.inspectBrowserCard(activeUid);
      } else if (params.action === 'delete') {
        store.set((prev) => ({
          browser: { ...prev.browser, activeCardUid: '', cardDetail: null },
        }));
      }
      toast(pick(store.get().lang, `已批量处理 ${affected} 张卡片`, `Updated ${affected} cards`), { tone: 'ok' });
    } catch (err) {
      showError(err);
    }
  },

  /* ---- Card & Template Editor ---- */
  startNewNote() {
    return guardEditorReplacement(() => actions.resetEditor());
  },

  resetEditor() {
    ++editorLoadSeq;
    ++previewReqSeq;
    stopActiveReviewAudio();
    forceResetEditorInputs();
    const st = store.get();
    const decks = st.vault?.decks || [];
    const noteTypes = st.vault?.note_types || [];
    const deck = decks.find((d) => d.full_path === st.selectedDeckPath) || decks[0] || null;
    const nt = noteTypes.find((n) => n.uid === st.editor.noteTypeUid) || noteTypes[0] || null;
    const fieldCount = Array.isArray(nt?.fields) ? nt.fields.length : 2;
    const pins = st.editor.pinnedFields || {};
    const prevVals = st.editor.fieldValues || [];
    resetEditorTemplateDraft();
    forceResetEditorInputs();

    store.set({
      route: 'editor',
      focusMode: false,
      mobileDrawerOpen: false,
      editor: {
        noteUid: '',
        revision: '',
        deckUid: deck?.uid || st.editor.deckUid || '',
        noteTypeUid: nt?.uid || '',
        fieldValues: Array.from({ length: fieldCount }, (_, i) => (pins[i] ? (prevVals[i] || '') : '')),
        pinnedFields: pins,
        mediaRefs: [],
        duplicateInfo: null,
        tags: [],
        pendingTag: '',
        templateOrdinal: 0,
        clozeOrdinal: 1,
        previewSide: st.editor.previewSide || 'front',
        preview: null,
        tab: 'fields',
        dirty: false,
        saving: false,
      },
    });
    pushRouteUrl('editor');
    actions.requestEditorPreview();
    requestAnimationFrame(() => {
      const firstField = document.getElementById('editor-field-0');
      if (firstField instanceof HTMLElement) firstField.focus();
    });
  },

  openCardEditor(noteUid, cardUid = '') {
    const card = selectedCard(store.get(), cardUid);
    const ordinal = card?.note_uid === noteUid ? card.ordinal : undefined;
    return guardEditorReplacement(() => actions.loadNote(noteUid, ordinal));
  },

  async loadNote(noteUid, ordinal) {
    if (!noteUid) {
      actions.resetEditor();
      return;
    }
    const seq = ++editorLoadSeq;
    const original = store.get().editor;
    const originalTemplate = JSON.stringify(getEditorTemplateDraft());
    try {
      const note = await rpc('editor.load_note', { note_uid: noteUid });
      const current = store.get().editor;
      if (seq !== editorLoadSeq || current.fieldValues !== original.fieldValues || current.tags !== original.tags ||
          current.pendingTag !== original.pendingTag || current.deckUid !== original.deckUid || current.noteTypeUid !== original.noteTypeUid ||
          current.saving || JSON.stringify(getEditorTemplateDraft()) !== originalTemplate) return;
      ++previewReqSeq;
      stopActiveReviewAudio();
      forceResetEditorInputs();
      resetEditorTemplateDraft();
      const clozeOrds = Array.isArray(note?.cloze_ordinals) ? note.cloze_ordinals : [];
      const templates = store.get().vault?.note_types?.find((nt) => nt.uid === note.note_type_uid)?.templates || [];
      const template = !clozeOrds.length && templates.find((item) => item.ordinal === ordinal);
      store.set((prev) => ({
        route: 'editor',
        focusMode: false,
        mobileDrawerOpen: false,
        editor: {
          noteUid: note.note_uid || noteUid,
          revision: note.revision,
          deckUid: note.deck_uid || '',
          noteTypeUid: note.note_type_uid || '',
          fieldValues: Array.isArray(note.field_values) ? note.field_values : [],
          pinnedFields: prev.editor.pinnedFields || {},
          mediaRefs: [],
          duplicateInfo: null,
          tags: Array.isArray(note.tags) ? note.tags : [],
          pendingTag: '',
          templateOrdinal: template?.ordinal ?? templates[0]?.ordinal ?? 0,
          clozeOrdinal: clozeOrds.includes(ordinal) ? ordinal : (clozeOrds[0] || 1),
          previewSide: prev.editor.previewSide || 'front',
          preview: null,
          tab: 'fields',
          dirty: false,
          saving: false,
        },
      }));
      pushRouteUrl('editor');
      await actions.requestEditorPreview();
    } catch (err) {
      showError(err);
    }
  },

  async requestEditorPreview() {
    const st = store.get();
    const ed = st.editor;
    if (!ed.noteTypeUid) return;
    const seq = ++previewReqSeq;
    const draft = getEditorTemplateDraft();
    const useDraft = ed.tab === 'template' && draft.dirty && draft.key === `${ed.noteTypeUid}:${ed.templateOrdinal}`;
    try {
      const preview = await rpc('editor.preview', {
        deck_uid: ed.deckUid,
        note_type_uid: ed.noteTypeUid,
        field_values: ed.fieldValues || [],
        ...(useDraft ? { qfmt: draft.qfmt, afmt: draft.afmt, css: draft.css } : {}),
        template_ordinal: ed.templateOrdinal || 0,
        cloze_ordinal: ed.clozeOrdinal || 1,
        tags: ed.tags || [],
      });
      if (seq !== previewReqSeq) return;
      store.set((prev) => ({
        editor: { ...prev.editor, preview, clozeOrdinal: preview.active_cloze || 1 },
      }));
    } catch (_err) {
      // Quietly ignore transient preview errors while typing
    }
  },

  async checkEditorDuplicate() {
    const ed = store.get().editor;
    const front = String(ed.fieldValues?.[0] || '').trim();
    if (front.length < 2) {
      if (ed.duplicateInfo) {
        store.set((prev) => ({ editor: { ...prev.editor, duplicateInfo: null } }));
      }
      return;
    }
    const seq = ++dupReqSeq;
    try {
      const res = await rpc('editor.check_duplicate', {
        front,
        ...(ed.noteUid ? { exclude_note_uid: ed.noteUid } : {}),
      });
      if (seq !== dupReqSeq) return;
      store.set((prev) => ({
        editor: {
          ...prev.editor,
          duplicateInfo: Number(res?.duplicate_count || 0) > 0 ? res : null,
        },
      }));
    } catch (_err) { /* ignore transient check error */ }
  },

  async uploadEditorMedia(file) {
    if (!file) return null;
    const lang = store.get().lang;
    markLocalMutation();
    try {
      const res = await uploadFile('/api/upload/media', file);
      if (res?.rel_path) {
        store.set((prev) => ({
          editor: {
            ...prev.editor,
            mediaRefs: [...new Set([...(prev.editor.mediaRefs || []), res.rel_path])],
          },
        }));
      }
      toast(pick(lang, `已导入媒体：${res?.filename || file.name}`, `Uploaded media: ${res?.filename || file.name}`), { tone: 'ok' });
      return res;
    } catch (err) {
      showError(err);
      return null;
    }
  },

  async saveEditorNote() {
    commitPendingTag();
    const st = store.get();
    const ed = st.editor;
    if (ed.saving) return;
    if (!st.vault?.decks?.some((d) => d.uid === ed.deckUid)) {
      toast(pick(st.lang, '原卡组已不可用，请重新选择卡组。', 'Choose an available deck before saving.'), { tone: 'warn' });
      return;
    }
    const hasContent = (ed.fieldValues || []).some((v) => String(v || '').trim().length > 0);
    if (!hasContent) {
      toast(pick(st.lang, '请至少填写一个字段内容', 'Please enter content in at least one field'), { tone: 'warn' });
      return;
    }

    store.set((prev) => ({ editor: { ...prev.editor, saving: true } }));
    try {
      const payload = {
        deck_uid: ed.deckUid,
        note_type_uid: ed.noteTypeUid,
        field_values: ed.fieldValues,
        tags: ed.tags || [],
        media_refs: ed.mediaRefs || [],
      };
      if (ed.noteUid) {
        payload.note_uid = ed.noteUid;
        payload.expected_revision = ed.revision;
      }

      const res = await rpc('editor.save_note', payload);
      const isNew = !ed.noteUid;
      const lang = store.get().lang;

      commitPendingTag();
      const current = store.get().editor;
      const newer = current.fieldValues !== ed.fieldValues || current.tags !== ed.tags ||
        current.deckUid !== ed.deckUid || current.noteTypeUid !== ed.noteTypeUid;
      if (newer) {
        // A save of a new note may finish after another keystroke. Continue
        // editing that same note without dropping text or creating a duplicate.
        store.set({ editor: { ...current, noteUid: res.note_uid, revision: res.revision, dirty: true, saving: false } });
        toast(pick(lang, '笔记已保存，之后的更改尚未保存。', 'Saved note. Newer changes are still unsaved.'), { tone: 'info' });
      } else if (isNew) {
        ++previewReqSeq;
        // Ready for next card cleanly while keeping deck & note type selected
        const nts = store.get().vault?.note_types || [];
        const nt = nts.find((n) => n.uid === ed.noteTypeUid);
        const fieldLen = Array.isArray(nt?.fields) ? nt.fields.length : ed.fieldValues.length;
        const pins = ed.pinnedFields || {};
        const nextVals = Array.from({ length: fieldLen }, (_, i) => (pins[i] ? (ed.fieldValues[i] || '') : ''));
        const hasPinnedText = nextVals.some((v) => v.trim().length > 0);

        forceResetEditorInputs();
        store.set((prev) => ({
          editor: {
            ...prev.editor,
            noteUid: '',
            revision: '',
            fieldValues: nextVals,
            mediaRefs: [],
            duplicateInfo: null,
            preview: null,
            dirty: false,
            saving: false,
          },
        }));
        if (hasPinnedText) actions.requestEditorPreview();
        requestAnimationFrame(() => {
          const firstUnpinnedIdx = nextVals.findIndex((_, i) => !pins[i]);
          const targetIdx = firstUnpinnedIdx >= 0 ? firstUnpinnedIdx : 0;
          const fieldEl = document.getElementById(`editor-field-${targetIdx}`);
          if (fieldEl instanceof HTMLElement) fieldEl.focus();
        });
        toast(pick(lang, `已创建笔记（生成 ${res?.card_count ?? 1} 张卡片）`, `Note created (${res?.card_count ?? 1} card${(res?.card_count ?? 1) === 1 ? '' : 's'})`), { tone: 'ok' });
      } else {
        store.set((prev) => ({
          editor: { ...prev.editor, revision: res.revision, dirty: false, saving: false, duplicateInfo: null },
        }));
        toast(t(lang, 'editor.saved'), { tone: 'ok' });
      }
      await actions.refreshState({ silent: true });
    } catch (err) {
      store.set((prev) => ({ editor: { ...prev.editor, saving: false } }));
      showError(err);
    }
  },

  async saveEditorTemplate(draft) {
    const st = store.get();
    const ed = st.editor;
    if (ed.saving || !ed.noteTypeUid || draft.key !== `${ed.noteTypeUid}:${ed.templateOrdinal}`) return;

    store.set((prev) => ({ editor: { ...prev.editor, saving: true } }));
    try {
      const saved = await rpc('editor.save_template', {
        note_type_uid: ed.noteTypeUid,
        template_ordinal: ed.templateOrdinal || 0,
        expected_revision: draft.revision,
        qfmt: draft.qfmt,
        afmt: draft.afmt,
        css: draft.css,
      });
      await actions.refreshState({ silent: true });
      markTemplateSaved(draft, saved.revision);
      store.set((prev) => ({
        editor: { ...prev.editor, saving: false },
      }));
      await actions.requestEditorPreview();
      toast(t(store.get().lang, 'editor.templateSaved'), { tone: 'ok' });
    } catch (err) {
      store.set((prev) => ({ editor: { ...prev.editor, saving: false } }));
      showError(err);
    }
  },

  async deleteEditorNote(noteUid) {
    if (store.get().editor.saving || store.get().editor.noteUid !== noteUid) return;
    store.set((prev) => ({ editor: { ...prev.editor, saving: true } }));
    try {
      await rpc('editor.delete_note', { note_uid: noteUid, expected_revision: store.get().editor.revision });
      await actions.refreshState({ silent: true });
      actions.resetEditor();
      toast(pick(store.get().lang, '已删除笔记', 'Note deleted'), { tone: 'ok' });
    } catch (err) {
      store.set((prev) => ({ editor: { ...prev.editor, saving: false } }));
      showError(err);
    }
  },

  /* ---- Statistics ---- */
  async loadStats(overrides = {}) {
    const seq = ++statsReqSeq;
    const prevS = store.get().stats;
    const nextS = { ...prevS, ...overrides };

    store.set((prev) => ({
      stats: { ...prev.stats, ...overrides, loading: true, error: null },
    }));

    try {
      const data = await rpc('stats.report', {
        deck_prefix: nextS.deckPrefix || '',
        period_days: nextS.periodDays ?? 30,
        cal_year: nextS.calYear,
        cal_month: nextS.calMonth,
        selected_day_iso: nextS.selectedDayIso || '',
      });
      if (seq !== statsReqSeq) return;
      store.set((prev) => ({
        stats: {
          ...prev.stats,
          data,
          selectedDayIso: prev.stats.selectedDayIso || data?.selected_day?.day_iso || data?.day_iso || '',
          loading: false,
          error: null,
        },
      }));
    } catch (err) {
      if (seq !== statsReqSeq) return;
      store.set((prev) => ({
        stats: { ...prev.stats, loading: false, error: err?.message || 'Failed to load stats' },
      }));
    }
  },

  /* ---- Settings, FSRS-7 Optimizer, Media Health & Transfers ---- */
  async setTheme(theme) {
    if (theme !== 'light' && theme !== 'dark') return;
    store.set({ theme });
    applyThemeAndLang(store.get());
    savePersistedPrefs(store.get());
    try {
      const res = await rpc('settings.update', { theme });
      if (res?.meta) {
        store.set((prev) => ({ vault: prev.vault ? { ...prev.vault, meta: res.meta } : prev.vault }));
      }
    } catch (_err) { /* local preference still applies */ }
  },

  async setLanguage(lang) {
    if (lang !== 'zh' && lang !== 'en') return;
    store.set({ lang });
    applyThemeAndLang(store.get());
    savePersistedPrefs(store.get());
    try {
      const res = await rpc('settings.update', { language: lang });
      if (res?.meta) {
        store.set((prev) => ({ vault: prev.vault ? { ...prev.vault, meta: res.meta } : prev.vault }));
      }
    } catch (_err) { /* local preference still applies */ }
  },

  async setReducedMotion(reducedMotion) {
    store.set({ reducedMotion: Boolean(reducedMotion) });
    applyThemeAndLang(store.get());
    savePersistedPrefs(store.get());
    try {
      const res = await rpc('settings.update', { reduced_motion: Boolean(reducedMotion) });
      if (res?.meta) {
        store.set((prev) => ({ vault: prev.vault ? { ...prev.vault, meta: res.meta } : prev.vault }));
      }
    } catch (_err) { /* ignore */ }
  },

  setAutoPlayAudio(enabled) {
    store.set({ autoPlayAudio: Boolean(enabled) });
    savePersistedPrefs(store.get());
    const lang = store.get().lang;
    toast(
      enabled
        ? pick(lang, '已开启卡片自动发音', 'Auto-play card audio enabled')
        : pick(lang, '已关闭卡片自动发音', 'Auto-play card audio disabled'),
      { tone: 'info' }
    );
  },

  async updateStudySettings(params) {
    try {
      const res = await rpc('settings.update', params);
      if (res?.meta) {
        store.set((prev) => ({ vault: prev.vault ? { ...prev.vault, meta: res.meta } : prev.vault }));
      }
      await actions.refreshState({ silent: true });
      toast(pick(store.get().lang, '学习日设置已更新', 'Study day settings saved'), { tone: 'ok' });
    } catch (err) {
      showError(err);
    }
  },

  async updatePreset(params) {
    markLocalMutation();
    try {
      const res = await rpc('preset.update', params);
      if (res?.presets) {
        store.set((prev) => ({
          vault: prev.vault ? { ...prev.vault, presets: res.presets } : prev.vault,
        }));
      }
      await actions.refreshState({ silent: true });
      toast(pick(store.get().lang, 'FSRS-7 调度预设已更新', 'FSRS-7 preset updated'), { tone: 'ok' });
    } catch (err) {
      showError(err);
    }
  },

  async evaluateFsrs({ presetUid = '', optimize = false, apply = false } = {}) {
    const lang = store.get().lang;
    if (optimize) markLocalMutation();
    store.set((prev) => ({ settingsUi: { ...prev.settingsUi, fsrsBusy: true } }));
    try {
      const res = await rpc('preset.evaluate_fsrs', {
        ...(presetUid ? { preset_uid: presetUid } : {}),
        optimize,
        apply,
      });
      store.set((prev) => ({
        settingsUi: { ...prev.settingsUi, fsrsBusy: false, fsrsEval: res },
      }));
      if (optimize) {
        await actions.refreshState({ silent: true });
        if (res?.applied) {
          toast(pick(lang, `已根据 ${res.evaluated_reviews} 条复习记录优化并应用 FSRS-7 参数`, `Optimized & applied FSRS-7 weights from ${res.evaluated_reviews} reviews`), { tone: 'ok' });
        } else {
          toast(pick(lang, `已评估 ${res?.evaluated_reviews || 0} 条记录（至少需 16 条跨天复习样本才自动覆盖权重）`, `Evaluated ${res?.evaluated_reviews || 0} reviews (at least 16 subsequent reviews required to overwrite weights)`), { tone: 'info' });
        }
      } else {
        toast(pick(lang, `已完成 FSRS-7 校准度评估（${res?.evaluated_reviews || 0} 条记录）`, `Evaluated FSRS-7 calibration (${res?.evaluated_reviews || 0} reviews)`), { tone: 'ok' });
      }
    } catch (err) {
      store.set((prev) => ({ settingsUi: { ...prev.settingsUi, fsrsBusy: false } }));
      showError(err);
    }
  },

  async checkMediaHealth({ deleteUnused = false } = {}) {
    const lang = store.get().lang;
    if (deleteUnused) markLocalMutation();
    store.set((prev) => ({ settingsUi: { ...prev.settingsUi, mediaBusy: true } }));
    try {
      const res = await rpc('media.check', { delete_unused: deleteUnused });
      store.set((prev) => ({
        settingsUi: { ...prev.settingsUi, mediaBusy: false, mediaHealth: res },
      }));
      if (deleteUnused) {
        toast(pick(lang, `已清理 ${res?.deleted_unused || 0} 个未引用媒体文件`, `Cleaned ${res?.deleted_unused || 0} unused media file(s)`), { tone: 'ok' });
      } else {
        toast(pick(lang, `媒体库扫描完成（磁盘共 ${res?.total_files_on_disk || 0} 个文件）`, `Media scan complete (${res?.total_files_on_disk || 0} files on disk)`), { tone: 'ok' });
      }
    } catch (err) {
      store.set((prev) => ({ settingsUi: { ...prev.settingsUi, mediaBusy: false } }));
      showError(err);
    }
  },

  async switchScheduler(mode) {
    try {
      await rpc('scheduler.switch', { mode });
      await actions.refreshState({ silent: true });
      toast(
        pick(
          store.get().lang,
          `已切换调度引擎为 ${mode === 'rwkv' ? 'Hybrid RWKV' : 'FSRS-7'}`,
          `Switched scheduler to ${mode === 'rwkv' ? 'Hybrid RWKV' : 'FSRS-7'}`
        ),
        { tone: 'ok' }
      );
    } catch (err) {
      showError(err);
    }
  },

  async uploadGgufFile(file) {
    if (!file) return;
    const lang = store.get().lang;
    toast(pick(lang, `正在导入模型 ${file.name}…`, `Importing model ${file.name}…`), { tone: 'info' });
    try {
      await uploadFile('/api/upload/gguf', file);
      await actions.refreshState({ silent: true });
      toast(pick(lang, `RWKV 模型已导入：${file.name}`, `RWKV model imported: ${file.name}`), { tone: 'ok' });
    } catch (err) {
      showError(err);
    }
  },

  async runRwkvRebuild() {
    const lang = store.get().lang;
    setSettingsRebuildState(true);
    store.set((prev) => ({ vault: prev.vault ? { ...prev.vault } : prev.vault }));

    try {
      for (let guard = 0; guard < 1000; guard++) {
        if (isRebuildCancelled()) {
          toast(pick(lang, '已暂停 RWKV 状态重建', 'RWKV rebuild paused'), { tone: 'warn' });
          break;
        }
        const res = await rpc('scheduler.step_rebuild', { max_events: 500 });
        const done = Number(res?.done ?? res?.rwkv_rebuild_done ?? 0);
        const total = Number(res?.total ?? res?.rwkv_rebuild_total ?? 0);
        const finished = Boolean(res?.completed ?? res?.finished ?? (total === 0 || done >= total));

        store.set((prev) => {
          if (!prev.vault) return prev;
          return {
            vault: {
              ...prev.vault,
              meta: {
                ...prev.vault.meta,
                rwkv_rebuild_done: done,
                rwkv_rebuild_total: total,
                ...(res?.rwkv_status ? { rwkv_status: res.rwkv_status } : {}),
              },
            },
          };
        });

        if (finished) {
          toast(pick(lang, 'RWKV 记忆状态重建完成', 'RWKV state rebuild complete'), { tone: 'ok' });
          break;
        }
        await new Promise((r) => setTimeout(r, 30));
      }
    } catch (err) {
      showError(err);
    } finally {
      setSettingsRebuildState(false);
      await actions.refreshState({ silent: true });
    }
  },

  triggerApkgPicker() {
    ensureApkgPicker().click();
  },

  async importApkgFile(file) {
    if (!file) return;
    const lang = store.get().lang;
    toast(pick(lang, `正在导入 ${file.name}…`, `Importing ${file.name}…`), { tone: 'info' });
    try {
      const res = await uploadFile('/api/upload/apkg', file);
      await actions.refreshState({ silent: true });
      if (store.get().route === 'browser') {
        actions.queryBrowser();
        actions.loadBrowserTags();
      }
      if (store.get().route === 'statistics') actions.loadStats();
      const added = res?.notes_imported ?? res?.cards_imported ?? res?.imported ?? '';
      const skipped = Number(res?.notes_skipped_duplicate || 0);
      const skipPart = skipped > 0 ? pick(lang, `，跳过重复 ${skipped} 项`, `, ${skipped} duplicates skipped`) : '';
      const suffix = added !== '' ? pick(lang, `（导入 ${added} 项${skipPart}）`, ` (${added} imported${skipPart})`) : '';
      toast(pick(lang, `已导入 Anki 卡包：${file.name}${suffix}`, `Imported ${file.name}${suffix}`), { tone: 'ok' });
    } catch (err) {
      showError(err);
    }
  },

  exportApkg(deckPrefix = '') {
    const qs = deckPrefix ? `?deck_prefix=${encodeURIComponent(deckPrefix)}` : '';
    return downloadArchive(`/api/download/apkg${qs}`, 'recolo-export.apkg');
  },

  downloadBackup() {
    return downloadArchive('/api/download/backup', 'recolo-backup.tar.gz');
  },

  async restoreBackupFile(file) {
    if (!file) return;
    const lang = store.get().lang;
    toast(pick(lang, '正在恢复学习库备份…', 'Restoring vault backup…'), { tone: 'info' });
    try {
      await uploadFile('/api/upload/backup', file);
      resetVaultViews();
      await actions.refreshState({ silent: true });
      toast(pick(lang, '学习库已从备份恢复', 'Vault restored from backup'), { tone: 'ok' });
    } catch (err) {
      showError(err);
    }
  },

  async seedDemo(force = false) {
    const lang = store.get().lang;
    try {
      await rpc('demo.seed', { force });
      await actions.refreshState({ includeReview: true, silent: true });
      if (store.get().route === 'browser') {
        actions.queryBrowser();
        actions.loadBrowserTags();
      }
      if (store.get().route === 'statistics') actions.loadStats();
      toast(pick(lang, '示例学习库已载入（含公式、填空、语音与 45 天记录）', 'Showcase demo vault loaded (math, cloze, audio & 45-day stats)'), { tone: 'ok' });
    } catch (err) {
      showError(err);
    }
  },
};

/* --------------------------------------------------------------------------
   Global Keyboard Shortcut Engine (with Vim `G` Chord & `?` Help Modal)
   -------------------------------------------------------------------------- */
let gChordPending = false;
let gChordTimer = null;

function clearGChord() {
  gChordPending = false;
  if (gChordTimer !== null) {
    clearTimeout(gChordTimer);
    gChordTimer = null;
  }
}

function isEditableElement(el) {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

function wireGlobalKeyboard() {
  window.addEventListener('keydown', (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;

    const state = store.get();
    const mod = ev.metaKey || ev.ctrlKey;
    const keyLower = (ev.key || '').toLowerCase();
    const typing = isEditableElement(document.activeElement);

    // A held key must not grade or undo a second card after a fast reply.
    // Keep native text editing and browser-list arrow repetition intact.
    if (ev.repeat && !typing && state.route === 'review' &&
        ([' ', 'enter', '-', '@', 'f', 'e', '1', '2', '3', '4'].includes(keyLower) || (mod && keyLower === 'z'))) {
      ev.preventDefault();
      return;
    }

    // 1. Global Cmd/Ctrl+K -> Toggle Command Palette (always active)
    if (mod && !ev.altKey && !ev.shiftKey && keyLower === 'k') {
      ev.preventDefault();
      clearGChord();
      if (state.paletteOpen) actions.closePalette();
      else actions.openPalette();
      return;
    }

    // 2. Global Cmd/Ctrl+S -> Save in Editor
    if (mod && !ev.altKey && !ev.shiftKey && keyLower === 's') {
      if (state.route === 'editor') {
        ev.preventDefault();
        if (state.editor.tab === 'template') {
          actions.saveEditorTemplate(getEditorTemplateDraft());
        } else {
          actions.saveEditorNote();
        }
      }
      return;
    }

    // 3. Global Esc -> Layered priority dismissal
    if (ev.key === 'Escape') {
      clearGChord();
      if (isModalOpen()) {
        ev.preventDefault();
        closeModal();
        return;
      }
      if (state.paletteOpen) {
        ev.preventDefault();
        actions.closePalette();
        return;
      }
      if (state.mobileDrawerOpen) {
        ev.preventDefault();
        store.set({ mobileDrawerOpen: false });
        return;
      }
      if (isDeckPopoverOpen()) {
        ev.preventDefault();
        closeDeckPopover();
        return;
      }
      if (isDeckInlineFormOpen()) {
        ev.preventDefault();
        closeDeckInlineForm();
        return;
      }
      if (state.focusMode) {
        ev.preventDefault();
        store.set({ focusMode: false });
        return;
      }
      if (typing && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      return;
    }

    if (isModalOpen() || state.paletteOpen) return;

    // 4. Cmd/Ctrl+Z -> Undo last review
    if (mod && !ev.altKey && !ev.shiftKey && keyLower === 'z') {
      const inReview = state.route === 'review';
      const activeEl = document.activeElement;
      const editingText = typing && !(inReview && (!(activeEl instanceof HTMLInputElement) || !activeEl.value));
      if (!editingText && state.vault?.can_undo) {
        ev.preventDefault();
        if (!ev.repeat) actions.undoReview();
      }
      return;
    }

    // 5. Cmd/Ctrl+, -> Settings
    if (mod && !ev.altKey && ev.key === ',') {
      ev.preventDefault();
      clearGChord();
      actions.navigate('settings');
      return;
    }

    if (typing) return;

    // 6. Alt+1..6 or Cmd/Ctrl+1..6 -> Switch routes
    if ((ev.altKey || mod) && !ev.shiftKey && /^[1-6]$/.test(ev.key)) {
      const routeMap = {
        '1': 'decks',
        '2': 'review',
        '3': 'browser',
        '4': 'editor',
        '5': 'settings',
        '6': 'statistics',
      };
      const targetRoute = routeMap[ev.key];
      if (targetRoute) {
        ev.preventDefault();
        clearGChord();
        actions.navigate(targetRoute);
      }
      return;
    }

    if (mod || ev.altKey) return;

    // 7. `?` -> Keyboard Shortcuts Cheat Sheet Modal
    if (ev.key === '?') {
      ev.preventDefault();
      clearGChord();
      openShortcutsModal(state.lang);
      return;
    }

    // 8. Vim-style `G` then `D`/`R`/`B`/`E`/`S`/`P` chord
    if (gChordPending) {
      clearGChord();
      const chordRoutes = {
        d: 'decks',
        r: 'review',
        b: 'browser',
        e: 'editor',
        s: 'statistics',
        p: 'settings',
      };
      const dest = chordRoutes[keyLower];
      if (dest) {
        ev.preventDefault();
        actions.navigate(dest);
        return;
      }
    }

    if (keyLower === 'g' && !ev.shiftKey) {
      gChordPending = true;
      gChordTimer = setTimeout(clearGChord, 900);
      return;
    }

    // 9. Global `N` outside inputs -> New Note
    if (keyLower === 'n' && !ev.shiftKey) {
      ev.preventDefault();
      actions.startNewNote();
      return;
    }

    // 10. Active Review Studio shortcuts
    if (state.route === 'review') {
      const card = state.vault?.active_card;
      if (keyLower === 'f' && !ev.shiftKey) {
        ev.preventDefault();
        actions.toggleFocusMode();
        return;
      }
      if (!card) return;

      if (!state.review.revealed) {
        if (ev.code === 'Space' || ev.key === ' ' || ev.key === 'Enter') {
          // Let the focused hint disclosure or its media controls handle activation.
          if (ev.target instanceof Element && ev.target.closest('details.recolo-hint')) return;
          ev.preventDefault();
          actions.revealAnswer();
          return;
        }
      } else {
        if (ev.key >= '1' && ev.key <= '4') {
          ev.preventDefault();
          actions.commitRating(Number(ev.key));
          return;
        }
      }

      if (ev.key === '-' && !ev.shiftKey) {
        ev.preventDefault();
        actions.buryCurrentCard();
        return;
      }
      if (ev.key === '@' || (ev.shiftKey && ev.code === 'Digit2')) {
        ev.preventDefault();
        actions.suspendCurrentCard();
        return;
      }
      if (keyLower === 'e' && !ev.shiftKey) {
        ev.preventDefault();
        actions.openCardEditor(card.note_uid, card.card_uid);
        return;
      }
      if (keyLower === 'r' && !ev.shiftKey) {
        ev.preventDefault();
        replayActiveReviewAudio();
        return;
      }
    }

    // 11. Card Browser live Inspector stepping (`↑`/`↓` or `J`/`K`)
    if (state.route === 'browser') {
      if (ev.key === 'ArrowDown' || keyLower === 'j') {
        ev.preventDefault();
        stepBrowserSelection(1, state, actions);
      } else if (ev.key === 'ArrowUp' || keyLower === 'k') {
        ev.preventDefault();
        stepBrowserSelection(-1, state, actions);
      }
    }
  });
}

/* --------------------------------------------------------------------------
   Global Drag-and-Drop `.apkg` Overlay
   -------------------------------------------------------------------------- */
function wireGlobalDropOverlay() {
  const overlay = document.getElementById('drop-overlay');
  if (!overlay) return;

  let dragDepth = 0;

  const hasFiles = (ev) => {
    const types = ev.dataTransfer?.types;
    return types ? [...types].includes('Files') : false;
  };

  const isLocalDropTarget = (ev) =>
    ev.target instanceof Element &&
    Boolean(ev.target.closest('#gguf-dropzone') || ev.target.closest('textarea[data-field-idx]'));

  const hide = () => {
    dragDepth = 0;
    overlay.hidden = true;
    overlay.setAttribute('aria-hidden', 'true');
  };

  window.addEventListener('dragenter', (ev) => {
    if (!hasFiles(ev) || isLocalDropTarget(ev)) return;
    ev.preventDefault();
    dragDepth++;
    overlay.hidden = false;
    overlay.setAttribute('aria-hidden', 'false');
  });

  window.addEventListener('dragover', (ev) => {
    if (!hasFiles(ev) || isLocalDropTarget(ev)) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('dragleave', (ev) => {
    if (!hasFiles(ev)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) hide();
  });

  window.addEventListener('drop', (ev) => {
    if (isLocalDropTarget(ev)) {
      hide();
      return;
    }
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    hide();

    const files = [...(ev.dataTransfer?.files || [])];
    const apkg = files.find((f) => /\.(apkg|colpkg)$/i.test(f.name));
    if (apkg) {
      actions.importApkgFile(apkg);
      return;
    }
    const gguf = files.find((f) => /\.gguf$/i.test(f.name));
    if (gguf && !isCloud) {
      actions.uploadGgufFile(gguf);
      return;
    }
    const lang = store.get().lang;
    if (isCloud) {
      toast(pick(lang, '请拖入 Anki 卡包。GGUF 模型仅支持本地版。', 'Drop an Anki package. GGUF models require the local app.'), { tone: 'warn' });
      return;
    }
    toast(pick(lang, '请拖入 .apkg 卡包文件（或在设置页拖入 .gguf 模型）', 'Drop an Anki .apkg deck file (or drop .gguf in Settings)'), { tone: 'warn' });
  });
}

/* --------------------------------------------------------------------------
   Boot Sequence
   -------------------------------------------------------------------------- */
function boot() {
  try {
    hadStoredPrefsOnBoot = Boolean(localStorage.getItem('recolo.web.prefs.v1'));
  } catch (_err) {
    hadStoredPrefsOnBoot = false;
  }

  loadPersistedPrefs();
  hydrateUrlFiltersIntoStore();
  const initialRoute = getRouteFromLocation();
  if (initialRoute !== 'decks') {
    store.set({ route: initialRoute });
  }

  const appEl = document.getElementById('app');
  if (!appEl) return;

  const shell = mountShell(appEl, actions);

  let rafId = 0;
  const scheduleRender = () => {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      shell.update(store.get());
    });
  };

  store.subscribe(scheduleRender);
  shell.update(store.get());

  window.addEventListener('popstate', () => {
    hydrateUrlFiltersIntoStore();
    const route = getRouteFromLocation();
    if (route !== store.get().route) {
      actions.navigate(route, { pushUrl: false });
    }
  });

  // Unsaved editor guard against accidental browser tab closure
  window.addEventListener('beforeunload', (ev) => {
    if (store.get().route === 'editor' && hasUnsavedEditorChanges(store.get())) {
      ev.preventDefault();
      ev.returnValue = '';
    }
  });

  wireGlobalKeyboard();
  wireGlobalDropOverlay();

  window.addEventListener('beforeunload', (ev) => {
    if (!hasDraft()) return;
    ev.preventDefault();
    ev.returnValue = true;
  });

  // Coalesce changes from other tabs. A reconnect can miss notifications,
  // so always re-read the vault once the event stream returns.
  subscribeEvents((ev) => {
    if (ev.type !== 'vault-changed' && ev.type !== 'reconnected') return;
    if (ev.data?.source === clientId) return;
    if (ev.data?.method === 'backup.restore') resetVaultViews();
    clearTimeout(sseRefreshTimer);
    sseRefreshTimer = setTimeout(async () => {
      await actions.refreshState({ silent: true });
      const current = store.get();
      if (current.route === 'browser') {
        await actions.queryBrowser();
        actions.loadBrowserTags();
        if (current.inspectorOpen && current.browser.activeCardUid === store.get().browser.activeCardUid &&
            current.browser.activeCardUid) actions.inspectBrowserCard(current.browser.activeCardUid);
      } else if (current.route === 'statistics') {
        actions.loadStats();
      } else if (current.route === 'editor') {
        actions.requestEditorPreview();
      }
    }, 120);
  });

  actions.refreshState({ includeReview: true, syncMeta: true }).then(() => {
    const r = store.get().route;
    if (r === 'browser') {
      actions.queryBrowser();
      actions.loadBrowserTags();
    } else if (r === 'statistics') {
      actions.loadStats();
    } else if (r === 'editor') {
      actions.requestEditorPreview();
    }
  });

  if (typeof window !== 'undefined') {
    window.__RECOLO__ = { store, actions };
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
