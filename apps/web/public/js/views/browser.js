/**
 * Recolo Card Browser View
 * Anki-compatible Search DSL quick filters, tag autocomplete (`tag.list`),
 * clickable sortable column headers (`sort_by` / `sort_dir`), status chips,
 * Shift+Click selectable data table, floating bulk-action dock (including Reset & Set Due),
 * pagination, and live Inspector keyboard stepping (↑/↓, J/K).
 */

import { store } from '../store.js';
import { t, pick, formatDeckPath, localizeCardState, localizeNoteType } from '../i18n.js';
import { icon } from '../icons.js';
import {
  escapeHtml,
  escapeAttr,
  deckColorVar,
  openConfirmModal,
  openPromptModal,
  openMoveDeckModal,
  openSetDueModal,
} from './shell.js';

let wiredContainer = null;
let currentActions = null;
let searchTimer = null;
let tagTimer = null;
let lastCheckedIndex = -1;
let lastChipsSig = '';
let lastDeckOptsSig = '';
let lastTagDatalistSig = '';
let lastHeadersSig = '';
let lastTableSig = '';
let lastRows = null;
let lastBulkSig = '';
let lastPaginationSig = '';

const DSL_PRESETS = [
  { token: 'is:leech', zh: '顽固卡', en: 'Leech' },
  { token: 'is:young', zh: '近期', en: 'Young' },
  { token: 'is:mature', zh: '熟记', en: 'Mature' },
  { token: 'prop:lapses>=2', zh: '遗忘 2 次以上', en: '2+ lapses' },
  { token: 'tag:none', zh: '无标签', en: 'Untagged' },
];

function stateBadgeClass(row) {
  if (row.suspended) return 'pill-danger';
  if (row.buried) return 'pill-warn';
  const s = String(row.state || '').toLowerCase();
  if (s === 'new') return 'pill-new';
  if (s === 'learning' || s === 'relearning') return 'pill-warn';
  if (s === 'review') return 'pill-ok';
  return 'pill-neutral';
}

function effectiveStateLabel(row, lang) {
  if (row.suspended) return localizeCardState(lang, 'suspended');
  if (row.buried) return localizeCardState(lang, 'buried');
  return localizeCardState(lang, row.state || 'new');
}

/**
 * Step active Browser row up/down (`↑`/`↓` or `J`/`K`), scrolling into view and updating Inspector live.
 */
export function stepBrowserSelection(delta, state, actions) {
  const rows = state.browser?.rows || [];
  if (rows.length === 0) return;

  const curUid = state.browser.activeCardUid;
  const curIdx = rows.findIndex((r) => r.card_uid === curUid);
  let nextIdx;
  if (curIdx === -1) {
    nextIdx = delta > 0 ? 0 : rows.length - 1;
  } else {
    nextIdx = Math.max(0, Math.min(rows.length - 1, curIdx + delta));
  }

  const nextRow = rows[nextIdx];
  if (!nextRow) return;

  actions.inspectBrowserCard(nextRow.card_uid);
  requestAnimationFrame(() => {
    const tr = document.querySelector(`tr[data-card-uid="${CSS.escape(nextRow.card_uid)}"]`);
    if (tr instanceof HTMLElement) {
      tr.scrollIntoView({ block: 'nearest' });
    }
  });
}

function toggleDslToken(curQuery, token) {
  const parts = String(curQuery || '').trim().split(/\s+/).filter(Boolean);
  const idx = parts.findIndex((p) => p.toLowerCase() === token.toLowerCase());
  if (idx >= 0) {
    parts.splice(idx, 1);
  } else {
    parts.push(token);
  }
  return parts.join(' ');
}

function wireBrowserEvents(containerEl) {
  if (wiredContainer === containerEl) return;
  wiredContainer = containerEl;

  containerEl.addEventListener('input', (ev) => {
    const target = ev.target;
    if (!(target instanceof HTMLInputElement) || !currentActions) return;

    if (target.id === 'browser-search') {
      const val = target.value;
      store.set((prev) => ({
        browser: { ...prev.browser, query: val, offset: 0, selectedIds: new Set() },
      }));
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        currentActions?.queryBrowser({ offset: 0 });
      }, 150);
    } else if (target.id === 'browser-tag-filter') {
      const val = target.value;
      store.set((prev) => ({
        browser: { ...prev.browser, tag: val, offset: 0, selectedIds: new Set() },
      }));
      clearTimeout(tagTimer);
      tagTimer = setTimeout(() => {
        currentActions?.queryBrowser({ offset: 0 });
      }, 150);
    }
  });

  containerEl.addEventListener('change', (ev) => {
    const target = ev.target;
    if (!currentActions) return;

    if (target instanceof HTMLSelectElement && target.id === 'browser-deck-filter') {
      const prefix = target.value;
      store.set((prev) => ({
        selectedDeckPath: prefix,
        browser: { ...prev.browser, deckPrefix: prefix, offset: 0, selectedIds: new Set() },
      }));
      currentActions.queryBrowser({ deckPrefix: prefix, offset: 0 });
      currentActions.loadBrowserTags?.(prefix);
      return;
    }

    if (target instanceof HTMLInputElement && target.id === 'browser-select-all') {
      const state = store.get();
      const rows = state.browser.rows || [];
      const nextSet = new Set(state.browser.selectedIds);
      if (target.checked) {
        for (const r of rows) nextSet.add(r.card_uid);
      } else {
        for (const r of rows) nextSet.delete(r.card_uid);
      }
      store.set((prev) => ({
        browser: { ...prev.browser, selectedIds: nextSet },
      }));
    }
  });

  containerEl.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target || !currentActions) return;
    const state = store.get();
    const lang = state.lang;

    // Clear search button
    if (target.closest('[data-action="clear-browser-search"]')) {
      const inp = containerEl.querySelector('#browser-search');
      if (inp instanceof HTMLInputElement) {
        inp.value = '';
        inp.focus();
      }
      store.set((prev) => ({
        browser: { ...prev.browser, query: '', offset: 0, selectedIds: new Set() },
      }));
      currentActions.queryBrowser({ query: '', offset: 0 });
      return;
    }

    // Status filter chips
    const chipBtn = target.closest('[data-browser-state]');
    if (chipBtn) {
      const nextState = chipBtn.getAttribute('data-browser-state') || 'all';
      store.set((prev) => ({
        browser: { ...prev.browser, state: nextState, offset: 0, selectedIds: new Set() },
      }));
      currentActions.queryBrowser({ state: nextState, offset: 0 });
      return;
    }

    // Search DSL quick filter pills
    const dslBtn = target.closest('[data-dsl-token]');
    if (dslBtn) {
      const tok = dslBtn.getAttribute('data-dsl-token') || '';
      if (!tok) return;
      const nextQ = toggleDslToken(state.browser.query, tok);
      const inp = containerEl.querySelector('#browser-search');
      if (inp instanceof HTMLInputElement) inp.value = nextQ;
      store.set((prev) => ({
        browser: { ...prev.browser, query: nextQ, offset: 0, selectedIds: new Set() },
      }));
      currentActions.queryBrowser({ query: nextQ, offset: 0 });
      return;
    }

    // Sortable column header click
    const sortBtn = target.closest('[data-sort-col]');
    if (sortBtn) {
      const col = sortBtn.getAttribute('data-sort-col') || 'due';
      const curBy = state.browser.sortBy || 'due';
      const curDir = state.browser.sortDir || 'asc';
      const nextDir = curBy === col ? (curDir === 'desc' ? 'asc' : 'desc') : 'asc';
      store.set((prev) => ({
        browser: { ...prev.browser, sortBy: col, sortDir: nextDir, offset: 0, selectedIds: new Set() },
      }));
      currentActions.queryBrowser({ sortBy: col, sortDir: nextDir, offset: 0 });
      return;
    }

    // Row checkbox toggle (supports Shift+Click range selection)
    const rowCheck = target.closest('[data-row-check]');
    if (rowCheck instanceof HTMLInputElement) {
      ev.stopPropagation();
      const uid = rowCheck.getAttribute('data-row-check') || '';
      const idx = Number(rowCheck.getAttribute('data-row-idx'));
      const rows = state.browser.rows || [];
      const nextSet = new Set(state.browser.selectedIds);

      if (ev.shiftKey && lastCheckedIndex >= 0 && Number.isInteger(idx)) {
        const start = Math.min(lastCheckedIndex, idx);
        const end = Math.max(lastCheckedIndex, idx);
        for (let i = start; i <= end; i++) {
          if (rows[i]) {
            if (rowCheck.checked) nextSet.add(rows[i].card_uid);
            else nextSet.delete(rows[i].card_uid);
          }
        }
      } else {
        if (rowCheck.checked) nextSet.add(uid);
        else nextSet.delete(uid);
      }
      lastCheckedIndex = idx;
      store.set((prev) => ({
        browser: { ...prev.browser, selectedIds: nextSet },
      }));
      return;
    }

    // Pagination buttons
    if (target.closest('[data-page="prev"]')) {
      const prevOff = Math.max(0, state.browser.offset - state.browser.limit);
      currentActions.queryBrowser({ offset: prevOff });
      return;
    }
    if (target.closest('[data-page="next"]')) {
      const nextOff = state.browser.offset + state.browser.limit;
      if (nextOff < state.browser.total) {
        currentActions.queryBrowser({ offset: nextOff });
      }
      return;
    }

    // Bulk action buttons
    const bulkBtn = target.closest('[data-bulk-action]');
    if (bulkBtn) {
      const act = bulkBtn.getAttribute('data-bulk-action');
      const cardUids = [...state.browser.selectedIds];
      if (act === 'clear') {
        store.set((prev) => ({
          browser: { ...prev.browser, selectedIds: new Set() },
        }));
        return;
      }
      if (cardUids.length === 0) return;

      if (act === 'add_tag') {
        openPromptModal({
          title: t(lang, 'browser.bulkAddTag'),
          label: t(lang, 'editor.tags'),
          placeholder: pick(lang, '例如：exam 或 high-yield', 'e.g. exam or high-yield'),
          confirmLabel: t(lang, 'common.confirm'),
          onConfirm: (tag) => currentActions.runBrowserBulk({ action: 'add_tag', card_uids: cardUids, tag }),
        });
      } else if (act === 'remove_tag') {
        openPromptModal({
          title: t(lang, 'browser.bulkRemoveTag'),
          label: t(lang, 'editor.tags'),
          placeholder: pick(lang, '输入要移除的标签', 'Tag name to remove'),
          confirmLabel: t(lang, 'common.confirm'),
          onConfirm: (tag) => currentActions.runBrowserBulk({ action: 'remove_tag', card_uids: cardUids, tag }),
        });
      } else if (act === 'move_deck') {
        const decks = state.vault?.decks || [];
        if (decks.length > 0) {
          openMoveDeckModal(decks, lang, (targetDeckUid) =>
            currentActions.runBrowserBulk({ action: 'move_deck', card_uids: cardUids, target_deck_uid: targetDeckUid })
          );
        }
      } else if (act === 'set_due') {
        openSetDueModal({
          count: cardUids.length,
          lang,
          onConfirm: (days) => currentActions.runBrowserBulk({ action: 'set_due', card_uids: cardUids, days }),
        });
      } else if (act === 'reset') {
        openConfirmModal({
          title: pick(lang, `重置选中的 ${cardUids.length} 张卡片为新卡？`, `Reset ${cardUids.length} selected cards to New?`),
          description: pick(
            lang,
            '将通过事件溯源撤回这些卡片的历史复习记录，并将其恢复为全新未学状态。',
            'This retracts effective review events for the selected cards and resets their scheduling state to New.'
          ),
          confirmLabel: t(lang, 'browser.bulkReset'),
          danger: true,
          onConfirm: () => currentActions.runBrowserBulk({ action: 'reset', card_uids: cardUids }),
        });
      } else if (act === 'suspend' || act === 'unsuspend' || act === 'bury' || act === 'unbury') {
        currentActions.runBrowserBulk({ action: act, card_uids: cardUids });
      } else if (act === 'delete') {
        openConfirmModal({
          title: pick(lang, `删除选中的 ${cardUids.length} 张卡片？`, `Delete ${cardUids.length} selected cards?`),
          description: pick(
            lang,
            '将移除所选卡片，保留关联笔记及复习记录。此操作无法在页面上撤销。',
            'This removes the selected cards and keeps their notes and review history. You cannot undo it here.'
          ),
          confirmLabel: t(lang, 'common.delete'),
          danger: true,
          onConfirm: () => currentActions.runBrowserBulk({ action: 'delete', card_uids: cardUids }),
        });
      }
      return;
    }

    // Table row click -> open Inspector
    const tr = target.closest('tr[data-card-uid]');
    if (tr) {
      const uid = tr.getAttribute('data-card-uid') || '';
      if (uid) currentActions.inspectBrowserCard(uid);
    }
  });

  containerEl.addEventListener('dblclick', (ev) => {
    const tr = ev.target instanceof Element ? ev.target.closest('tr[data-card-uid]') : null;
    if (!tr || !currentActions) return;
    const uid = tr.getAttribute('data-card-uid') || '';
    const noteUid = tr.getAttribute('data-note-uid') || '';
    if (noteUid) {
      currentActions.openCardEditor(noteUid, uid);
    }
  });
}

function renderSortHeaderBtn(col, label, activeBy, activeDir) {
  const isSorted = activeBy === col;
  const dirArrow = isSorted ? (activeDir === 'desc' ? ' ↓' : ' ↑') : '';
  return `<button type="button" class="th-sort-btn${isSorted ? ' is-sorted' : ''}" data-sort-col="${col}">${escapeHtml(label)}${escapeHtml(dirArrow)}</button>`;
}

/**
 * Render Card Browser into `containerEl`, keeping search/tag inputs focused.
 */
export function renderBrowserView(containerEl, state, actions) {
  currentActions = actions;
  wireBrowserEvents(containerEl);

  const lang = state.lang;
  const b = state.browser;

  let shellEl = containerEl.querySelector('[data-browser-page="1"]');
  if (!shellEl) {
    lastChipsSig = '';
    lastDeckOptsSig = '';
    lastTagDatalistSig = '';
    lastHeadersSig = '';
    lastTableSig = '';
    lastBulkSig = '';
    lastPaginationSig = '';

    containerEl.innerHTML = `
      <div class="page-container page-container-wide page-container-fill" data-browser-page="1">
        <div class="browser-shell">
          <div class="filter-bar">
            <div class="search-capsule search-capsule-sm">
              ${icon('search', 15)}
              <input id="browser-search" type="search" autocomplete="off" spellcheck="false" placeholder="${escapeAttr(t(lang, 'browser.searchPlaceholder'))}" value="${escapeAttr(b.query || '')}">
              <button type="button" class="btn btn-ghost btn-icon btn-sm" data-action="clear-browser-search" aria-label="${escapeAttr(pick(lang, '清空搜索', 'Clear'))}" ${b.query ? '' : 'hidden'}>
                ${icon('x', 13)}
              </button>
            </div>
            <select id="browser-deck-filter" class="select select-sm" aria-label="${escapeAttr(t(lang, 'browser.col.deck'))}"></select>
            <input id="browser-tag-filter" list="browser-tag-datalist" class="input input-sm input-tag" type="text" autocomplete="off" spellcheck="false" placeholder="${escapeAttr(t(lang, 'browser.tagPlaceholder'))}" value="${escapeAttr(b.tag || '')}">
            <datalist id="browser-tag-datalist"></datalist>
            <span class="pill pill-neutral" data-browser-total></span>
          </div>
          <div class="filter-chips" data-browser-chips></div>
          <div class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th class="col-check"><input type="checkbox" id="browser-select-all" class="checkbox" aria-label="Select all"></th>
                  <th class="col-card" data-col-card></th>
                  <th class="col-deck" data-col-deck></th>
                  <th class="col-state" data-col-state></th>
                  <th class="col-due" data-col-due></th>
                  <th class="col-tags" data-col-tags></th>
                </tr>
              </thead>
              <tbody data-browser-tbody></tbody>
            </table>
          </div>
          <div data-browser-bulk-slot style="display:flex;justify-content:center;"></div>
          <div class="pagination-bar" data-browser-pagination></div>
        </div>
      </div>
    `;
    shellEl = containerEl.querySelector('[data-browser-page="1"]');
  }

  const searchInp = shellEl.querySelector('#browser-search');
  if (searchInp instanceof HTMLInputElement) {
    searchInp.placeholder = t(lang, 'browser.searchPlaceholder');
    if (document.activeElement !== searchInp && searchInp.value !== (b.query || '')) {
      searchInp.value = b.query || '';
    }
  }
  const clearSearchBtn = shellEl.querySelector('[data-action="clear-browser-search"]');
  if (clearSearchBtn instanceof HTMLElement) {
    clearSearchBtn.hidden = !(b.query || '').length;
  }

  const tagInp = shellEl.querySelector('#browser-tag-filter');
  if (tagInp instanceof HTMLInputElement) {
    tagInp.placeholder = t(lang, 'browser.tagPlaceholder');
    if (document.activeElement !== tagInp && tagInp.value !== (b.tag || '')) {
      tagInp.value = b.tag || '';
    }
  }

  // Sync tag autocomplete datalist
  const availTags = Array.isArray(b.availableTags) ? b.availableTags : [];
  const tagListSig = availTags.map((x) => `${x.tag}:${x.count}`).join(',');
  if (tagListSig !== lastTagDatalistSig) {
    lastTagDatalistSig = tagListSig;
    const dl = shellEl.querySelector('#browser-tag-datalist');
    if (dl) {
      dl.innerHTML = availTags
        .map((x) => `<option value="${escapeAttr(x.tag)}">${escapeHtml(`${x.tag} (${x.count})`)}</option>`)
        .join('');
    }
  }

  // Sync total count & sortable column headers
  const totalEl = shellEl.querySelector('[data-browser-total]');
  if (totalEl) totalEl.textContent = t(lang, 'browser.totalCount', { count: b.total || 0 });

  const activeBy = b.sortBy || 'due';
  const activeDir = b.sortDir || 'asc';
  const headersSig = `${lang}|${activeBy}|${activeDir}`;
  if (headersSig !== lastHeadersSig) {
    lastHeadersSig = headersSig;
    const setHtml = (sel, val) => { const el = shellEl.querySelector(sel); if (el) el.innerHTML = val; };
    setHtml('[data-col-card]', renderSortHeaderBtn('title', t(lang, 'browser.col.card'), activeBy, activeDir));
    setHtml('[data-col-deck]', renderSortHeaderBtn('deck', t(lang, 'browser.col.deck'), activeBy, activeDir));
    setHtml('[data-col-state]', renderSortHeaderBtn('state', t(lang, 'browser.col.state'), activeBy, activeDir));
    setHtml('[data-col-due]', renderSortHeaderBtn('due', t(lang, 'browser.col.due'), activeBy, activeDir));
    const tagsTh = shellEl.querySelector('[data-col-tags]');
    if (tagsTh) tagsTh.textContent = t(lang, 'browser.col.tags');
  }

  // Sync deck dropdown options
  const decks = state.vault?.decks || [];
  const deckOptsSig = `${lang}|${b.deckPrefix}|${decks.map((d) => d.full_path).join(',')}`;
  if (deckOptsSig !== lastDeckOptsSig) {
    lastDeckOptsSig = deckOptsSig;
    const deckSel = shellEl.querySelector('#browser-deck-filter');
    if (deckSel instanceof HTMLSelectElement) {
      deckSel.innerHTML = `
        <option value="">${escapeHtml(t(lang, 'nav.allDecks'))}</option>
        ${decks.map((d) => `<option value="${escapeAttr(d.full_path)}"${d.full_path === b.deckPrefix ? ' selected' : ''}>${escapeHtml(formatDeckPath(d.full_path))}</option>`).join('')}
      `;
      deckSel.value = b.deckPrefix || '';
    }
  }

  // Sync status chips + DSL quick filter pills
  const qLowerTokens = new Set(String(b.query || '').trim().toLowerCase().split(/\s+/).filter(Boolean));
  const chipsSig = `${lang}|${b.state}|${[...qLowerTokens].sort().join(',')}`;
  if (chipsSig !== lastChipsSig) {
    lastChipsSig = chipsSig;
    const chipsEl = shellEl.querySelector('[data-browser-chips]');
    const chipStates = ['all', 'due', 'new', 'learning', 'review', 'suspended', 'buried'];
    if (chipsEl) {
      const stateBtns = chipStates
        .map((st) => `<button type="button" class="chip${b.state === st ? ' is-active' : ''}" data-browser-state="${st}">${escapeHtml(t(lang, `browser.state.${st}`))}</button>`)
        .join('');
      const dslBtns = DSL_PRESETS
        .map((p) => {
          const active = qLowerTokens.has(p.token.toLowerCase());
          return `<button type="button" class="dsl-chip${active ? ' is-active' : ''}" data-dsl-token="${escapeAttr(p.token)}" title="${escapeAttr(p.token)}">${escapeHtml(lang === 'en' ? p.en : p.zh)}</button>`;
        })
        .join('');
      chipsEl.innerHTML = `${stateBtns}<span class="chip-sep" aria-hidden="true"></span>${dslBtns}`;
    }
  }

  // Sync select-all checkbox
  const rows = Array.isArray(b.rows) ? b.rows : [];
  const selectedIds = b.selectedIds instanceof Set ? b.selectedIds : new Set();
  const visibleSelectedCount = rows.filter((r) => selectedIds.has(r.card_uid)).length;
  const selectAllEl = shellEl.querySelector('#browser-select-all');
  if (selectAllEl instanceof HTMLInputElement) {
    selectAllEl.checked = rows.length > 0 && visibleSelectedCount === rows.length;
    selectAllEl.indeterminate = visibleSelectedCount > 0 && visibleSelectedCount < rows.length;
  }

  // Sync table rows
  const selKey = [...selectedIds].sort().join(',');
  const rowsKey = rows.map((r) => `${r.card_uid}:${r.title || ''}:${r.deck_path || ''}:${r.state}:${r.suspended}:${r.buried}:${r.due_label_en}:${r.lapses}:${r.fsrs_s ?? ''}:${(r.tags || []).join('|')}`).join(';');
  const tableSig = `${lang}|${b.loading}|${b.activeCardUid}|${selKey}|${rowsKey}`;
  if (rows !== lastRows || tableSig !== lastTableSig) {
    if (rows !== lastRows) lastCheckedIndex = -1;
    lastRows = rows;
    lastTableSig = tableSig;
    const tbody = shellEl.querySelector('[data-browser-tbody]');
    if (tbody) {
      if (b.loading && rows.length === 0) {
        tbody.innerHTML = Array.from({ length: 8 }, () => `
          <tr>
            <td class="col-check"></td>
            <td colspan="5"><div class="skeleton" style="height:22px;width:85%;"></div></td>
          </tr>
        `).join('');
      } else if (rows.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="6" style="padding:48px 16px;text-align:center;color:var(--ink-subtle);">
              ${escapeHtml(t(lang, 'browser.empty'))}
            </td>
          </tr>
        `;
      } else {
        tbody.innerHTML = rows.map((row, idx) => {
          const isChecked = selectedIds.has(row.card_uid);
          const isActive = b.activeCardUid === row.card_uid;
          const dueLabel = lang === 'en' ? (row.due_label_en || row.due_label_zh || '—') : (row.due_label_zh || row.due_label_en || '—');
          const tags = Array.isArray(row.tags) ? row.tags : [];
          const tagsHtml = tags.slice(0, 1).map((tg) => `<span class="tag-chip">#${escapeHtml(tg)}</span>`).join(' ')
            + (tags.length > 1 ? ` <span class="tag-more" title="${escapeAttr(tags.slice(1).map((tg) => `#${tg}`).join(' '))}">+${tags.length - 1}</span>` : '');
          const metaSuffix = typeof row.fsrs_s === 'number' && row.fsrs_s > 0
            ? ` · S ${row.fsrs_s >= 10 ? Math.round(row.fsrs_s) : row.fsrs_s.toFixed(1)}d`
            : '';
          const subLine = (row.preview || `${localizeNoteType(lang, row.note_type_name)} · ${row.template_name || ''}`) + metaSuffix;
          const leechHtml = row.is_leech
            ? ` <span class="pill pill-sm pill-warn" style="height:18px;padding:0 5px;font-size:10px;">${escapeHtml(t(lang, 'review.leech'))}</span>`
            : '';

          return `
            <tr class="${isChecked ? 'is-selected' : ''} ${isActive ? 'is-active' : ''}" data-card-uid="${escapeAttr(row.card_uid)}" data-note-uid="${escapeAttr(row.note_uid)}">
              <td class="col-check">
                <input type="checkbox" class="checkbox" data-row-check="${escapeAttr(row.card_uid)}" data-row-idx="${idx}" ${isChecked ? 'checked' : ''} aria-label="Select card">
              </td>
              <td class="col-card">
                <div class="row-card-title">${escapeHtml(row.title || pick(lang, '(无标题)', '(Untitled)'))}${leechHtml}</div>
                <div class="row-card-sub">${escapeHtml(subLine)}</div>
              </td>
              <td class="col-deck" title="${escapeAttr(formatDeckPath(row.deck_path))}">
                <span style="display:inline-flex;align-items:center;gap:6px;max-width:100%;">
                  <span class="deck-tree-dot" style="--deck-color:${deckColorVar(row.deck_path)}"></span>
                  <span class="truncate">${escapeHtml(formatDeckPath(row.deck_path))}</span>
                </span>
              </td>
              <td class="col-state">
                <span class="pill pill-sm ${stateBadgeClass(row)}">${escapeHtml(effectiveStateLabel(row, lang))}</span>
              </td>
              <td class="col-due">${escapeHtml(dueLabel)}</td>
              <td class="col-tags">${tagsHtml}</td>
            </tr>
          `;
        }).join('');
      }
    }
  }

  // Sync floating bulk-action bar
  const bulkSig = `${lang}|${selectedIds.size}`;
  if (bulkSig !== lastBulkSig) {
    lastBulkSig = bulkSig;
    const bulkSlot = shellEl.querySelector('[data-browser-bulk-slot]');
    if (bulkSlot) {
      if (selectedIds.size === 0) {
        bulkSlot.innerHTML = '';
      } else {
        bulkSlot.innerHTML = `
          <div class="bulk-bar" role="toolbar" aria-label="Bulk actions">
            <span class="bulk-count">${escapeHtml(t(lang, 'browser.selectedCount', { count: selectedIds.size }))}</span>
            <button type="button" class="btn btn-ghost btn-sm" data-bulk-action="add_tag">${icon('tag', 13)} ${escapeHtml(t(lang, 'browser.bulkAddTag'))}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-bulk-action="remove_tag">${escapeHtml(t(lang, 'browser.bulkRemoveTag'))}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-bulk-action="move_deck">${icon('folder', 13)} ${escapeHtml(t(lang, 'browser.bulkMove'))}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-bulk-action="set_due">${icon('calendar', 13)} ${escapeHtml(t(lang, 'browser.bulkSetDue'))}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-bulk-action="reset">${icon('rotateCcw', 13)} ${escapeHtml(t(lang, 'browser.bulkReset'))}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-bulk-action="suspend">${icon('suspend', 13)} ${escapeHtml(t(lang, 'browser.bulkSuspend'))}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-bulk-action="unsuspend">${escapeHtml(t(lang, 'browser.bulkUnsuspend'))}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-bulk-action="bury">${icon('bury', 13)} ${escapeHtml(t(lang, 'browser.bulkBury'))}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-bulk-action="unbury">${escapeHtml(t(lang, 'browser.bulkUnbury'))}</button>
            <button type="button" class="btn btn-danger btn-sm" data-bulk-action="delete">${icon('trash', 13)} ${escapeHtml(t(lang, 'browser.bulkDelete'))}</button>
            <button type="button" class="btn btn-ghost btn-icon btn-sm" data-bulk-action="clear" aria-label="Clear selection">${icon('x', 13)}</button>
          </div>
        `;
      }
    }
  }

  // Sync pagination bar
  const total = Number(b.total || 0);
  const from = total === 0 ? 0 : b.offset + 1;
  const to = Math.min(total, b.offset + rows.length);
  const hasPrev = b.offset > 0;
  const hasNext = b.offset + b.limit < total;
  const pageSig = `${lang}|${from}|${to}|${total}|${hasPrev}|${hasNext}`;
  if (pageSig !== lastPaginationSig) {
    lastPaginationSig = pageSig;
    const pagEl = shellEl.querySelector('[data-browser-pagination]');
    if (pagEl) {
      pagEl.innerHTML = `
        <span class="tabular">${escapeHtml(t(lang, 'browser.pageRange', { from, to, total }))}</span>
        <div style="display:flex;align-items:center;gap:6px;">
          <button type="button" class="btn btn-secondary btn-sm" data-page="prev" ${hasPrev ? '' : 'disabled'}>
            ${icon('chevronLeft', 14)}
            <span>${escapeHtml(t(lang, 'browser.prev'))}</span>
          </button>
          <button type="button" class="btn btn-secondary btn-sm" data-page="next" ${hasNext ? '' : 'disabled'}>
            <span>${escapeHtml(t(lang, 'browser.next'))}</span>
            ${icon('chevronRight', 14)}
          </button>
        </div>
      `;
    }
  }
}
