/**
 * Recolo Raycast-Grade Command Palette
 * Frosted glass overlay, fuzzy matching across Navigation / Actions / Decks,
 * PLUS live debounced global card search via `browser.query`, focus restoration,
 * Tab focus trap, hover-safe active tracking, and full keyboard navigation.
 */

import { store } from '../store.js';
import { rpc } from '../rpc.js';
import { t, pick, formatDeckPath, localizeCardState } from '../i18n.js';
import { icon } from '../icons.js';
import { escapeHtml, escapeAttr, deckColorVar, modKeyLabel, openCustomStudyModal, openShortcutsModal } from './shell.js';

let backdropEl = null;
let inputEl = null;
let listEl = null;
let restoreFocusEl = null;
let queryText = '';
let activeIndex = 0;
let flatItems = [];
let remoteCards = [];
let cardSearchTimer = null;
let cardSearchSeq = 0;
let lastPointerX = -1;
let lastPointerY = -1;
let currentActions = null;

export function isPaletteMounted() {
  return backdropEl !== null && backdropEl.isConnected;
}

function fuzzyScore(haystack, needle) {
  const q = needle.trim().toLowerCase();
  if (!q) return 1;
  const text = String(haystack || '').toLowerCase();
  const idx = text.indexOf(q);
  if (idx === 0) return 1000 - text.length * 0.1;
  if (idx > 0) {
    const prev = text[idx - 1];
    const boundary = prev === ' ' || prev === ':' || prev === '/' || prev === '›' || prev === '-';
    return (boundary ? 800 : 600) - idx;
  }

  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let i = 0; i < text.length && qi < q.length; i++) {
    if (text[i] === q[qi]) {
      streak++;
      score += 12 + streak * 8;
      if (i === 0 || text[i - 1] === ' ' || text[i - 1] === ':' || text[i - 1] === '›') {
        score += 18;
      }
      qi++;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? score : -1;
}

function scheduleRemoteCardSearch(q) {
  clearTimeout(cardSearchTimer);
  const trimmed = q.trim();
  if (trimmed.length < 2) {
    if (remoteCards.length > 0) {
      remoteCards = [];
      renderList(store.get(), currentActions);
    }
    return;
  }
  const seq = ++cardSearchSeq;
  cardSearchTimer = setTimeout(async () => {
    try {
      const res = await rpc('browser.query', {
        query: trimmed,
        limit: 8,
        offset: 0,
      });
      if (seq !== cardSearchSeq || !isPaletteMounted()) return;
      remoteCards = Array.isArray(res?.rows) ? res.rows : [];
      renderList(store.get(), currentActions);
    } catch (_err) {
      /* ignore transient search error */
    }
  }, 130);
}

function buildCommands(state, actions) {
  const lang = state.lang;
  const decks = state.vault?.decks || [];
  const canUndo = Boolean(state.vault?.can_undo);

  const navItems = [
    {
      id: 'nav-decks',
      group: 'nav',
      label: t(lang, 'nav.decks'),
      keywords: 'decks home overview 卡组 首页',
      icon: 'decks',
      shortcut: 'Alt+1',
      run: () => actions.navigate('decks'),
    },
    {
      id: 'nav-review',
      group: 'nav',
      label: t(lang, 'nav.review'),
      keywords: 'review study cards 复习 开始学习',
      icon: 'review',
      shortcut: 'Alt+2',
      run: () => actions.startStudy(state.selectedDeckPath || ''),
    },
    {
      id: 'nav-browser',
      group: 'nav',
      label: t(lang, 'nav.browser'),
      keywords: 'browser search table cards 浏览 搜索卡片',
      icon: 'browser',
      shortcut: 'Alt+3',
      run: () => actions.navigate('browser'),
    },
    {
      id: 'nav-editor',
      group: 'nav',
      label: t(lang, 'nav.editor'),
      keywords: 'editor create write template 新建 编辑器 模板',
      icon: 'editor',
      shortcut: 'Alt+4',
      run: () => actions.navigate('editor'),
    },
    {
      id: 'nav-settings',
      group: 'nav',
      label: t(lang, 'nav.settings'),
      keywords: 'settings preferences theme language backup scheduler fsrs 设置 偏好 主题',
      icon: 'settings',
      shortcut: 'Alt+5',
      run: () => actions.navigate('settings'),
    },
    {
      id: 'nav-statistics',
      group: 'nav',
      label: t(lang, 'nav.statistics'),
      keywords: 'statistics stats charts heatmap calendar retention 统计 图表 热力图 日历 保持率',
      icon: 'stats',
      shortcut: 'Alt+6',
      run: () => actions.navigate('statistics'),
    },
  ];

  const actionItems = [
    {
      id: 'act-new-note',
      group: 'actions',
      label: t(lang, 'shell.newNote'),
      keywords: 'new note card add create 新建卡片 添加笔记',
      icon: 'plus',
      shortcut: 'N',
      run: () => actions.startNewNote(),
    },
    {
      id: 'act-custom-study',
      group: 'actions',
      label: t(lang, 'decks.customStudy'),
      keywords: 'custom study ahead cram lapsed limits 自定义学习 提前复习 强化遗忘',
      icon: 'zap',
      shortcut: '',
      run: () => openCustomStudyModal({
        deckPrefix: state.selectedDeckPath || '',
        lang,
        onStart: (params) => actions.runCustomStudy(params),
      }),
    },
    {
      id: 'act-new-deck',
      group: 'actions',
      label: t(lang, 'decks.newDeck'),
      keywords: 'new deck create folder 新建卡组',
      icon: 'folder',
      shortcut: '',
      run: () => actions.openNewDeckForm(),
    },
    {
      id: 'act-focus',
      group: 'actions',
      label: state.focusMode ? t(lang, 'review.exitFocus') : t(lang, 'review.focus'),
      keywords: 'focus mode zen distraction free 专注模式 沉浸',
      icon: state.focusMode ? 'exitFocus' : 'focus',
      shortcut: 'F',
      run: () => actions.toggleFocusMode(),
    },
    {
      id: 'act-shortcuts',
      group: 'actions',
      label: t(lang, 'shell.shortcuts'),
      keywords: 'keyboard shortcuts hotkeys help 快捷键 帮助',
      icon: 'keyboard',
      shortcut: '?',
      run: () => openShortcutsModal(lang),
    },
    {
      id: 'act-theme',
      group: 'actions',
      label: state.theme === 'dark'
        ? pick(lang, '切换到浅色纸张主题', 'Switch to Light Paper theme')
        : pick(lang, '切换到深色黑曜石主题', 'Switch to Dark Obsidian theme'),
      keywords: 'theme dark light appearance 主题 浅色 深色 暗黑',
      icon: state.theme === 'dark' ? 'sun' : 'moon',
      shortcut: '',
      run: () => actions.setTheme(state.theme === 'dark' ? 'light' : 'dark'),
    },
    {
      id: 'act-lang',
      group: 'actions',
      label: lang === 'zh' ? 'Switch Language to English' : '切换界面语言为简体中文',
      keywords: 'language english chinese zh en 语言 中文 英文',
      icon: 'globe',
      shortcut: '',
      run: () => actions.setLanguage(lang === 'zh' ? 'en' : 'zh'),
    },
    {
      id: 'act-sidebar',
      group: 'actions',
      label: t(lang, 'shell.toggleSidebar'),
      keywords: 'sidebar panel hide show 侧边栏',
      icon: 'sidebar',
      shortcut: '',
      run: () => actions.toggleSidebar(),
    },
    {
      id: 'act-inspector',
      group: 'actions',
      label: t(lang, 'shell.toggleInspector'),
      keywords: 'inspector details pane 检查器 详情',
      icon: 'inspector',
      shortcut: '',
      run: () => actions.toggleInspector(),
    },
  ];

  if (canUndo) {
    actionItems.push({
      id: 'act-undo',
      group: 'actions',
      label: pick(lang, '撤销上一次复习', 'Undo last review'),
      keywords: 'undo revert review 撤销',
      icon: 'undo',
      shortcut: modKeyLabel('Z'),
      run: () => actions.undoReview(),
    });
  }

  actionItems.push(
    {
      id: 'act-import-apkg',
      group: 'actions',
      label: t(lang, 'decks.importApkg'),
      keywords: 'import anki apkg package 导入卡包',
      icon: 'upload',
      shortcut: '',
      run: () => actions.triggerApkgPicker(),
    },
    {
      id: 'act-export-apkg',
      group: 'actions',
      label: t(lang, 'decks.exportApkg'),
      keywords: 'export anki apkg download 导出卡包',
      icon: 'download',
      shortcut: '',
      run: () => actions.exportApkg(''),
    },
    {
      id: 'act-seed-demo',
      group: 'actions',
      label: t(lang, 'decks.seedDemo'),
      keywords: 'demo seed sample showcase 示例学习库',
      icon: 'sparkles',
      shortcut: '',
      run: () => actions.seedDemo(),
    }
  );

  const deckItems = decks.map((d) => {
    const ready = Number(d.due_count || 0) + Number(d.new_count || 0);
    return {
      id: `deck-${d.uid}`,
      group: 'decks',
      label: formatDeckPath(d.full_path || d.name),
      sub: ready > 0
        ? pick(lang, `${ready} 张待学`, `${ready} ready`)
        : pick(lang, `${d.total_count || 0} 张卡片`, `${d.total_count || 0} cards`),
      keywords: `${d.full_path} ${d.name}`,
      deckPath: d.full_path,
      shortcut: '',
      run: () => actions.startStudy(d.full_path),
    };
  });

  return [...navItems, ...actionItems, ...deckItems];
}

function renderList(state, actions) {
  if (!listEl) return;
  const lang = state.lang;
  const all = buildCommands(state, actions);
  const q = queryText.trim();

  const matched = [];
  for (const item of all) {
    const s = q ? fuzzyScore(`${item.label} ${item.keywords || ''}`, q) : 1;
    if (s >= 0) matched.push({ item, score: s });
  }

  if (q) {
    matched.sort((a, b) => b.score - a.score);
  }

  const cardItems = q.length >= 2
    ? remoteCards.map((row) => ({
        id: `card-${row.card_uid}`,
        group: 'cards',
        label: row.title || pick(lang, '(无标题)', '(Untitled)'),
        sub: `${formatDeckPath(row.deck_path)} · ${localizeCardState(lang, row.suspended ? 'suspended' : (row.buried ? 'buried' : row.state))}`,
        deckPath: row.deck_path,
        shortcut: '',
        run: () => {
          store.set((prev) => ({
            browser: {
              ...prev.browser,
              query: q,
              deckPrefix: '',
              state: 'all',
              offset: 0,
              selectedIds: new Set(),
            },
          }));
          actions.navigate('browser');
          actions.inspectBrowserCard(row.card_uid);
        },
      }))
    : [];

  const groupOrder = ['nav', 'actions', 'decks', 'cards'];
  const groupLabels = {
    nav: t(lang, 'palette.group.nav'),
    actions: t(lang, 'palette.group.actions'),
    decks: t(lang, 'palette.group.decks'),
    cards: t(lang, 'palette.group.cards'),
  };

  flatItems = [];
  let html = '';

  for (const grp of groupOrder) {
    const groupRows = grp === 'cards'
      ? cardItems
      : matched.filter((m) => m.item.group === grp).map((m) => m.item);
    if (groupRows.length === 0) continue;

    html += `<div class="palette-group-label">${escapeHtml(groupLabels[grp])}</div>`;
    for (const item of groupRows) {
      const idx = flatItems.length;
      flatItems.push(item);
      const isAct = idx === activeIndex;
      const leadHtml = item.deckPath
        ? `<span class="deck-tree-dot" style="--deck-color:${deckColorVar(item.deckPath)};width:8px;height:8px;"></span>`
        : icon(item.icon || 'command', 16);
      const rightHtml = item.shortcut
        ? `<kbd class="kbd">${escapeHtml(item.shortcut)}</kbd>`
        : (item.sub ? `<span class="palette-row-sub tabular">${escapeHtml(item.sub)}</span>` : '');

      html += `
        <button type="button" class="palette-row${isAct ? ' is-active' : ''}" data-palette-idx="${idx}" role="option" aria-selected="${isAct ? 'true' : 'false'}">
          <span class="palette-row-left">
            ${leadHtml}
            <span class="truncate">${escapeHtml(item.label)}</span>
          </span>
          ${rightHtml}
        </button>
      `;
    }
  }

  if (flatItems.length === 0) {
    activeIndex = 0;
    listEl.innerHTML = `<div class="palette-empty">${escapeHtml(t(lang, 'palette.empty'))}</div>`;
    return;
  }

  if (activeIndex >= flatItems.length) activeIndex = 0;
  listEl.innerHTML = html;
  syncActiveRow(false);
}

function syncActiveRow(scroll = true) {
  if (!listEl) return;
  const rows = listEl.querySelectorAll('.palette-row');
  rows.forEach((row) => {
    const idx = Number(row.getAttribute('data-palette-idx'));
    const act = idx === activeIndex;
    row.classList.toggle('is-active', act);
    row.setAttribute('aria-selected', act ? 'true' : 'false');
    if (act && scroll) {
      row.scrollIntoView({ block: 'nearest' });
    }
  });
}

function executeIndex(idx) {
  const item = flatItems[idx];
  if (!item) return;
  closePaletteDom(false);
  store.set({ paletteOpen: false });
  if (typeof item.run === 'function') {
    item.run();
  }
}

function closePaletteDom(restoreFocus = true) {
  clearTimeout(cardSearchTimer);
  cardSearchSeq++;
  if (backdropEl && backdropEl.isConnected) {
    backdropEl.remove();
  }
  const prevFocus = restoreFocusEl;
  backdropEl = null;
  inputEl = null;
  listEl = null;
  restoreFocusEl = null;
  queryText = '';
  remoteCards = [];
  activeIndex = 0;
  flatItems = [];
  if (restoreFocus && prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
    prevFocus.focus();
  }
}

/**
 * Mount or tear down the Command Palette according to `state.paletteOpen`.
 * @param {ReturnType<typeof store.get>} state
 * @param {Record<string, any>} actions
 */
export function renderPaletteOverlay(state, actions) {
  currentActions = actions;
  if (!state.paletteOpen) {
    closePaletteDom(true);
    return;
  }

  const root = document.getElementById('modal-root');
  if (!root) return;

  if (!backdropEl || !backdropEl.isConnected) {
    restoreFocusEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    queryText = '';
    remoteCards = [];
    activeIndex = 0;
    lastPointerX = -1;
    lastPointerY = -1;

    const lang = state.lang;
    backdropEl = document.createElement('div');
    backdropEl.className = 'modal-backdrop is-palette';
    backdropEl.setAttribute('data-palette-overlay', '1');
    backdropEl.innerHTML = `
      <div class="palette-dialog" role="dialog" aria-modal="true" aria-label="${escapeAttr(t(lang, 'shell.searchTrigger'))}">
        <div class="palette-input-wrap">
          ${icon('search', 18)}
          <input id="palette-input" class="palette-input" type="text" autocomplete="off" spellcheck="false" placeholder="${escapeAttr(t(lang, 'palette.placeholder'))}">
          <kbd class="kbd">Esc</kbd>
        </div>
        <div class="palette-list" role="listbox"></div>
        <div class="palette-footer">
          <div class="palette-hints">
            <span class="palette-hint-item"><kbd class="kbd">↑</kbd><kbd class="kbd">↓</kbd> ${escapeHtml(t(lang, 'palette.select'))}</span>
            <span class="palette-hint-item"><kbd class="kbd">${escapeHtml(pick(lang, '回车', 'Enter'))}</kbd> ${escapeHtml(t(lang, 'palette.run'))}</span>
            <span class="palette-hint-item"><kbd class="kbd">Esc</kbd> ${escapeHtml(t(lang, 'palette.close'))}</span>
          </div>
          <span class="mono" style="opacity:0.7;">Recolo</span>
        </div>
      </div>
    `;

    inputEl = backdropEl.querySelector('#palette-input');
    listEl = backdropEl.querySelector('.palette-list');

    backdropEl.addEventListener('click', (ev) => {
      if (ev.target === backdropEl) {
        actions.closePalette();
      }
    });

    inputEl.addEventListener('input', () => {
      queryText = inputEl.value;
      activeIndex = 0;
      renderList(store.get(), currentActions);
      scheduleRemoteCardSearch(queryText);
    });

    backdropEl.addEventListener('keydown', (ev) => {
      if (ev.isComposing) return;
      if (ev.key === 'Tab') {
        ev.preventDefault();
        if (flatItems.length > 0) {
          activeIndex = ev.shiftKey
            ? (activeIndex - 1 + flatItems.length) % flatItems.length
            : (activeIndex + 1) % flatItems.length;
          syncActiveRow(true);
        }
        inputEl?.focus();
        return;
      }
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (flatItems.length > 0) {
          activeIndex = (activeIndex + 1) % flatItems.length;
          syncActiveRow(true);
        }
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (flatItems.length > 0) {
          activeIndex = (activeIndex - 1 + flatItems.length) % flatItems.length;
          syncActiveRow(true);
        }
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        activeIndex = 0;
        syncActiveRow(true);
      } else if (ev.key === 'End') {
        ev.preventDefault();
        activeIndex = Math.max(0, flatItems.length - 1);
        syncActiveRow(true);
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        // Closing the palette changes routes before the window's shortcuts run.
        ev.stopPropagation();
        executeIndex(activeIndex);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        actions.closePalette();
      }
    });

    listEl.addEventListener('pointermove', (ev) => {
      if (Math.abs(ev.clientX - lastPointerX) < 2 && Math.abs(ev.clientY - lastPointerY) < 2) return;
      lastPointerX = ev.clientX;
      lastPointerY = ev.clientY;
      const row = ev.target instanceof Element ? ev.target.closest('.palette-row') : null;
      if (!row) return;
      const idx = Number(row.getAttribute('data-palette-idx'));
      if (Number.isInteger(idx) && idx !== activeIndex) {
        activeIndex = idx;
        syncActiveRow(false);
      }
    });

    listEl.addEventListener('click', (ev) => {
      const row = ev.target instanceof Element ? ev.target.closest('.palette-row') : null;
      if (!row) return;
      const idx = Number(row.getAttribute('data-palette-idx'));
      if (Number.isInteger(idx)) executeIndex(idx);
    });

    root.appendChild(backdropEl);
    renderList(state, actions);
    // Accept the very first keystroke, even if the next frame is delayed.
    inputEl.focus({ preventScroll: true });
    return;
  }

  renderList(state, actions);
}
