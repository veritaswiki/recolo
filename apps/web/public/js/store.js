/**
 * Recolo Reactive State Store, Persisted UI Preferences & Toast Queue
 * Zero external dependencies — lightweight predictable pub/sub store.
 */

const PREFS_KEY = 'recolo.web.prefs.v1';

const now = new Date();

export function createInitialState() {
  return {
    ready: false,
    loading: false,
    error: null,
    route: 'decks', // 'decks' | 'review' | 'browser' | 'editor' | 'statistics' | 'settings'
    focusMode: false,
    sidebarOpen: true,
    sidebarWidth: 248,
    inspectorOpen: false,
    inspectorWidth: 340,
    mobileDrawerOpen: false,
    paletteOpen: false,
    theme: 'light', // 'light' | 'dark'
    lang: 'zh', // 'zh' | 'en'
    reducedMotion: false,
    autoPlayAudio: false,
    selectedDeckPath: '',
    collapsedDecks: new Set(),
    deckViewMode: 'grid', // 'grid' | 'list'
    deckSearch: '',
    vault: null,
    review: {
      revealed: false,
      typedAnswer: '',
      renderedBack: null,
      exactMatch: null,
      cardStartedAt: 0,
      sessionDone: 0,
      sessionAgain: 0,
      sessionGood: 0,
      sessionHistory: [],
      flipping: false,
      animatingOut: false,
    },
    browser: {
      query: '',
      state: 'all',
      tag: '',
      deckPrefix: '',
      sortBy: 'due',
      sortDir: '',
      offset: 0,
      limit: 50,
      total: 0,
      rows: [],
      availableTags: [],
      loading: false,
      selectedIds: new Set(),
      activeCardUid: '',
      cardDetail: null,
      detailLoading: false,
    },
    editor: {
      noteUid: '',
      revision: '',
      deckUid: '',
      noteTypeUid: '',
      fieldValues: [],
      pinnedFields: {},
      mediaRefs: [],
      duplicateInfo: null,
      tags: [],
      pendingTag: '',
      templateOrdinal: 0,
      clozeOrdinal: 1,
      previewSide: 'front', // 'front' | 'back' | 'both'
      preview: null,
      tab: 'fields', // 'fields' | 'template'
      dirty: false,
      saving: false,
    },
    stats: {
      tab: 'overview', // 'overview' | 'calendar' | 'performance' | 'cards'
      deckPrefix: '',
      periodDays: 30,
      metric: 'reviews', // 'reviews' | 'time' | 'new' | 'added'
      forecastDays: 14,
      calYear: now.getFullYear(),
      calMonth: now.getMonth() + 1,
      selectedDayIso: '',
      data: null,
      loading: false,
      error: null,
    },
    settingsUi: {
      fsrsEval: null,
      fsrsBusy: false,
      mediaHealth: null,
      mediaBusy: false,
    },
    toasts: [],
  };
}

/**
 * Create a minimal reactive store.
 * @template T
 * @param {T} initialState
 */
export function createStore(initialState) {
  let state = initialState;
  /** @type {Set<(state: T, prev: T) => void>} */
  const listeners = new Set();

  function get() {
    return state;
  }

  /**
   * Merge a shallow patch object or compute the next state via `(prev) => patchOrState`.
   * @param {Partial<T> | ((prev: T) => Partial<T> | T | void)} patchOrFn
   */
  function set(patchOrFn) {
    const prev = state;
    const raw = typeof patchOrFn === 'function' ? patchOrFn(prev) : patchOrFn;
    if (raw === undefined || raw === null || raw === prev) return state;

    const next = typeof raw === 'object' ? { ...prev, ...raw } : raw;
    if (next === prev) return state;

    state = next;
    for (const fn of listeners) {
      try {
        fn(state, prev);
      } catch (err) {
        // Keep other subscribers healthy if one view throws
        console.error('[recolo-store] subscriber error:', err);
      }
    }
    return state;
  }

  /**
   * Subscribe to state changes.
   * @param {(state: T, prev: T) => void} fn
   * @returns {() => void}
   */
  function subscribe(fn) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }

  return { get, set, subscribe };
}

export const store = createStore(createInitialState());

/* --------------------------------------------------------------------------
   Toasts
   -------------------------------------------------------------------------- */
let toastSeq = 0;
/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const toastTimers = new Map();

/**
 * Push a transient toast notification (with optional action button such as Undo).
 * @param {string} message
 * @param {{ tone?: 'info'|'ok'|'warn'|'error', actionLabel?: string, onAction?: () => void, duration?: number }} [opts]
 * @returns {string} toast id
 */
export function toast(message, opts = {}) {
  const id = `toast-${++toastSeq}`;
  const tone = opts.tone || 'info';
  const duration = typeof opts.duration === 'number' ? opts.duration : (opts.actionLabel ? 6200 : 3800);

  const item = {
    id,
    message: String(message ?? ''),
    tone,
    actionLabel: opts.actionLabel || '',
    onAction: typeof opts.onAction === 'function' ? opts.onAction : null,
  };

  store.set((prev) => ({
    toasts: [...prev.toasts.slice(-3), item],
  }));

  if (duration > 0) {
    const timer = setTimeout(() => {
      dismissToast(id);
    }, duration);
    toastTimers.set(id, timer);
  }

  return id;
}

/**
 * Dismiss a toast by id.
 * @param {string} id
 */
export function dismissToast(id) {
  const timer = toastTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    toastTimers.delete(id);
  }
  store.set((prev) => {
    const next = prev.toasts.filter((t) => t.id !== id);
    if (next.length === prev.toasts.length) return prev;
    return { toasts: next };
  });
}

/* --------------------------------------------------------------------------
   Theme, Language & Layout CSS Variable Sync
   -------------------------------------------------------------------------- */
function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/**
 * Apply theme (`data-theme`), document language (`lang`), reduced motion (`data-motion`),
 * and persisted pane widths (`--sidebar-w`, `--inspector-w`) to `<html>`.
 * @param {ReturnType<typeof store.get>} [state]
 */
export function applyThemeAndLang(state = store.get()) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const theme = state.theme === 'dark' ? 'dark' : 'light';
  const lang = state.lang === 'en' ? 'en' : 'zh';
  const reduced = Boolean(state.reducedMotion);

  root.dataset.theme = theme;
  root.lang = lang === 'en' ? 'en' : 'zh-Hans';
  root.dataset.motion = reduced ? 'reduced' : 'normal';
  root.style.setProperty('--sidebar-w', `${clamp(state.sidebarWidth, 196, 340, 248)}px`);
  root.style.setProperty('--inspector-w', `${clamp(state.inspectorWidth, 280, 480, 340)}px`);
}

/**
 * Load UI preferences from localStorage, hydrate store, and apply theme/layout immediately.
 * @returns {Record<string, any>}
 */
export function loadPersistedPrefs() {
  const patch = {};
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREFS_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (parsed.theme === 'light' || parsed.theme === 'dark') patch.theme = parsed.theme;
        if (parsed.lang === 'zh' || parsed.lang === 'en') patch.lang = parsed.lang;
        if (typeof parsed.reducedMotion === 'boolean') patch.reducedMotion = parsed.reducedMotion;
        if (typeof parsed.autoPlayAudio === 'boolean') patch.autoPlayAudio = parsed.autoPlayAudio;
        if (typeof parsed.sidebarOpen === 'boolean') patch.sidebarOpen = parsed.sidebarOpen;
        if (Number.isFinite(parsed.sidebarWidth)) patch.sidebarWidth = clamp(parsed.sidebarWidth, 196, 340, 248);
        if (Number.isFinite(parsed.inspectorWidth)) patch.inspectorWidth = clamp(parsed.inspectorWidth, 280, 480, 340);
        if (parsed.deckViewMode === 'grid' || parsed.deckViewMode === 'list') patch.deckViewMode = parsed.deckViewMode;
        if (Array.isArray(parsed.collapsedDecks)) {
          patch.collapsedDecks = new Set(parsed.collapsedDecks.filter((x) => typeof x === 'string'));
        }
      }
    } else if (typeof window !== 'undefined' && window.matchMedia) {
      if (window.matchMedia('(prefers-color-scheme: dark)').matches) patch.theme = 'dark';
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) patch.reducedMotion = true;
    }
  } catch (_err) {
    /* ignore storage failures */
  }

  if (Object.keys(patch).length > 0) {
    store.set(patch);
  }
  applyThemeAndLang(store.get());
  return patch;
}

/**
 * Persist UI preferences into localStorage.
 * @param {ReturnType<typeof store.get>} [state]
 */
export function savePersistedPrefs(state = store.get()) {
  try {
    if (typeof localStorage === 'undefined') return;
    const payload = {
      theme: state.theme === 'dark' ? 'dark' : 'light',
      lang: state.lang === 'en' ? 'en' : 'zh',
      reducedMotion: Boolean(state.reducedMotion),
      autoPlayAudio: Boolean(state.autoPlayAudio),
      sidebarOpen: Boolean(state.sidebarOpen),
      sidebarWidth: clamp(state.sidebarWidth, 196, 340, 248),
      inspectorWidth: clamp(state.inspectorWidth, 280, 480, 340),
      deckViewMode: state.deckViewMode === 'list' ? 'list' : 'grid',
      collapsedDecks: state.collapsedDecks instanceof Set ? [...state.collapsedDecks] : [],
    };
    localStorage.setItem(PREFS_KEY, JSON.stringify(payload));
  } catch (_err) {
    /* ignore storage quota / privacy errors */
  }
}
