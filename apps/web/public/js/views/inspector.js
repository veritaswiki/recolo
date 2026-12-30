/**
 * Recolo Context-Aware Right Inspector Pane
 * - Decks Mode: Deck summary hero, Due/New daily quota bars, Custom Study, Edit Limits, Export .apkg.
 * - Browser / Review Card Mode: [Edit][Bury][Suspend] + [Set Due][Reset], live Front/Back card preview,
 *   4-tile FSRS-7 Memory Telemetry Grid (S, D, R%, Interval), and paginated Review History.
 */

import { store } from '../store.js';
import { t, pick, formatDeckPath, formatDurationMs, formatIntervalSecs, localizeCardState, localizeNoteType } from '../i18n.js';
import { icon } from '../icons.js';
import { renderCardInto, stopCardAudio } from '../card_renderer.js';
import {
  escapeHtml,
  escapeAttr,
  deckColorVar,
  openLimitsModal,
  openPromptModal,
  openConfirmModal,
  openSetDueModal,
  openCustomStudyModal,
} from './shell.js';

let wiredPane = null;
let currentActions = null;
let previewSide = 'front'; // 'front' | 'back'
let lastRenderSig = '';
let lastInspectedCardUid = '';
let lastDetail = null;

function ratingTone(rating) {
  switch (Number(rating)) {
    case 1: return 'pill-danger';
    case 2: return 'pill-warn';
    case 3: return 'pill-ok';
    case 4: return 'pill-info';
    default: return 'pill-neutral';
  }
}

function ratingLabel(rating, lang) {
  const n = Number(rating);
  if (n >= 1 && n <= 4) return t(lang, `review.rating.${n}`);
  return String(rating || '');
}

function formatHistoryDate(entry) {
  if (entry?.day_iso) return entry.day_iso;
  if (entry?.reviewed_at_ms) {
    const d = new Date(Number(entry.reviewed_at_ms));
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().slice(0, 10);
    }
  }
  return '—';
}

function formatTelemetryDays(days, lang) {
  if (typeof days !== 'number' || !Number.isFinite(days) || days <= 0) return '—';
  if (days < 1) return formatIntervalSecs(lang, Math.round(days * 86400));
  if (days >= 365) return `${(days / 365).toFixed(1)}${lang === 'en' ? 'y' : '年'}`;
  const rounded = days >= 10 ? Math.round(days) : Math.round(days * 10) / 10;
  return `${rounded}${lang === 'en' ? 'd' : '天'}`;
}

function wireInspectorEvents(paneEl) {
  if (wiredPane === paneEl) return;
  wiredPane = paneEl;

  paneEl.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target || !currentActions) return;
    const state = store.get();
    const lang = state.lang;

    if (target.closest('[data-inspector-close]')) {
      store.set({ inspectorOpen: false });
      return;
    }

    const sideBtn = target.closest('[data-inspector-side]');
    if (sideBtn) {
      const next = sideBtn.getAttribute('data-inspector-side');
      if (next === 'front' || next === 'back') {
        previewSide = next;
        lastRenderSig = '';
        renderInspectorView(paneEl, store.get(), currentActions);
      }
      return;
    }

    // Card actions
    const editBtn = target.closest('[data-insp-edit-note]');
    if (editBtn) {
      const noteUid = editBtn.getAttribute('data-insp-edit-note') || '';
      const cardUid = editBtn.getAttribute('data-insp-card-uid') || '';
      if (noteUid) currentActions.openCardEditor(noteUid, cardUid);
      return;
    }

    const buryBtn = target.closest('[data-insp-bury]');
    if (buryBtn) {
      const cardUid = buryBtn.getAttribute('data-insp-bury') || '';
      if (!cardUid) return;
      if (buryBtn.dataset.buried === '1') {
        currentActions.runBrowserBulk({ action: 'unbury', card_uids: [cardUid] });
      } else {
        currentActions.buryCardByUid(cardUid);
      }
      return;
    }

    const suspendBtn = target.closest('[data-insp-suspend]');
    if (suspendBtn) {
      const cardUid = suspendBtn.getAttribute('data-insp-suspend') || '';
      const currentlySuspended = suspendBtn.getAttribute('data-insp-is-suspended') === '1';
      if (cardUid) currentActions.suspendCardByUid(cardUid, !currentlySuspended);
      return;
    }

    const setDueBtn = target.closest('[data-insp-set-due]');
    if (setDueBtn) {
      const cardUid = setDueBtn.getAttribute('data-insp-set-due') || '';
      if (!cardUid) return;
      openSetDueModal({
        count: 1,
        lang,
        onConfirm: (days) => currentActions.runBrowserBulk({ action: 'set_due', card_uids: [cardUid], days }),
      });
      return;
    }

    const resetBtn = target.closest('[data-insp-reset]');
    if (resetBtn) {
      const cardUid = resetBtn.getAttribute('data-insp-reset') || '';
      if (!cardUid) return;
      openConfirmModal({
        title: pick(lang, '重置该卡片进度？', 'Reset this card to New?'),
        description: pick(
          lang,
          '将撤回该卡片的历史复习事件，并将其恢复为全新未学状态。',
          'This retracts effective review events for this card and resets its scheduling state to New.'
        ),
        confirmLabel: t(lang, 'browser.bulkReset'),
        danger: true,
        onConfirm: () => currentActions.runBrowserBulk({ action: 'reset', card_uids: [cardUid] }),
      });
      return;
    }

    const moreHistBtn = target.closest('[data-insp-more-history]');
    if (moreHistBtn) {
      const cardUid = moreHistBtn.getAttribute('data-insp-more-history') || '';
      const offset = Number(moreHistBtn.getAttribute('data-history-offset')) || 0;
      if (cardUid) currentActions.loadMoreCardHistory?.(cardUid, offset);
      return;
    }

    // Deck actions
    const studyDeckBtn = target.closest('[data-insp-study-deck]');
    if (studyDeckBtn) {
      currentActions.startStudy(studyDeckBtn.getAttribute('data-insp-study-deck') || '');
      return;
    }

    const customDeckBtn = target.closest('[data-insp-custom-deck]');
    if (customDeckBtn) {
      const prefix = customDeckBtn.getAttribute('data-insp-custom-deck') || '';
      openCustomStudyModal({
        deckPrefix: prefix,
        lang,
        onStart: (params) => currentActions.runCustomStudy(params),
      });
      return;
    }

    const browseDeckBtn = target.closest('[data-insp-browse-deck]');
    if (browseDeckBtn) {
      const prefix = browseDeckBtn.getAttribute('data-insp-browse-deck') || '';
      store.set((prev) => ({
        selectedDeckPath: prefix,
        browser: { ...prev.browser, deckPrefix: prefix, offset: 0, selectedIds: new Set() },
      }));
      currentActions.navigate('browser');
      return;
    }

    const limitsDeckBtn = target.closest('[data-insp-limits-deck]');
    if (limitsDeckBtn) {
      const uid = limitsDeckBtn.getAttribute('data-insp-limits-deck') || '';
      const deck = (state.vault?.decks || []).find((d) => d.uid === uid);
      if (deck) {
        openLimitsModal(deck, lang, (nl, rl) => currentActions.setDeckLimits(deck.uid, nl, rl));
      }
      return;
    }

    const renameDeckBtn = target.closest('[data-insp-rename-deck]');
    if (renameDeckBtn) {
      const uid = renameDeckBtn.getAttribute('data-insp-rename-deck') || '';
      const deck = (state.vault?.decks || []).find((d) => d.uid === uid);
      if (deck) {
        openPromptModal({
          title: t(lang, 'decks.rename'),
          label: t(lang, 'decks.deckName'),
          initialValue: deck.name,
          confirmLabel: t(lang, 'common.save'),
          onConfirm: (newName) => currentActions.renameDeck(deck.uid, newName),
        });
      }
      return;
    }

    const exportDeckBtn = target.closest('[data-insp-export-deck]');
    if (exportDeckBtn) {
      currentActions.exportApkg(exportDeckBtn.getAttribute('data-insp-export-deck') || '');
    }
  });
}

function renderCardInspector(paneEl, card, loading, lang) {
  const prevSurface = paneEl.querySelector('#inspector-card-surface');
  if (prevSurface) stopCardAudio(prevSurface);

  if (loading && !card) {
    paneEl.innerHTML = `
      <div class="inspector-header">
        <span class="inspector-title">${escapeHtml(t(lang, 'inspector.cardDetail'))}</span>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-inspector-close aria-label="${escapeAttr(t(lang, 'common.close'))}">${icon('x', 15)}</button>
      </div>
      <div class="inspector-body">
        <div class="skeleton" style="height:108px;border-radius:var(--r-md);"></div>
        <div class="skeleton" style="height:190px;border-radius:var(--r-md);"></div>
        <div class="skeleton" style="height:120px;border-radius:var(--r-md);"></div>
      </div>
    `;
    return;
  }

  if (!card) {
    lastInspectedCardUid = '';
    paneEl.innerHTML = `
      <div class="inspector-header">
        <span class="inspector-title">${escapeHtml(t(lang, 'inspector.cardDetail'))}</span>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-inspector-close aria-label="${escapeAttr(t(lang, 'common.close'))}">${icon('x', 15)}</button>
      </div>
      <div class="inspector-body">
        <div style="padding:28px 12px;text-align:center;color:var(--ink-subtle);font-size:13px;">
          ${escapeHtml(pick(lang, '无法加载卡片详情，请重试或选择其他卡片。', 'Unable to load card details. Try again or select another card.'))}
        </div>
      </div>
    `;
    return;
  }

  const sameCard = lastInspectedCardUid === card.card_uid;
  const prevScroll = sameCard ? (paneEl.querySelector('.inspector-body')?.scrollTop || 0) : 0;
  lastInspectedCardUid = card.card_uid;

  const isSuspended = Boolean(card.suspended);
  const stateLabel = isSuspended
    ? localizeCardState(lang, 'suspended')
    : (card.buried ? localizeCardState(lang, 'buried') : localizeCardState(lang, card.state || 'new'));
  const statePill = isSuspended
    ? 'pill-danger'
    : (card.buried ? 'pill-warn' : (String(card.state).toLowerCase() === 'new' ? 'pill-new' : 'pill-ok'));

  const tags = Array.isArray(card.tags) ? card.tags : [];
  const history = Array.isArray(card.history) ? card.history : [];
  const totalHistory = Math.max(history.length, Number(card.total_history || 0));

  const sDisp = formatTelemetryDays(card.stability, lang);
  const dDisp = typeof card.difficulty === 'number' && Number.isFinite(card.difficulty) ? card.difficulty.toFixed(2) : '—';
  const rDisp = typeof card.retrievability === 'number' && Number.isFinite(card.retrievability) ? `${(card.retrievability * 100).toFixed(1)}%` : '—';
  const ivlDisp = formatTelemetryDays(card.interval_days, lang);

  paneEl.innerHTML = `
    <div class="inspector-header">
      <span class="inspector-title">${escapeHtml(t(lang, 'inspector.cardDetail'))}</span>
      <button type="button" class="btn btn-ghost btn-icon btn-sm" data-inspector-close aria-label="${escapeAttr(t(lang, 'common.close'))}">${icon('x', 15)}</button>
    </div>
    <div class="inspector-body">
      <section class="inspector-section">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:6px;font-size:13px;font-weight:620;color:var(--ink);">
              <span class="deck-tree-dot" style="--deck-color:${deckColorVar(card.deck_path)}"></span>
              <span class="truncate">${escapeHtml(formatDeckPath(card.deck_path || ''))}</span>
            </div>
            <div style="font-size:11.5px;color:var(--ink-subtle);margin-top:3px;">
              ${escapeHtml(localizeNoteType(lang, card.note_type_name || ''))}${card.template_name ? ` · ${escapeHtml(card.template_name)}` : ''}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
            ${card.is_leech ? `<span class="pill pill-sm pill-warn">${escapeHtml(t(lang, 'review.leech'))}</span>` : ''}
            <span class="pill pill-sm ${statePill}">${escapeHtml(stateLabel)}</span>
          </div>
        </div>

        <div class="inspector-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-insp-edit-note="${escapeAttr(card.note_uid)}" data-insp-card-uid="${escapeAttr(card.card_uid)}">
            ${icon('edit', 13)}
            <span>${escapeHtml(t(lang, 'review.edit'))}</span>
          </button>
          <button type="button" class="btn btn-secondary btn-sm" data-insp-bury="${escapeAttr(card.card_uid)}" data-buried="${card.buried ? 1 : 0}">
            ${icon('bury', 13)}
            <span>${escapeHtml(t(lang, card.buried ? 'browser.bulkUnbury' : 'review.bury'))}</span>
          </button>
          <button type="button" class="btn ${isSuspended ? 'btn-danger' : 'btn-secondary'} btn-sm" data-insp-suspend="${escapeAttr(card.card_uid)}" data-insp-is-suspended="${isSuspended ? '1' : '0'}">
            ${icon('suspend', 13)}
            <span>${escapeHtml(isSuspended ? t(lang, 'review.unsuspend') : t(lang, 'review.suspend'))}</span>
          </button>
        </div>
        <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;">
          <button type="button" class="btn btn-ghost btn-sm" style="border:1px solid var(--border);" data-insp-set-due="${escapeAttr(card.card_uid)}">
            ${icon('calendar', 13)}
            <span>${escapeHtml(t(lang, 'browser.bulkSetDue'))}</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" style="border:1px solid var(--border);" data-insp-reset="${escapeAttr(card.card_uid)}">
            ${icon('rotateCcw', 13)}
            <span>${escapeHtml(t(lang, 'browser.bulkReset'))}</span>
          </button>
        </div>
      </section>

      <section class="inspector-section">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <span class="inspector-section-title">${escapeHtml(t(lang, 'inspector.preview'))}</span>
          <div class="segmented" role="group" aria-label="Preview side">
            <button type="button" class="segmented-item${previewSide === 'front' ? ' is-active' : ''}" data-inspector-side="front" style="height:23px;padding:0 9px;font-size:11.5px;">
              ${escapeHtml(t(lang, 'inspector.front'))}
            </button>
            <button type="button" class="segmented-item${previewSide === 'back' ? ' is-active' : ''}" data-inspector-side="back" style="height:23px;padding:0 9px;font-size:11.5px;">
              ${escapeHtml(t(lang, 'inspector.back'))}
            </button>
          </div>
        </div>
        <div class="inspector-preview-box">
          <div class="card-surface-shell is-compact" style="border:none;box-shadow:none;padding:4px;background:transparent;">
            <div id="inspector-card-surface" style="width:100%;"></div>
          </div>
        </div>
      </section>

      <section class="inspector-section">
        <span class="inspector-section-title">${escapeHtml(t(lang, 'inspector.metadata'))}</span>
        <div class="inspector-telemetry-grid">
          <div class="inspector-telemetry-tile">
            <span class="inspector-telemetry-lbl">${escapeHtml(t(lang, 'inspector.stability'))}</span>
            <span class="inspector-telemetry-val">${escapeHtml(sDisp)}</span>
          </div>
          <div class="inspector-telemetry-tile">
            <span class="inspector-telemetry-lbl">${escapeHtml(t(lang, 'inspector.difficulty'))}</span>
            <span class="inspector-telemetry-val">${escapeHtml(dDisp)}</span>
          </div>
          <div class="inspector-telemetry-tile">
            <span class="inspector-telemetry-lbl">${escapeHtml(t(lang, 'inspector.retrievability'))}</span>
            <span class="inspector-telemetry-val">${escapeHtml(rDisp)}</span>
          </div>
          <div class="inspector-telemetry-tile">
            <span class="inspector-telemetry-lbl">${escapeHtml(t(lang, 'inspector.interval'))}</span>
            <span class="inspector-telemetry-val">${escapeHtml(ivlDisp)}</span>
          </div>
        </div>
        <dl class="inspector-kv">
          <dt>${escapeHtml(t(lang, 'inspector.state'))}</dt>
          <dd>${escapeHtml(stateLabel)}</dd>
          <dt>${escapeHtml(t(lang, 'inspector.reps'))}</dt>
          <dd>${Number(card.reps || 0)}</dd>
          <dt>${escapeHtml(t(lang, 'inspector.lapses'))}</dt>
          <dd>${Number(card.lapses || 0)}</dd>
          <dt>${escapeHtml(t(lang, 'inspector.noteType'))}</dt>
          <dd>${escapeHtml(localizeNoteType(lang, card.note_type_name || '—'))}</dd>
        </dl>
        ${tags.length > 0 ? `
          <div style="display:flex;flex-wrap:wrap;gap:5px;padding-top:4px;border-top:1px solid var(--border-subtle);">
            ${tags.map((tg) => `<span class="tag-chip">#${escapeHtml(tg)}</span>`).join('')}
          </div>
        ` : ''}
      </section>

      <section class="inspector-section">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span class="inspector-section-title">${escapeHtml(t(lang, 'inspector.history'))}</span>
          ${totalHistory > 0 ? `<span class="pill pill-sm pill-neutral">${totalHistory}</span>` : ''}
        </div>
        ${history.length === 0
          ? `<div style="font-size:12.5px;color:var(--ink-subtle);">${escapeHtml(t(lang, 'inspector.noHistory'))}</div>`
          : `
            <div class="inspector-history-list">
              ${history.map((h) => {
                const dur = formatDurationMs(lang, h.duration_ms || 0);
                const sched = Number(h.scheduled_days || 0);
                let schedStr;
                if (!Number.isFinite(sched) || sched <= 0) {
                  schedStr = pick(lang, '当日步进', 'same day');
                } else if (sched < 1) {
                  const sub = formatIntervalSecs(lang, Math.round(sched * 86400));
                  schedStr = pick(lang, `间隔 ${sub}`, `${sub} int`);
                } else if (sched >= 365) {
                  const yrs = Math.round((sched / 365) * 10) / 10;
                  schedStr = pick(lang, `间隔 ${yrs}年`, `${yrs}y int`);
                } else {
                  const days = sched >= 10 ? Math.round(sched) : Math.round(sched * 10) / 10;
                  schedStr = pick(lang, `间隔 ${days}天`, `${days}d int`);
                }
                return `
                  <div class="inspector-history-item">
                    <div class="inspector-history-meta">
                      <span class="inspector-history-date">${escapeHtml(formatHistoryDate(h))}</span>
                      <span class="inspector-history-sub">${escapeHtml(`${dur} · ${schedStr}`)}</span>
                    </div>
                    <span class="pill pill-sm ${ratingTone(h.rating)}">${escapeHtml(ratingLabel(h.rating, lang))}</span>
                  </div>
                `;
              }).join('')}
            </div>
            ${totalHistory > history.length ? `
              <button type="button" class="btn btn-ghost btn-sm btn-block" data-insp-more-history="${escapeAttr(card.card_uid)}" data-history-offset="${history.length}">
                ${escapeHtml(t(lang, 'inspector.loadMoreHistory', { shown: history.length, total: totalHistory }))}
              </button>
            ` : ''}
          `
        }
      </section>
    </div>
  `;

  const html = previewSide === 'back' ? (card.back_html || '') : (card.front_html || '');
  const audio = previewSide === 'back' ? (card.back_audio || []) : (card.front_audio || []);
  const surfaceEl = paneEl.querySelector('#inspector-card-surface');
  renderCardInto(surfaceEl, {
    html,
    css: card.css || '',
    audio,
    lang,
    side: previewSide,
  });

  const bodyEl = paneEl.querySelector('.inspector-body');
  if (bodyEl && prevScroll > 0) {
    bodyEl.scrollTop = prevScroll;
  }
}

function renderDeckInspector(paneEl, deck, lang) {
  lastInspectedCardUid = '';
  const color = deckColorVar(deck.full_path);
  const revDone = Number(deck.reviewed_today || 0);
  const revLim = Math.max(1, Number(deck.review_limit ?? 200));
  const revPct = Math.min(100, Math.round((revDone / revLim) * 100));

  const newDone = Number(deck.new_today || 0);
  const newLim = Math.max(1, Number(deck.new_limit ?? 20));
  const newPct = Math.min(100, Math.round((newDone / newLim) * 100));

  paneEl.innerHTML = `
    <div class="inspector-header">
      <span class="inspector-title">${escapeHtml(t(lang, 'inspector.deckSummary'))}</span>
      <button type="button" class="btn btn-ghost btn-icon btn-sm" data-inspector-close aria-label="${escapeAttr(t(lang, 'common.close'))}">${icon('x', 15)}</button>
    </div>
    <div class="inspector-body">
      <section class="inspector-section">
        <div style="display:flex;align-items:flex-start;gap:10px;">
          <span class="deck-dot" style="--deck-color:${color}"></span>
          <div style="min-width:0;flex:1;">
            <div style="font-size:15px;font-weight:650;color:var(--ink);">${escapeHtml(deck.name || deck.full_path)}</div>
            <div style="font-size:12px;color:var(--ink-subtle);margin-top:2px;">${escapeHtml(formatDeckPath(deck.full_path))}</div>
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <span class="pill pill-sm pill-due">${escapeHtml(t(lang, 'decks.due'))} ${Number(deck.due_count || 0)}</span>
          <span class="pill pill-sm pill-new">${escapeHtml(t(lang, 'decks.new'))} ${Number(deck.new_count || 0)}</span>
          <span class="pill pill-sm pill-neutral">${escapeHtml(t(lang, 'decks.totalCards', { count: Number(deck.total_count || 0) }))}</span>
        </div>
        <button type="button" class="btn btn-primary btn-block" data-insp-study-deck="${escapeAttr(deck.full_path)}">
          <span>${escapeHtml(t(lang, 'decks.startReview'))}</span>
          ${icon('arrowRight', 15)}
        </button>
      </section>

      <section class="inspector-section">
        <span class="inspector-section-title">${escapeHtml(t(lang, 'inspector.dailyProgress'))}</span>
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div style="display:flex;flex-direction:column;gap:5px;">
            <div style="display:flex;justify-content:space-between;font-size:12px;">
              <span style="color:var(--ink-muted);">${escapeHtml(t(lang, 'decks.reviewLimit'))}</span>
              <span class="tabular" style="font-weight:600;">${revDone} / ${deck.review_limit ?? 200}</span>
            </div>
            <div class="deck-progress-track">
              <div class="deck-progress-fill" style="width:${revPct}%;--deck-color:var(--accent)"></div>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:5px;">
            <div style="display:flex;justify-content:space-between;font-size:12px;">
              <span style="color:var(--ink-muted);">${escapeHtml(t(lang, 'decks.newLimit'))}</span>
              <span class="tabular" style="font-weight:600;">${newDone} / ${deck.new_limit ?? 20}</span>
            </div>
            <div class="deck-progress-track">
              <div class="deck-progress-fill" style="width:${newPct}%;--deck-color:var(--info)"></div>
            </div>
          </div>
        </div>
      </section>

      <section class="inspector-section">
        <span class="inspector-section-title">${escapeHtml(pick(lang, '快捷操作', 'Quick Actions'))}</span>
        <div style="display:flex;flex-direction:column;gap:6px;">
          <button type="button" class="btn btn-soft btn-sm btn-block" style="justify-content:flex-start;" data-insp-custom-deck="${escapeAttr(deck.full_path)}">
            ${icon('zap', 14)}
            <span>${escapeHtml(t(lang, 'decks.customStudy'))}</span>
          </button>
          <button type="button" class="btn btn-secondary btn-sm btn-block" style="justify-content:flex-start;" data-insp-limits-deck="${escapeAttr(deck.uid)}">
            ${icon('sliders', 14)}
            <span>${escapeHtml(t(lang, 'decks.limits'))}</span>
          </button>
          <button type="button" class="btn btn-secondary btn-sm btn-block" style="justify-content:flex-start;" data-insp-rename-deck="${escapeAttr(deck.uid)}">
            ${icon('edit', 14)}
            <span>${escapeHtml(t(lang, 'decks.rename'))}</span>
          </button>
          <button type="button" class="btn btn-secondary btn-sm btn-block" style="justify-content:flex-start;" data-insp-browse-deck="${escapeAttr(deck.full_path)}">
            ${icon('browser', 14)}
            <span>${escapeHtml(pick(lang, '在浏览器中查看卡片', 'Browse cards in deck'))}</span>
          </button>
          <button type="button" class="btn btn-secondary btn-sm btn-block" style="justify-content:flex-start;" data-insp-export-deck="${escapeAttr(deck.full_path)}">
            ${icon('download', 14)}
            <span>${escapeHtml(t(lang, 'decks.exportApkg'))}</span>
          </button>
        </div>
      </section>
    </div>
  `;
}

/**
 * Render context-aware Inspector into `#inspector-pane`.
 */
export function renderInspectorView(paneEl, state, actions) {
  currentActions = actions;
  wireInspectorEvents(paneEl);

  const lang = state.lang;
  const decks = state.vault?.decks || [];

  if (state.route === 'browser' && state.browser.activeCardUid) {
    const detail = state.browser.cardDetail;
    const loading = Boolean(state.browser.detailLoading);
    const sig = `browser-card|${lang}|${previewSide}|${state.browser.activeCardUid}|${loading}|${detail?.card_uid || ''}|${detail?.revision || ''}|${detail?.suspended}|${detail?.buried}|${detail?.reps}|${detail?.lapses}|${detail?.stability}|${detail?.due_at_ms}|${(detail?.front_html || '').length}|${(detail?.back_html || '').length}|${(detail?.history || []).length}|${detail?.total_history || 0}`;
    if (sig === lastRenderSig && lastDetail === detail && paneEl.children.length > 0) return;
    lastDetail = detail;
    lastRenderSig = sig;
    renderCardInspector(paneEl, detail, loading, lang);
    return;
  }

  if (state.route === 'review' && state.vault?.active_card) {
    const ac = state.vault.active_card;
    const sig = `review-card|${lang}|${previewSide}|${ac.card_uid}|${ac.revision || ''}|${ac.suspended}|${ac.buried}|${ac.reps}|${ac.lapses}|${ac.stability}`;
    if (sig === lastRenderSig) return;
    lastRenderSig = sig;
    renderCardInspector(paneEl, ac, false, lang);
    return;
  }

  const deck = decks.find((d) => d.full_path === state.selectedDeckPath) || decks[0] || null;
  if (deck) {
    const sig = `deck|${lang}|${deck.uid}|${deck.full_path}|${deck.due_count}|${deck.new_count}|${deck.reviewed_today}|${deck.new_today}|${deck.new_limit}|${deck.review_limit}|${deck.total_count}`;
    if (sig === lastRenderSig) return;
    lastRenderSig = sig;
    renderDeckInspector(paneEl, deck, lang);
    return;
  }

  const emptySig = `empty|${lang}`;
  if (emptySig === lastRenderSig) return;
  lastRenderSig = emptySig;
  paneEl.innerHTML = `
    <div class="inspector-header">
      <span class="inspector-title">${escapeHtml(t(lang, 'inspector.title'))}</span>
      <button type="button" class="btn btn-ghost btn-icon btn-sm" data-inspector-close aria-label="${escapeAttr(t(lang, 'common.close'))}">${icon('x', 15)}</button>
    </div>
    <div class="inspector-body" style="justify-content:center;align-items:center;text-align:center;color:var(--ink-subtle);font-size:13px;">
      ${escapeHtml(t(lang, 'inspector.emptyHint'))}
    </div>
  `;
}
