/**
 * Recolo Decks Home View
 * Warm Editorial Hero, decoupled search capsule + primary Start Review CTA,
 * Grid & Collapsible Tree List views, Inline Deck Creator, Popover Menus & Empty State.
 */

import { store, savePersistedPrefs } from '../store.js';
import { t, pick, formatDeckPath } from '../i18n.js';
import { icon } from '../icons.js';
import {
  escapeHtml,
  escapeAttr,
  deckColorVar,
  computeDeckTreeRows,
  openConfirmModal,
  openPromptModal,
  openLimitsModal,
} from './shell.js';

let creatingDeck = false;
let openPopoverUid = '';
let rootRef = null;
let wiredContainer = null;
let currentActions = null;
let lastRenderedEmpty = null;
let lastHeroSig = '';
let lastToolbarSig = '';
let lastDecksBodySig = '';
let lastInlineSig = '';

export function isDeckInlineFormOpen() {
  return creatingDeck;
}

export function isDeckPopoverOpen() {
  return openPopoverUid !== '';
}

export function openDeckInlineForm() {
  creatingDeck = true;
  openPopoverUid = '';
  if (rootRef && currentActions) {
    renderDecksView(rootRef, store.get(), currentActions);
    requestAnimationFrame(() => {
      const inp = rootRef?.querySelector('#new-deck-name');
      if (inp instanceof HTMLInputElement) inp.focus();
    });
  }
}

export function closeDeckInlineForm() {
  if (!creatingDeck) return;
  creatingDeck = false;
  if (rootRef && currentActions) {
    renderDecksView(rootRef, store.get(), currentActions);
  }
}

export function closeDeckPopover() {
  if (!openPopoverUid) return;
  openPopoverUid = '';
  if (rootRef && currentActions) {
    lastDecksBodySig = '';
    renderDecksView(rootRef, store.get(), currentActions);
  }
}

// Close open deck popover on outside click
if (typeof document !== 'undefined') {
  document.addEventListener('click', (ev) => {
    if (!openPopoverUid) return;
    const target = ev.target instanceof Element ? ev.target : null;
    if (target && target.closest('.popover-wrap')) return;
    closeDeckPopover();
  });
}

function getScopedMetrics(state) {
  const decks = state.vault?.decks || [];
  const totals = state.vault?.totals || { due: 0, new: 0, cards: 0 };
  const studyDay = state.vault?.study_day || { studied_today: 0, daily_goal: 20, reset_label: '04:00' };
  const prefix = state.selectedDeckPath || '';

  if (!prefix) {
    const due = Number(totals.due || 0);
    const nw = Number(totals.new || 0);
    const done = Number(studyDay.studied_today || 0);
    return {
      scopeTitle: t(state.lang, 'nav.allDecks'),
      due,
      newCount: nw,
      ready: due + nw,
      done,
      resetLabel: studyDay.reset_label || '04:00',
    };
  }

  const exact = decks.find((d) => d.full_path === prefix);
  if (exact) {
    const due = Number(exact.due_count || 0);
    const nw = Number(exact.new_count || 0);
    const done = Number(exact.reviewed_today || 0) + Number(exact.new_today || 0);
    return {
      scopeTitle: formatDeckPath(exact.full_path),
      due,
      newCount: nw,
      ready: due + nw,
      done,
      resetLabel: studyDay.reset_label || '04:00',
    };
  }

  // Fallback aggregate for prefix
  let due = 0;
  let nw = 0;
  let done = 0;
  for (const d of decks) {
    if (d.full_path === prefix || String(d.full_path || '').startsWith(`${prefix}::`)) {
      due += Number(d.due_count || 0);
      nw += Number(d.new_count || 0);
      done += Number(d.reviewed_today || 0) + Number(d.new_today || 0);
    }
  }
  return {
    scopeTitle: formatDeckPath(prefix),
    due,
    newCount: nw,
    ready: due + nw,
    done,
    resetLabel: studyDay.reset_label || '04:00',
  };
}

function renderPopoverMenuHtml(deck, lang) {
  return `
    <div class="popover-menu" role="menu" data-deck-menu="${escapeAttr(deck.uid)}">
      <button type="button" class="popover-item" role="menuitem" data-deck-act="rename" data-deck-uid="${escapeAttr(deck.uid)}">
        ${icon('edit', 14)}
        <span>${escapeHtml(t(lang, 'decks.rename'))}</span>
      </button>
      <button type="button" class="popover-item" role="menuitem" data-deck-act="limits" data-deck-uid="${escapeAttr(deck.uid)}">
        ${icon('sliders', 14)}
        <span>${escapeHtml(t(lang, 'decks.limits'))}</span>
      </button>
      <button type="button" class="popover-item" role="menuitem" data-deck-act="export" data-deck-uid="${escapeAttr(deck.uid)}">
        ${icon('download', 14)}
        <span>${escapeHtml(t(lang, 'decks.exportApkg'))}</span>
      </button>
      <div class="popover-sep"></div>
      <button type="button" class="popover-item is-danger" role="menuitem" data-deck-act="delete" data-deck-uid="${escapeAttr(deck.uid)}">
        ${icon('trash', 14)}
        <span>${escapeHtml(t(lang, 'decks.deleteDeck'))}</span>
      </button>
    </div>
  `;
}

function renderInlineCreateHtml(decks, lang) {
  if (!creatingDeck) return '';
  const options = decks
    .map((d) => `<option value="${escapeAttr(d.full_path)}">${escapeHtml(formatDeckPath(d.full_path))}</option>`)
    .join('');
  return `
    <form class="inline-create-card" id="inline-create-deck-form">
      <div class="field-group" style="flex:1.4;">
        <label class="field-label" for="new-deck-name">${escapeHtml(t(lang, 'decks.deckName'))}</label>
        <input id="new-deck-name" class="input" type="text" autocomplete="off" placeholder="${escapeAttr(t(lang, 'decks.deckNamePlaceholder'))}">
      </div>
      <div class="field-group">
        <label class="field-label" for="new-deck-parent">${escapeHtml(t(lang, 'decks.parentDeck'))}</label>
        <select id="new-deck-parent" class="select">
          <option value="">${escapeHtml(t(lang, 'decks.noParent'))}</option>
          ${options}
        </select>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        <button type="submit" class="btn btn-accent">${escapeHtml(t(lang, 'common.create'))}</button>
        <button type="button" class="btn btn-ghost" data-action="cancel-create-deck">${escapeHtml(t(lang, 'common.cancel'))}</button>
      </div>
    </form>
  `;
}

function renderDeckGridHtml(decks, state) {
  const lang = state.lang;
  return `
    <div class="deck-grid">
      ${decks.map((d) => {
        const parts = String(d.full_path || d.name || '').split('::');
        const leaf = d.name || parts[parts.length - 1] || '';
        const parentPath = parts.length > 1 ? formatDeckPath(parts.slice(0, -1).join('::')) : '';
        const due = Number(d.due_count || 0);
        const nw = Number(d.new_count || 0);
        const done = Number(d.reviewed_today || 0) + Number(d.new_today || 0);
        const total = Number(d.total_count || 0);
        const denom = Math.max(1, done + due + nw);
        const pct = due + nw === 0 && done > 0 ? 100 : Math.min(100, Math.round((done / denom) * 100));
        const selected = state.selectedDeckPath === d.full_path;
        const menuOpen = openPopoverUid === d.uid;
        const color = deckColorVar(d.full_path);

        return `
          <article class="deck-card${selected ? ' is-selected' : ''}" data-deck-card="${escapeAttr(d.full_path)}" data-deck-uid="${escapeAttr(d.uid)}">
            <div class="deck-card-head">
              <div class="deck-card-ident" data-inspect-deck="${escapeAttr(d.full_path)}">
                <span class="deck-dot" style="--deck-color:${color}"></span>
                <div class="deck-card-titles">
                  ${parentPath ? `<span class="deck-path">${escapeHtml(parentPath)}</span>` : ''}
                  <span class="deck-title">${escapeHtml(leaf)}</span>
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:2px;flex-shrink:0;">
                <button type="button" class="btn btn-ghost btn-icon btn-sm" data-inspect-deck="${escapeAttr(d.full_path)}" title="${escapeAttr(t(lang, 'inspector.deckSummary'))}" aria-label="${escapeAttr(t(lang, 'inspector.deckSummary'))}">
                  ${icon('inspector', 14)}
                </button>
                <div class="popover-wrap">
                  <button type="button" class="btn btn-ghost btn-icon btn-sm" data-popover-toggle="${escapeAttr(d.uid)}" aria-haspopup="menu" aria-expanded="${menuOpen ? 'true' : 'false'}" aria-label="Deck actions">
                    ${icon('moreHorizontal', 15)}
                  </button>
                  ${menuOpen ? renderPopoverMenuHtml(d, lang) : ''}
                </div>
              </div>
            </div>
            <div class="deck-stats">
              <span class="pill pill-sm ${due > 0 ? 'pill-due' : 'pill-neutral'}">${escapeHtml(t(lang, 'decks.due'))} ${due}</span>
              <span class="pill pill-sm ${nw > 0 ? 'pill-new' : 'pill-neutral'}">${escapeHtml(t(lang, 'decks.new'))} ${nw}</span>
              ${done > 0 ? `<span class="pill pill-sm pill-done">${escapeHtml(t(lang, 'decks.done'))} ${done}</span>` : ''}
            </div>
            <div class="deck-progress-track">
              <div class="deck-progress-fill" style="width:${pct}%;--deck-color:${color}"></div>
            </div>
            <div class="deck-card-foot">
              <span class="deck-total-label">${escapeHtml(t(lang, 'decks.totalCards', { count: total }))}</span>
              <button type="button" class="btn btn-soft btn-sm btn-pill deck-quick-study" data-study-deck="${escapeAttr(d.full_path)}">
                <span>${escapeHtml(t(lang, 'decks.studyDeck'))}</span>
                ${icon('arrowRight', 13)}
              </button>
            </div>
          </article>
        `;
      }).join('')}
    </div>
  `;
}

function renderDeckListHtml(decks, state) {
  const lang = state.lang;
  const searchActive = Boolean((state.deckSearch || '').trim());
  const rows = searchActive
    ? decks.map((d) => ({ deck: d, depth: 0, leaf: formatDeckPath(d.full_path), hasChildren: false, collapsed: false }))
    : computeDeckTreeRows(decks, state.collapsedDecks);

  return `
    <div class="deck-list">
      ${rows.map(({ deck: d, depth, leaf, hasChildren, collapsed }) => {
        const due = Number(d.due_count || 0);
        const nw = Number(d.new_count || 0);
        const total = Number(d.total_count || 0);
        const menuOpen = openPopoverUid === d.uid;
        const color = deckColorVar(d.full_path);

        const toggleHtml = hasChildren
          ? `<button type="button" class="deck-tree-toggle" data-list-toggle="${escapeAttr(d.full_path)}" aria-label="Toggle subdecks">${icon(collapsed ? 'chevronRight' : 'chevronDown', 14)}</button>`
          : `<span class="deck-tree-toggle is-spacer"></span>`;

        return `
          <div class="deck-row" style="--depth:${depth}" data-deck-uid="${escapeAttr(d.uid)}">
            ${toggleHtml}
            <span class="deck-dot" style="margin-top:0;--deck-color:${color}"></span>
            <span class="deck-row-name" data-inspect-deck="${escapeAttr(d.full_path)}">${escapeHtml(leaf)}</span>
            <div class="deck-row-counts">
              <span class="pill pill-sm ${due > 0 ? 'pill-due' : 'pill-neutral'}">${escapeHtml(t(lang, 'decks.due'))} ${due}</span>
              <span class="pill pill-sm ${nw > 0 ? 'pill-new' : 'pill-neutral'}">${escapeHtml(t(lang, 'decks.new'))} ${nw}</span>
              <span class="deck-total-label" style="min-width:56px;text-align:right;">${total}</span>
              <button type="button" class="btn btn-soft btn-sm btn-pill" data-study-deck="${escapeAttr(d.full_path)}">
                <span>${escapeHtml(t(lang, 'decks.studyDeck'))}</span>
                ${icon('arrowRight', 13)}
              </button>
              <div class="popover-wrap">
                <button type="button" class="btn btn-ghost btn-icon btn-sm" data-popover-toggle="${escapeAttr(d.uid)}" aria-haspopup="menu" aria-expanded="${menuOpen ? 'true' : 'false'}" aria-label="Deck actions">
                  ${icon('moreHorizontal', 15)}
                </button>
                ${menuOpen ? renderPopoverMenuHtml(d, lang) : ''}
              </div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function wireDecksEvents(containerEl) {
  if (wiredContainer === containerEl) return;
  wiredContainer = containerEl;

  containerEl.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target || !currentActions) return;
    const state = store.get();
    const decks = state.vault?.decks || [];

    if (target.closest('#btn-start-review')) {
      currentActions.startStudy(state.selectedDeckPath || '');
      return;
    }
    if (target.closest('#btn-seed-demo')) {
      currentActions.seedDemo();
      return;
    }
    if (target.closest('#btn-new-deck')) {
      openDeckInlineForm();
      return;
    }
    if (target.closest('#btn-import-apkg')) {
      currentActions.triggerApkgPicker();
      return;
    }
    if (target.closest('[data-action="view-stats"]')) {
      currentActions.navigate('statistics');
      return;
    }
    if (target.closest('[data-action="clear-deck-scope"]')) {
      store.set({ selectedDeckPath: '' });
      return;
    }
    if (target.closest('[data-action="clear-deck-search"]')) {
      store.set({ deckSearch: '' });
      const searchInp = containerEl.querySelector('#deck-search');
      if (searchInp instanceof HTMLInputElement) {
        searchInp.value = '';
        searchInp.focus();
      }
      return;
    }
    if (target.closest('[data-action="cancel-create-deck"]')) {
      closeDeckInlineForm();
      return;
    }

    const viewBtn = target.closest('[data-deck-view]');
    if (viewBtn) {
      const mode = viewBtn.getAttribute('data-deck-view');
      if (mode === 'grid' || mode === 'list') {
        store.set({ deckViewMode: mode });
        savePersistedPrefs(store.get());
      }
      return;
    }

    const toggleCollapse = target.closest('[data-list-toggle]');
    if (toggleCollapse) {
      ev.stopPropagation();
      currentActions.toggleDeckCollapse(toggleCollapse.getAttribute('data-list-toggle') || '');
      return;
    }

    const studyBtn = target.closest('[data-study-deck]');
    if (studyBtn) {
      ev.stopPropagation();
      currentActions.startStudy(studyBtn.getAttribute('data-study-deck') || '');
      return;
    }

    const popToggle = target.closest('[data-popover-toggle]');
    if (popToggle) {
      ev.stopPropagation();
      const uid = popToggle.getAttribute('data-popover-toggle') || '';
      openPopoverUid = openPopoverUid === uid ? '' : uid;
      lastDecksBodySig = '';
      renderDecksView(containerEl, store.get(), currentActions);
      return;
    }

    const menuAct = target.closest('[data-deck-act]');
    if (menuAct) {
      ev.stopPropagation();
      const act = menuAct.getAttribute('data-deck-act');
      const uid = menuAct.getAttribute('data-deck-uid') || '';
      const deck = decks.find((d) => d.uid === uid);
      openPopoverUid = '';
      lastDecksBodySig = '';
      renderDecksView(containerEl, store.get(), currentActions);
      if (!deck) return;

      const lang = state.lang;
      if (act === 'rename') {
        openPromptModal({
          title: t(lang, 'decks.rename'),
          label: t(lang, 'decks.deckName'),
          initialValue: deck.full_path || deck.name,
          confirmLabel: t(lang, 'common.save'),
          onConfirm: (newName) => currentActions.renameDeck(deck.uid, newName),
        });
      } else if (act === 'limits') {
        openLimitsModal(deck, lang, (nl, rl) => currentActions.setDeckLimits(deck.uid, nl, rl));
      } else if (act === 'export') {
        currentActions.exportApkg(deck.full_path);
      } else if (act === 'delete') {
        openConfirmModal({
          title: t(lang, 'decks.confirmDeleteTitle', { name: formatDeckPath(deck.full_path || deck.name) }),
          description: t(lang, 'decks.confirmDeleteDesc'),
          confirmLabel: t(lang, 'common.delete'),
          danger: true,
          onConfirm: () => currentActions.deleteDeck(deck.uid),
        });
      }
      return;
    }

    const inspectBtn = target.closest('[data-inspect-deck]');
    if (inspectBtn) {
      const path = inspectBtn.getAttribute('data-inspect-deck') || '';
      store.set({ selectedDeckPath: path, inspectorOpen: true });
    }
  });

  containerEl.addEventListener('input', (ev) => {
    const target = ev.target;
    if (target instanceof HTMLInputElement && target.id === 'deck-search') {
      store.set({ deckSearch: target.value });
    }
  });

  containerEl.addEventListener('submit', (ev) => {
    const form = ev.target;
    if (!(form instanceof HTMLFormElement) || form.id !== 'inline-create-deck-form') return;
    ev.preventDefault();
    const nameEl = form.querySelector('#new-deck-name');
    const parentEl = form.querySelector('#new-deck-parent');
    const name = nameEl instanceof HTMLInputElement ? nameEl.value.trim() : '';
    const parentPath = parentEl instanceof HTMLSelectElement ? parentEl.value : '';
    if (!name) {
      nameEl?.focus();
      return;
    }
    creatingDeck = false;
    currentActions?.createDeck(name, parentPath);
  });
}

/**
 * Render the Decks Home view into `containerEl`, preserving `#deck-search` focus.
 * @param {HTMLElement} containerEl
 * @param {ReturnType<typeof store.get>} state
 * @param {Record<string, any>} actions
 */
export function renderDecksView(containerEl, state, actions) {
  rootRef = containerEl;
  currentActions = actions;
  wireDecksEvents(containerEl);

  const lang = state.lang;

  // Initial loading state before vault.state arrives
  if (!state.ready && !state.vault) {
    lastRenderedEmpty = null;
    containerEl.innerHTML = `
      <div class="page-container">
        <div class="skeleton" style="height:210px;border-radius:var(--r-xl);margin-bottom:24px;"></div>
        <div class="deck-grid">
          <div class="skeleton" style="height:142px;border-radius:var(--r-lg);"></div>
          <div class="skeleton" style="height:142px;border-radius:var(--r-lg);"></div>
          <div class="skeleton" style="height:142px;border-radius:var(--r-lg);"></div>
        </div>
      </div>
    `;
    return;
  }

  const decks = state.vault?.decks || [];
  const isEmpty = decks.length === 0;

  // Empty Vault welcoming screen
  if (isEmpty) {
    const inlineHtml = renderInlineCreateHtml([], lang);
    const sig = `empty|${lang}|${creatingDeck}`;
    if (lastRenderedEmpty === true && lastDecksBodySig === sig && containerEl.querySelector('[data-decks-empty="1"]')) return;
    lastRenderedEmpty = true;
    lastDecksBodySig = sig;
    lastHeroSig = '';
    lastToolbarSig = '';
    lastInlineSig = '';

    containerEl.innerHTML = `
      <div class="page-container" data-decks-empty="1">
        <div class="empty-state">
          <div class="empty-state-icon">${icon('sparkles', 24)}</div>
          <h1 class="empty-state-title">${escapeHtml(t(lang, 'decks.emptyTitle'))}</h1>
          <p class="empty-state-desc">${escapeHtml(t(lang, 'decks.emptyDesc'))}</p>
          <div class="empty-state-actions">
            <button type="button" id="btn-seed-demo" class="btn btn-accent btn-lg btn-pill">
              ${icon('sparkles', 16)}
              <span>${escapeHtml(t(lang, 'decks.seedDemo'))}</span>
            </button>
            <button type="button" id="btn-new-deck" class="btn btn-primary btn-lg btn-pill">
              ${icon('plus', 16)}
              <span>${escapeHtml(t(lang, 'decks.newDeck'))}</span>
            </button>
            <button type="button" id="btn-import-apkg" class="btn btn-secondary btn-lg btn-pill">
              ${icon('upload', 16)}
              <span>${escapeHtml(t(lang, 'decks.importApkg'))}</span>
            </button>
          </div>
        </div>
        ${inlineHtml ? `<div style="margin-top:20px;">${inlineHtml}</div>` : ''}
      </div>
    `;
    return;
  }

  // Mount persistent non-empty page skeleton once so `#deck-search` never loses focus
  let pageEl = containerEl.querySelector('[data-decks-page="1"]');
  if (!pageEl || lastRenderedEmpty !== false) {
    lastRenderedEmpty = false;
    lastHeroSig = '';
    lastToolbarSig = '';
    lastInlineSig = '';
    lastDecksBodySig = '';

    containerEl.innerHTML = `
      <div class="page-container" data-decks-page="1">
        <section class="hero-card" data-decks-hero>
          <div data-hero-meta></div>
          <div class="hero-actions">
            <div class="search-capsule">
              ${icon('search', 16)}
              <input id="deck-search" type="search" autocomplete="off" spellcheck="false" placeholder="${escapeAttr(t(lang, 'decks.searchPlaceholder'))}" value="${escapeAttr(state.deckSearch || '')}">
              <button type="button" class="btn btn-ghost btn-icon btn-sm" data-action="clear-deck-search" aria-label="Clear" ${state.deckSearch ? '' : 'hidden'}>
                ${icon('x', 13)}
              </button>
            </div>
            <button type="button" id="btn-start-review" class="btn btn-primary btn-hero-cta">
              <span>${escapeHtml(t(lang, 'decks.startReview'))}</span>
              ${icon('arrowRight', 16)}
            </button>
          </div>
        </section>
        <div class="toolbar" data-decks-toolbar></div>
        <div data-decks-inline></div>
        <div data-decks-body></div>
      </div>
    `;
    pageEl = containerEl.querySelector('[data-decks-page="1"]');
  }

  // Keep search input synced cleanly without clobbering active typing
  const searchInp = pageEl.querySelector('#deck-search');
  const clearSearchBtn = pageEl.querySelector('[data-action="clear-deck-search"]');
  if (searchInp instanceof HTMLInputElement) {
    searchInp.placeholder = t(lang, 'decks.searchPlaceholder');
    if (document.activeElement !== searchInp && searchInp.value !== (state.deckSearch || '')) {
      searchInp.value = state.deckSearch || '';
    }
  }
  if (clearSearchBtn instanceof HTMLElement) {
    clearSearchBtn.hidden = !(state.deckSearch || '').length;
  }

  // Sync CTA button text on language switch
  const startBtn = pageEl.querySelector('#btn-start-review');
  if (startBtn) {
    const labelSpan = startBtn.querySelector('span');
    if (labelSpan) labelSpan.textContent = t(lang, 'decks.startReview');
  }

  // 1. Update Hero Top/Headline/Metrics/Progress
  const metrics = getScopedMetrics(state);
  const heroPct = metrics.ready === 0 && metrics.done > 0
    ? 100
    : Math.min(100, Math.round((metrics.done / Math.max(1, metrics.done + metrics.ready)) * 100));
  const heroSig = `${lang}|${state.selectedDeckPath}|${metrics.due}|${metrics.newCount}|${metrics.done}|${metrics.resetLabel}`;
  if (heroSig !== lastHeroSig) {
    lastHeroSig = heroSig;
    const heroMetaEl = pageEl.querySelector('[data-hero-meta]');
    const headline = metrics.ready > 0
      ? t(lang, 'decks.heroReady', { count: metrics.ready })
      : t(lang, 'decks.heroDone');

    if (heroMetaEl) {
      heroMetaEl.innerHTML = `
        <div class="hero-top">
          <div class="hero-scope">
            ${state.selectedDeckPath ? `<span class="deck-tree-dot" style="--deck-color:${deckColorVar(state.selectedDeckPath)}"></span>` : icon('layers', 14)}
            <span>${escapeHtml(metrics.scopeTitle)}</span>
            <span style="opacity:0.45;">·</span>
            <span>${escapeHtml(t(lang, 'decks.resetAt', { time: metrics.resetLabel }))}</span>
            ${state.selectedDeckPath ? `<button type="button" class="btn btn-ghost btn-sm btn-pill" data-action="clear-deck-scope" style="height:22px;padding:0 8px;font-size:11.5px;">${icon('x', 11)} ${escapeHtml(t(lang, 'nav.allDecks'))}</button>` : ''}
          </div>
          <button type="button" class="btn btn-ghost btn-sm btn-pill" data-action="view-stats">
            <span>${escapeHtml(t(lang, 'decks.viewStats'))}</span>
            ${icon('arrowRight', 13)}
          </button>
        </div>
        <h1 class="hero-headline" style="margin-top:12px;">${escapeHtml(headline)}</h1>
        <div class="hero-metrics" style="margin-top:12px;">
          <span class="pill pill-due">${escapeHtml(t(lang, 'decks.due'))} ${metrics.due}</span>
          <span class="pill pill-new">${escapeHtml(t(lang, 'decks.new'))} ${metrics.newCount}</span>
          <span class="pill pill-done">${escapeHtml(t(lang, 'decks.done'))} ${metrics.done}</span>
        </div>
        <div class="hero-progress-wrap" style="margin-top:14px;">
          <div class="hero-progress-track">
            <div class="hero-progress-fill" style="width:${heroPct}%"></div>
          </div>
        </div>
      `;
    }
  }

  // Filter decks by search and/or selected scope
  const q = (state.deckSearch || '').trim().toLowerCase();
  const filteredDecks = decks.filter((d) => {
    if (q) {
      const hay = `${d.full_path || ''} ${d.name || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // 2. Update Toolbar
  const toolbarSig = `${lang}|${filteredDecks.length}|${state.deckViewMode}`;
  if (toolbarSig !== lastToolbarSig) {
    lastToolbarSig = toolbarSig;
    const toolbarEl = pageEl.querySelector('[data-decks-toolbar]');
    if (toolbarEl) {
      toolbarEl.innerHTML = `
        <div class="toolbar-left">
          <span class="pill pill-neutral">${escapeHtml(t(lang, 'decks.deckCount', { count: filteredDecks.length }))}</span>
          <div class="segmented" role="group" aria-label="View mode">
            <button type="button" class="segmented-item${state.deckViewMode === 'grid' ? ' is-active' : ''}" data-deck-view="grid">
              ${icon('grid', 14)}
              <span>${escapeHtml(t(lang, 'decks.viewGrid'))}</span>
            </button>
            <button type="button" class="segmented-item${state.deckViewMode === 'list' ? ' is-active' : ''}" data-deck-view="list">
              ${icon('list', 14)}
              <span>${escapeHtml(t(lang, 'decks.viewList'))}</span>
            </button>
          </div>
        </div>
        <div class="toolbar-right">
          <button type="button" id="btn-import-apkg" class="btn btn-secondary btn-sm">
            ${icon('upload', 14)}
            <span>${escapeHtml(t(lang, 'decks.importApkg'))}</span>
          </button>
          <button type="button" id="btn-new-deck" class="btn btn-accent btn-sm">
            ${icon('plus', 14)}
            <span>${escapeHtml(t(lang, 'decks.newDeck'))}</span>
          </button>
        </div>
      `;
    }
  }

  // 3. Update Inline Create Deck Form (only re-render when toggled or deck options change)
  const inlineSig = `${creatingDeck}|${lang}|${decks.map((d) => d.full_path).join(',')}`;
  if (inlineSig !== lastInlineSig) {
    lastInlineSig = inlineSig;
    const inlineEl = pageEl.querySelector('[data-decks-inline]');
    if (inlineEl) {
      inlineEl.innerHTML = renderInlineCreateHtml(decks, lang);
    }
  }

  // 4. Update Deck Grid / List Body
  const collapsedKey = [...(state.collapsedDecks || [])].sort().join('|');
  const bodySig = `${lang}|${state.deckViewMode}|${state.selectedDeckPath}|${openPopoverUid}|${collapsedKey}|${filteredDecks.map((d) => `${d.uid}:${d.full_path}:${d.due_count}:${d.new_count}:${d.reviewed_today}:${d.new_today}:${d.total_count}`).join(';')}`;
  if (bodySig !== lastDecksBodySig) {
    lastDecksBodySig = bodySig;
    const bodyEl = pageEl.querySelector('[data-decks-body]');
    if (bodyEl) {
      if (filteredDecks.length === 0) {
        bodyEl.innerHTML = `
          <div class="empty-state" style="padding:36px 20px;">
            <div class="empty-state-icon">${icon('search', 22)}</div>
            <div class="empty-state-title" style="font-size:16px;">${escapeHtml(t(lang, 'decks.noMatch'))}</div>
          </div>
        `;
      } else if (state.deckViewMode === 'list') {
        bodyEl.innerHTML = renderDeckListHtml(filteredDecks, state);
      } else {
        bodyEl.innerHTML = renderDeckGridHtml(filteredDecks, state);
      }
    }
  }
}
