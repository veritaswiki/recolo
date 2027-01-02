/**
 * Recolo Active Review Studio
 * Pure card surface with KaTeX + custom audio pills, Auto-Play Audio preference,
 * Live FSRS-7 memory telemetry (S / D / R% + Leech indicator), Type-Answer diff feedback,
 * True Focus Mode, tactile FSRS-7/RWKV rating dock, and Session Complete + Custom Study.
 */

import { store } from '../store.js';
import { t, pick, formatDeckPath, formatIntervalSecs } from '../i18n.js';
import { icon } from '../icons.js';
import { renderCardInto, replayCardAudio, stopCardAudio, renderTypeDiffHtml } from '../card_renderer.js';
import { escapeHtml, escapeAttr, deckColorVar, modKeyLabel, openCustomStudyModal } from './shell.js';
import { renderSheet } from '../sheet.js';

let wiredContainer = null;
let currentActions = null;
let lastShellMode = ''; // 'card' | 'complete' | 'loading'
let lastCompleteSig = '';
let lastCardSurfaceKey = '';
let lastCardInstanceKey = '';
let lastRevealed = false;
let lastHeaderSig = '';
let lastTelemetrySig = '';
let lastToolsSig = '';
let lastDockSig = '';
let lastTypeFeedbackSig = '';

/**
 * Replay the first audio clip on the currently mounted Review card surface (bound to `R`).
 * @returns {boolean}
 */
export function replayActiveReviewAudio() {
  const surfaceEl = document.getElementById('review-card-surface');
  return replayCardAudio(surfaceEl);
}

/**
 * Stop any playing Review audio (e.g. when leaving Review route).
 */
export function stopActiveReviewAudio() {
  const surfaceEl = document.getElementById('review-card-surface');
  stopCardAudio(surfaceEl);
}

function getIntervalLabel(card, ratingNum, lang) {
  const intervals = Array.isArray(card?.intervals) ? card.intervals : [];
  const item = intervals.find((x) => Number(x.rating) === ratingNum);
  if (item) {
    const label = lang === 'en' ? (item.label_en || item.label) : (item.label_zh || item.label);
    if (label) return label;
    if (Number.isFinite(Number(item.secs))) {
      return formatIntervalSecs(lang, Number(item.secs));
    }
  }
  const fallbackSecs = { 1: 60, 2: 600, 3: 86400, 4: 345600 };
  return formatIntervalSecs(lang, fallbackSecs[ratingNum] || 86400);
}

function formatMemoryBadgesHtml(card, lang) {
  const badges = [];
  if (card.is_leech) {
    badges.push(`<span class="pill pill-sm pill-warn" title="${escapeAttr(pick(lang, `遗忘 ${card.lapses || 4} 次`, `${card.lapses || 4} lapses`))}">${icon('alert', 11)} ${escapeHtml(t(lang, 'review.leech'))}</span>`);
  }
  if (typeof card.stability === 'number' && Number.isFinite(card.stability)) {
    const sVal = card.stability >= 10 ? Math.round(card.stability) : Math.round(card.stability * 10) / 10;
    badges.push(`<span class="telemetry-badge" title="${escapeAttr(t(lang, 'inspector.stability'))}">S ${sVal}${lang === 'en' ? 'd' : '天'}</span>`);
  }
  if (typeof card.difficulty === 'number' && Number.isFinite(card.difficulty)) {
    badges.push(`<span class="telemetry-badge" title="${escapeAttr(t(lang, 'inspector.difficulty'))}">D ${card.difficulty.toFixed(1)}</span>`);
  }
  if (typeof card.retrievability === 'number' && Number.isFinite(card.retrievability)) {
    const rPct = Math.round(card.retrievability * 1000) / 10;
    badges.push(`<span class="telemetry-badge" title="${escapeAttr(t(lang, 'inspector.retrievability'))}">R ${rPct}%</span>`);
  }
  return badges.join('');
}

function wireReviewEvents(containerEl) {
  if (wiredContainer === containerEl) return;
  wiredContainer = containerEl;

  containerEl.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target || !currentActions) return;
    const state = store.get();
    const card = state.vault?.active_card;

    if (target.closest('#btn-focus') || target.closest('#btn-exit-focus')) {
      currentActions.toggleFocusMode();
      return;
    }
    if (target.closest('#btn-show-answer') || target.closest('#btn-type-submit')) {
      currentActions.revealAnswer();
      return;
    }
    if (target.closest('[data-action="hide-answer"]')) {
      store.set((prev) => ({
        review: { ...prev.review, revealed: false },
      }));
      return;
    }
    if (target.closest('#btn-edit-card') && card) {
      currentActions.openCardEditor(card.note_uid, card.card_uid);
      return;
    }
    if (target.closest('[data-action="replay-audio"]')) {
      replayActiveReviewAudio();
      return;
    }
    if (target.closest('[data-action="toggle-auto-audio"]')) {
      currentActions.setAutoPlayAudio(!state.autoPlayAudio);
      return;
    }
    if (target.closest('#btn-undo')) {
      currentActions.undoReview();
      return;
    }
    if (target.closest('#btn-bury') && card) {
      currentActions.buryCurrentCard();
      return;
    }
    if (target.closest('#btn-suspend') && card) {
      currentActions.suspendCurrentCard();
      return;
    }

    const rateBtn = target.closest('[data-rate]');
    if (rateBtn && card) {
      const rating = Number(rateBtn.getAttribute('data-rate'));
      if (rating >= 1 && rating <= 4) {
        currentActions.commitRating(rating);
      }
      return;
    }

    if (target.closest('#btn-session-custom-study')) {
      openCustomStudyModal({
        deckPrefix: state.selectedDeckPath || '',
        lang: state.lang,
        onStart: (params) => currentActions.runCustomStudy(params),
      });
      return;
    }
    if (target.closest('[data-action="back-to-decks"]')) {
      store.set({ focusMode: false });
      currentActions.navigate('decks');
      return;
    }
    if (target.closest('[data-action="open-stats"]')) {
      store.set({ focusMode: false });
      currentActions.navigate('statistics');
      return;
    }
    if (target.closest('[data-action="create-card"]')) {
      store.set({ focusMode: false });
      currentActions.startNewNote();
    }
  });

  containerEl.addEventListener('input', (ev) => {
    const target = ev.target;
    if (target instanceof HTMLInputElement && target.id === 'type-answer-input') {
      store.set((prev) => ({
        review: { ...prev.review, typedAnswer: target.value },
      }));
    }
  });

  containerEl.addEventListener('keydown', (ev) => {
    const target = ev.target;
    if (target instanceof HTMLInputElement && target.id === 'type-answer-input') {
      if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault();
        if (!ev.repeat) currentActions?.revealAnswer();
      }
    }
  });
}

function renderSessionComplete(containerEl, state) {
  const lang = state.lang;
  const done = Number(state.review.sessionDone || 0);
  const good = Number(state.review.sessionGood || 0);
  const acc = done > 0 ? `${Math.min(100, Math.round((good / done) * 100))}%` : '—';
  const todayTotal = Number(state.vault?.study_day?.studied_today || 0);
  const canUndo = Boolean(state.vault?.can_undo);
  const scope = state.selectedDeckPath ? formatDeckPath(state.selectedDeckPath) : t(lang, 'nav.allDecks');

  const focusHeader = state.focusMode
    ? `
      <div class="focus-bar">
        <span class="focus-crumb">
          ${icon('checkCircle', 15)}
          <span class="focus-crumb-path" title="${escapeAttr(scope)}">${escapeHtml(scope)}</span>
        </span>
        <button type="button" id="btn-exit-focus" class="focus-exit-pill">
          ${icon('exitFocus', 14)}
          <span>${escapeHtml(t(lang, 'review.exitFocus'))}</span>
          <kbd class="kbd">Esc</kbd>
        </button>
      </div>
    `
    : '';

  containerEl.innerHTML = `
    <div class="review-shell" data-review-mode="complete">
      ${focusHeader}
      <div class="session-complete">
        <div class="empty-state-icon">
          ${icon('checkCircle', 26)}
        </div>
        <h1 class="empty-state-title">${escapeHtml(t(lang, 'review.completeTitle'))}</h1>
        <p class="empty-state-desc">${escapeHtml(t(lang, 'review.completeDesc'))}</p>
        <div class="session-complete-stats">
          <div class="session-stat-box">
            <span class="session-stat-val">${done}</span>
            <span class="session-stat-lbl">${escapeHtml(t(lang, 'review.statReviewed'))}</span>
          </div>
          <div class="session-stat-box">
            <span class="session-stat-val">${acc}</span>
            <span class="session-stat-lbl">${escapeHtml(t(lang, 'review.statAccuracy'))}</span>
          </div>
          <div class="session-stat-box">
            <span class="session-stat-val">${todayTotal}</span>
            <span class="session-stat-lbl">${escapeHtml(t(lang, 'review.statToday'))}</span>
          </div>
        </div>
        <div class="empty-state-actions">
          <button type="button" class="btn btn-primary btn-pill" data-action="back-to-decks">
            ${icon('decks', 15)}
            <span>${escapeHtml(t(lang, 'review.backToDecks'))}</span>
          </button>
          <button type="button" id="btn-session-custom-study" class="btn btn-soft btn-pill">
            ${icon('zap', 15)}
            <span>${escapeHtml(t(lang, 'decks.customStudy'))}</span>
          </button>
          <button type="button" class="btn btn-secondary btn-pill" data-action="open-stats">
            ${icon('stats', 15)}
            <span>${escapeHtml(t(lang, 'decks.viewStats'))}</span>
          </button>
          <button type="button" class="btn btn-ghost btn-pill" data-action="create-card">
            ${icon('plus', 15)}
            <span>${escapeHtml(t(lang, 'review.createCard'))}</span>
          </button>
        </div>
        ${canUndo ? `
          <button type="button" id="btn-undo" class="btn btn-ghost btn-sm" style="margin-top:4px;">
            ${icon('undo', 14)}
            <span>${escapeHtml(t(lang, 'review.undo'))}</span>
            <kbd class="kbd">${escapeHtml(modKeyLabel('Z'))}</kbd>
          </button>
        ` : ''}
      </div>
    </div>
  `;
}

/**
 * Render the Active Review Studio into `containerEl`.
 * Keys the card surface mount so audio & Type-Answer input focus stay intact.
 * @param {HTMLElement} containerEl
 * @param {ReturnType<typeof store.get>} state
 * @param {Record<string, any>} actions
 */
export function renderReviewView(containerEl, state, actions) {
  currentActions = actions;
  wireReviewEvents(containerEl);

  const lang = state.lang;

  if (!state.ready && !state.vault) {
    if (lastShellMode !== 'loading') {
      containerEl.scrollTop = 0;
    }
    lastShellMode = 'loading';
    lastCardSurfaceKey = '';
    lastCardInstanceKey = '';
    lastRevealed = false;
    containerEl.innerHTML = `
      <div class="review-shell" data-review-mode="loading">
        <div class="skeleton" style="height:28px;border-radius:var(--r-sm);"></div>
        <div class="skeleton" style="height:320px;border-radius:var(--r-xl);margin-top:16px;"></div>
      </div>
    `;
    return;
  }

  const card = state.vault?.active_card || null;
  if (!card) {
    stopActiveReviewAudio();
    const completeSig = `${lang}|${state.focusMode}|${state.selectedDeckPath}|${state.review.sessionDone}|${state.review.sessionGood}|${state.vault?.study_day?.studied_today || 0}|${Boolean(state.vault?.can_undo)}`;
    if (lastShellMode === 'complete' && lastCompleteSig === completeSig && containerEl.querySelector('[data-review-mode="complete"]')) {
      return;
    }
    if (lastShellMode !== 'complete') {
      containerEl.scrollTop = 0;
    }
    lastShellMode = 'complete';
    lastCompleteSig = completeSig;
    lastCardSurfaceKey = '';
    lastCardInstanceKey = '';
    lastRevealed = false;
    renderSessionComplete(containerEl, state);
    return;
  }

  let shellEl = containerEl.querySelector('[data-review-mode="card"]');
  if (!shellEl || lastShellMode !== 'card') {
    containerEl.scrollTop = 0;
    lastShellMode = 'card';
    lastCardSurfaceKey = '';
    lastCardInstanceKey = '';
    lastRevealed = false;
    lastHeaderSig = '';
    lastTelemetrySig = '';
    lastToolsSig = '';
    lastDockSig = '';
    lastTypeFeedbackSig = '';

    containerEl.innerHTML = `
      <div class="review-shell" data-review-mode="card">
        <div class="review-header-slot" data-review-header-slot></div>
        <div class="review-stage">
          <div class="review-stage-inner">
            <div class="review-telemetry-slot" data-review-telemetry-slot></div>
            <div class="card-stack" data-card-stack data-rest="0">
              <div class="card-surface-shell" id="review-card-shell">
                <div id="review-card-surface" style="width:100%;"></div>
              </div>
            </div>
            <div class="review-type-slot" data-type-answer-slot></div>
            <div class="review-type-slot" data-type-feedback-slot></div>
            <div class="review-tools-strip" data-review-tools-slot></div>
          </div>
        </div>
        <div class="review-dock" data-review-dock-slot></div>
      </div>
    `;
    shellEl = containerEl.querySelector('[data-review-mode="card"]');
  }

  const rev = state.review;
  const revealed = Boolean(rev.revealed);
  const rem = card.queue_remaining || { due: 0, new: 0, learning: 0 };
  const dueCount = Number(rem.due || 0) + Number(rem.learning || 0);
  const newCount = Number(rem.new || 0);
  const doneCount = Number(rev.sessionDone || 0);

  // 1. Header
  const headerSig = `${state.focusMode}|${lang}|${card.deck_path}|${card.template_name}|${doneCount}|${dueCount}|${newCount}`;
  if (headerSig !== lastHeaderSig) {
    lastHeaderSig = headerSig;
    const headerSlot = shellEl.querySelector('[data-review-header-slot]');
    if (headerSlot) {
      const deckPathDisplay = formatDeckPath(card.deck_path);
      if (state.focusMode) {
        headerSlot.innerHTML = `
          <div class="focus-bar">
            <span class="focus-crumb">
              <span class="deck-tree-dot" style="--deck-color:${deckColorVar(card.deck_path)}"></span>
              <span class="focus-crumb-path" title="${escapeAttr(deckPathDisplay)}">${escapeHtml(deckPathDisplay)}</span>
              <span class="focus-crumb-sep" aria-hidden="true">·</span>
              <span class="tabular focus-crumb-count">${dueCount + newCount}</span>
            </span>
            <button type="button" id="btn-exit-focus" class="focus-exit-pill">
              ${icon('exitFocus', 14)}
              <span>${escapeHtml(t(lang, 'review.exitFocus'))}</span>
              <kbd class="kbd">Esc</kbd>
            </button>
          </div>
        `;
      } else {
        headerSlot.innerHTML = `
          <div class="review-header">
            <div class="sheet" aria-hidden="true">${renderSheet({ done: doneCount, due: dueCount, fresh: newCount }).html}</div>
            <div class="review-meta">
              <div class="review-deck-crumb">
                <span class="deck-tree-dot" style="--deck-color:${deckColorVar(card.deck_path)}"></span>
                <span class="review-deck-path" title="${escapeAttr(deckPathDisplay)}">${escapeHtml(deckPathDisplay)}</span>
                ${card.template_name ? `<span class="review-template-pill" title="${escapeAttr(card.template_name)}">${escapeHtml(card.template_name)}</span>` : ''}
              </div>
              <div class="review-counters">
                <span class="sheet-key"><i class="cell is-done"></i>${escapeHtml(t(lang, 'review.answered', { count: doneCount }))}</span>
                <span class="sheet-key"><i class="cell is-due"></i>${escapeHtml(t(lang, 'review.remainingDue', { count: dueCount }))}</span>
                <span class="sheet-key"><i class="cell is-new"></i>${escapeHtml(t(lang, 'review.remainingNew', { count: newCount }))}</span>
                <button type="button" id="btn-focus" class="btn btn-ghost btn-sm" title="${escapeAttr(`${t(lang, 'review.focus')} (F)`)}">
                  ${icon('focus', 14)}
                  <span>${escapeHtml(t(lang, 'review.focus'))}</span>
                  <kbd class="kbd">F</kbd>
                </button>
              </div>
            </div>
          </div>
        `;
      }
    }
  }

  // 1b. Subtle FSRS-7 Memory Telemetry Strip (shown outside Focus Mode when card has memory metrics or is Leech)
  const telemetrySig = `${state.focusMode}|${lang}|${card.card_uid}|${card.is_leech}|${card.stability}|${card.difficulty}|${card.retrievability}`;
  if (telemetrySig !== lastTelemetrySig) {
    lastTelemetrySig = telemetrySig;
    const telSlot = shellEl.querySelector('[data-review-telemetry-slot]');
    if (telSlot) {
      const inner = state.focusMode ? '' : formatMemoryBadgesHtml(card, lang);
      telSlot.innerHTML = inner ? `<div class="review-telemetry-strip">${inner}</div>` : '';
    }
  }

  // 2. Card Surface
  shellEl.querySelector('[data-card-stack]')?.setAttribute('data-rest', String(Math.min(2, Math.max(0, dueCount + newCount - 1))));
  const cardShellEl = shellEl.querySelector('#review-card-shell');
  if (cardShellEl) {
    cardShellEl.classList.toggle('is-flipping', Boolean(rev.flipping));
    cardShellEl.classList.toggle('is-exiting', Boolean(rev.animatingOut));
  }

  const activeHtml = revealed
    ? (rev.renderedBack?.back_html ?? card.back_html ?? '')
    : (card.front_html ?? '');
  const activeCss = revealed
    ? (rev.renderedBack?.css ?? card.css ?? '')
    : (card.css ?? '');
  const activeAudio = revealed
    ? (rev.renderedBack?.back_audio ?? card.back_audio ?? [])
    : (card.front_audio ?? []);

  const surfaceKey = JSON.stringify([card.card_uid, card.revision, revealed, Boolean(rev.renderedBack), activeHtml, activeCss, activeAudio, lang]);
  if (surfaceKey !== lastCardSurfaceKey) {
    lastCardSurfaceKey = surfaceKey;
    const surfaceEl = shellEl.querySelector('#review-card-surface');
    renderCardInto(surfaceEl, {
      html: activeHtml,
      css: activeCss,
      audio: activeAudio,
      lang,
      side: revealed ? 'back' : 'front',
      autoPlay: Boolean(state.autoPlayAudio),
    });
  }

  // 3. Type-Answer Input Bar
  const typeSlot = shellEl.querySelector('[data-type-answer-slot]');
  const showTypeInput = Boolean(card.has_type_answer && !revealed);
  if (typeSlot) {
    const existingInput = typeSlot.querySelector('#type-answer-input');
    if (showTypeInput) {
      if (!existingInput || existingInput.getAttribute('data-for-card') !== card.card_uid) {
        typeSlot.innerHTML = `
          <div class="type-answer-bar">
            <input id="type-answer-input" class="type-answer-input" type="text" data-for-card="${escapeAttr(card.card_uid)}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="${escapeAttr(t(lang, 'review.typePlaceholder'))}" value="${escapeAttr(rev.typedAnswer || '')}">
            <button type="button" id="btn-type-submit" class="btn btn-accent btn-sm">
              ${escapeHtml(t(lang, 'review.typeSubmit'))}
            </button>
          </div>
        `;
        requestAnimationFrame(() => {
          const inp = typeSlot.querySelector('#type-answer-input');
          if (inp instanceof HTMLInputElement && !state.paletteOpen) inp.focus();
        });
      } else if (existingInput instanceof HTMLInputElement) {
        existingInput.placeholder = t(lang, 'review.typePlaceholder');
        const submitBtn = typeSlot.querySelector('#btn-type-submit');
        if (submitBtn) submitBtn.textContent = t(lang, 'review.typeSubmit');
      }
    } else if (existingInput) {
      typeSlot.innerHTML = '';
    }
  }

  // 4. Type-Answer Comparison Feedback Bar
  const feedbackSlot = shellEl.querySelector('[data-type-feedback-slot]');
  const showFeedback = Boolean(card.has_type_answer && revealed);
  const expected = rev.renderedBack?.type_answer_expected ?? card.type_answer_expected ?? '';
  const typed = rev.typedAnswer || '';
  const exact = rev.exactMatch !== null ? Boolean(rev.exactMatch) : (typed.trim() === String(expected).trim() && expected !== '');
  const feedbackSig = `${showFeedback}|${exact}|${typed}|${expected}|${lang}|${activeHtml.includes('recolo-type-diff')}`;
  if (feedbackSlot && feedbackSig !== lastTypeFeedbackSig) {
    lastTypeFeedbackSig = feedbackSig;
    if (!showFeedback) {
      feedbackSlot.innerHTML = '';
    } else {
      const badgeText = exact ? t(lang, 'review.exactMatch') : t(lang, 'review.mismatch');
      const descText = exact
        ? t(lang, 'review.exactMatchDesc', { typed: typed || expected })
        : t(lang, 'review.mismatchDesc');
      const needInlineDiff = !activeHtml.includes('recolo-type-diff') && (typed || expected);
      feedbackSlot.innerHTML = `
        <div class="type-feedback-bar ${exact ? 'is-exact' : 'is-mismatch'}">
          <span class="pill pill-sm ${exact ? 'pill-ok' : 'pill-warn'}">${escapeHtml(badgeText)}</span>
          <span>${escapeHtml(descText)}</span>
        </div>
        ${needInlineDiff ? `<div style="display:flex;justify-content:center;">${renderTypeDiffHtml(typed, expected)}</div>` : ''}
      `;
    }
  }

  // 5. Action Tools Strip
  const canUndo = Boolean(state.vault?.can_undo);
  const hasAudio = Array.isArray(activeAudio) && activeAudio.length > 0;
  const toolsSig = `${state.focusMode}|${revealed}|${canUndo}|${hasAudio}|${state.autoPlayAudio}|${card.suspended}|${lang}`;
  if (toolsSig !== lastToolsSig) {
    lastToolsSig = toolsSig;
    const toolsSlot = shellEl.querySelector('[data-review-tools-slot]');
    if (toolsSlot) {
      if (state.focusMode) {
        toolsSlot.innerHTML = '';
      } else {
        toolsSlot.innerHTML = `
          ${revealed ? `
            <button type="button" class="btn btn-ghost btn-sm" data-action="hide-answer">
              ${icon('eye', 14)}
              <span>${escapeHtml(t(lang, 'review.hideAnswer'))}</span>
            </button>
          ` : ''}
          <button type="button" id="btn-edit-card" class="btn btn-ghost btn-sm" title="${escapeAttr(`${t(lang, 'review.edit')} (E)`)}">
            ${icon('edit', 14)}
            <span>${escapeHtml(t(lang, 'review.edit'))}</span>
            <kbd class="kbd">E</kbd>
          </button>
          ${hasAudio ? `
            <button type="button" class="btn btn-ghost btn-sm" data-action="replay-audio" title="${escapeAttr(`${t(lang, 'review.replayAudio')} (R)`)}">
              ${icon('volume', 14)}
              <span>${escapeHtml(t(lang, 'review.replayAudio'))}</span>
              <kbd class="kbd">R</kbd>
            </button>
            <button type="button" class="btn btn-ghost btn-sm${state.autoPlayAudio ? ' is-active' : ''}" data-action="toggle-auto-audio" aria-pressed="${state.autoPlayAudio ? 'true' : 'false'}">
              <span>${escapeHtml(t(lang, 'review.autoAudio'))}</span>
            </button>
          ` : ''}
          <span class="review-tools-sep" aria-hidden="true"></span>
          ${canUndo ? `
            <button type="button" id="btn-undo" class="btn btn-ghost btn-sm" title="${escapeAttr(`${t(lang, 'review.undo')} (${modKeyLabel('Z')})`)}">
              ${icon('undo', 14)}
              <span>${escapeHtml(t(lang, 'review.undo'))}</span>
              <kbd class="kbd">${escapeHtml(modKeyLabel('Z'))}</kbd>
            </button>
          ` : ''}
          <button type="button" id="btn-bury" class="btn btn-ghost btn-sm" title="${escapeAttr(`${t(lang, 'review.bury')} (-)`)}">
            ${icon('bury', 14)}
            <span>${escapeHtml(t(lang, 'review.bury'))}</span>
            <kbd class="kbd">-</kbd>
          </button>
          <button type="button" id="btn-suspend" class="btn btn-ghost btn-sm" title="${escapeAttr(`${t(lang, 'review.suspend')} (@)`)}">
            ${icon('suspend', 14)}
            <span>${escapeHtml(card.suspended ? t(lang, 'review.unsuspend') : t(lang, 'review.suspend'))}</span>
            <kbd class="kbd">@</kbd>
          </button>
        `;
      }
    }
  }

  // 6. Primary Review Dock
  const intervalsKey = (card.intervals || []).map((x) => `${x.rating}:${x.label_zh}:${x.label_en}:${x.secs}`).join(',');
  const dockSig = `${revealed}|${lang}|${card.card_uid}|${intervalsKey}`;
  if (dockSig !== lastDockSig) {
    lastDockSig = dockSig;
    const dockSlot = shellEl.querySelector('[data-review-dock-slot]');
    if (dockSlot) {
      if (!revealed) {
        dockSlot.innerHTML = `
          <button type="button" id="btn-show-answer" class="btn btn-primary show-answer-btn">
            <span>${escapeHtml(t(lang, 'review.showAnswer'))}</span>
            <kbd class="kbd">${escapeHtml(pick(lang, '空格', 'Space'))}</kbd>
          </button>
        `;
      } else {
        const ratings = [
          { num: 1, cls: 'rating-again', label: t(lang, 'review.rating.1') },
          { num: 2, cls: 'rating-hard', label: t(lang, 'review.rating.2') },
          { num: 3, cls: 'rating-good', label: t(lang, 'review.rating.3') },
          { num: 4, cls: 'rating-easy', label: t(lang, 'review.rating.4') },
        ];
        dockSlot.innerHTML = `
          <div class="rating-grid">
            ${ratings.map((r) => `
              <button type="button" id="btn-rate-${r.num}" class="rating-btn ${r.cls}" data-rate="${r.num}">
                <span class="rating-key">${r.num}</span>
                <span class="rating-label">${escapeHtml(r.label)}</span>
                <span class="rating-interval">${escapeHtml(getIntervalLabel(card, r.num, lang))}</span>
              </button>
            `).join('')}
          </div>
        `;
      }
    }
  }

  // 7. Reset stage scroll to top on new card instance (rating, undo, bury, suspend, Again re-queue)
  // or when collapsing answer back to front via Hide Answer.
  const cardInstanceKey = `${card.card_uid}|${card.revision ?? ''}|${rev.cardStartedAt || 0}`;
  const shouldResetStageScroll = cardInstanceKey !== lastCardInstanceKey || (lastRevealed && !revealed);
  lastCardInstanceKey = cardInstanceKey;
  lastRevealed = revealed;
  if (shouldResetStageScroll) {
    const stageEl = shellEl.querySelector('.review-stage');
    if (stageEl) stageEl.scrollTop = 0;
  }
}
