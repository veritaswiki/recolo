/**
 * Recolo Interactive Statistics Studio
 * Sub-tabs:
 *  - Overview: Streak, Today KPIs, Study Trend & Due Forecast
 *  - Calendar: Monthly Calendar (with monthly summary stats) + 365-day Heatmap (scroll preserved)
 *  - Performance: 6-Window True Retention Matrix + 24h Hourly Activity/Retention + Answer Buttons
 *  - Cards: 5-Key Maturity Donut (sum == total_cards) + 7-State Breakdown + 4 FSRS-7 Memory Histograms
 */

import { store } from '../store.js';
import { t, pick, formatDeckPath, formatDurationMs } from '../i18n.js';
import { icon } from '../icons.js';
import {
  renderBarChartSvg,
  renderDonutSvg,
  renderHeatmapHtml,
  renderCalendarHtml,
  bindTooltips,
} from '../charts.js';
import { escapeHtml, escapeAttr } from './shell.js';

let wiredContainer = null;
let currentActions = null;
let hourlyMode = 'reviews'; // 'reviews' | 'retention'
let lastRenderSig = '';

const MONTH_NAMES_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const INTERVAL_BINS_ZH = ['<1天', '1-3天', '3-7天', '7-14天', '14-21天', '21-30天', '30-90天', '90天+'];
const INTERVAL_BINS_EN = ['<1d', '1-3d', '3-7d', '7-14d', '14-21d', '21-30d', '30-90d', '90d+'];
const DIFF_BINS = ['1-2', '2-3', '3-4', '4-5', '5-6', '6-7', '7-8', '8-9', '9-10', '10'];
const RET_BINS = ['0-10%', '10-20%', '20-30%', '30-40%', '40-50%', '50-60%', '60-70%', '70-80%', '80-90%', '90-100%'];

function shortDateLabel(iso) {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? `${Number(m[1])}/${Number(m[2])}` : String(iso || '');
}

function hideFloatingTooltip() {
  if (typeof document === 'undefined') return;
  const tip = document.getElementById('tooltip-root');
  if (tip) tip.hidden = true;
}

function wireStatsEvents(containerEl) {
  if (wiredContainer === containerEl) return;
  wiredContainer = containerEl;
  bindTooltips(containerEl);

  containerEl.addEventListener('change', (ev) => {
    const target = ev.target;
    if (target instanceof HTMLSelectElement && target.id === 'stats-deck-scope' && currentActions) {
      const deckPrefix = target.value;
      store.set((prev) => ({
        selectedDeckPath: deckPrefix,
        stats: { ...prev.stats, deckPrefix },
      }));
      currentActions.loadStats({ deckPrefix });
    }
  });

  containerEl.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target || !currentActions) return;
    const state = store.get();
    const st = state.stats;

    const tabBtn = target.closest('[data-stats-tab]');
    if (tabBtn) {
      const tab = tabBtn.getAttribute('data-stats-tab');
      if (tab) {
        hideFloatingTooltip();
        store.set((prev) => ({ stats: { ...prev.stats, tab } }));
      }
      return;
    }

    if (target.closest('#btn-stats-refresh') || target.closest('[data-action="stats-retry"]')) {
      currentActions.loadStats();
      return;
    }

    const periodBtn = target.closest('[data-stats-period]');
    if (periodBtn) {
      const periodDays = Number(periodBtn.getAttribute('data-stats-period'));
      store.set((prev) => ({ stats: { ...prev.stats, periodDays } }));
      currentActions.loadStats({ periodDays });
      return;
    }

    const metricBtn = target.closest('[data-stats-metric]');
    if (metricBtn) {
      const metric = metricBtn.getAttribute('data-stats-metric');
      if (metric) {
        store.set((prev) => ({ stats: { ...prev.stats, metric } }));
      }
      return;
    }

    const forecastBtn = target.closest('[data-stats-forecast]');
    if (forecastBtn) {
      const forecastDays = Number(forecastBtn.getAttribute('data-stats-forecast')) || 14;
      store.set((prev) => ({ stats: { ...prev.stats, forecastDays } }));
      return;
    }

    const hourlyBtn = target.closest('[data-hourly-mode]');
    if (hourlyBtn) {
      const next = hourlyBtn.getAttribute('data-hourly-mode');
      if (next === 'reviews' || next === 'retention') {
        hourlyMode = next;
        lastRenderSig = '';
        renderStatisticsView(containerEl, store.get(), currentActions);
      }
      return;
    }

    const calNav = target.closest('[data-cal-nav]');
    if (calNav) {
      const dir = calNav.getAttribute('data-cal-nav');
      let y = st.calYear;
      let m = st.calMonth;
      if (dir === 'today') {
        const now = new Date();
        y = now.getFullYear();
        m = now.getMonth() + 1;
      } else if (dir === 'prev') {
        m -= 1;
        if (m < 1) { m = 12; y -= 1; }
      } else if (dir === 'next') {
        m += 1;
        if (m > 12) { m = 1; y += 1; }
      }
      store.set((prev) => ({ stats: { ...prev.stats, calYear: y, calMonth: m } }));
      currentActions.loadStats({ calYear: y, calMonth: m });
      return;
    }

    const dayBtn = target.closest('[data-select-day]');
    if (dayBtn) {
      const iso = dayBtn.getAttribute('data-select-day') || '';
      if (iso) {
        const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(iso);
        const patch = { selectedDayIso: iso };
        if (m) {
          patch.calYear = Number(m[1]);
          patch.calMonth = Number(m[2]);
        }
        store.set((prev) => ({ stats: { ...prev.stats, ...patch } }));
        currentActions.loadStats(patch);
      }
      return;
    }

    const browseStateBtn = target.closest('[data-browse-maturity]');
    if (browseStateBtn) {
      const filterState = browseStateBtn.getAttribute('data-browse-maturity') || 'all';
      const dslQuery = browseStateBtn.getAttribute('data-browse-dsl') || '';
      store.set((prev) => ({
        browser: {
          ...prev.browser,
          state: filterState,
          query: dslQuery,
          deckPrefix: st.deckPrefix || '',
          offset: 0,
          selectedIds: new Set(),
        },
      }));
      currentActions.navigate('browser');
    }
  });
}

function renderLoadingSkeleton() {
  return `
    <div class="skeleton" style="height:98px;border-radius:var(--r-xl);"></div>
    <div class="stats-kpi-grid">
      <div class="skeleton" style="height:88px;border-radius:var(--r-lg);"></div>
      <div class="skeleton" style="height:88px;border-radius:var(--r-lg);"></div>
      <div class="skeleton" style="height:88px;border-radius:var(--r-lg);"></div>
      <div class="skeleton" style="height:88px;border-radius:var(--r-lg);"></div>
    </div>
    <div class="stats-grid-2">
      <div class="skeleton" style="height:260px;border-radius:var(--r-lg);"></div>
      <div class="skeleton" style="height:260px;border-radius:var(--r-lg);"></div>
    </div>
  `;
}

function renderOverviewTab(data, st, lang) {
  const today = data.today || { reviews: 0, cards: 0, total_ms: 0, avg_ms: 0 };
  const streak = Number(data.streak_days || 0);
  const scopeLabel = st.deckPrefix ? formatDeckPath(st.deckPrefix) : t(lang, 'nav.allDecks');

  const metricKeyMap = {
    reviews: 'reviews',
    time: 'total_ms',
    new: 'new_cards',
    added: 'added_notes',
  };
  const activeKey = metricKeyMap[st.metric] || 'reviews';
  const dailyPoints = (Array.isArray(data.daily) ? data.daily : []).map((d) => ({
    ...d,
    shortLabel: shortDateLabel(d.day_iso),
    minutes: Math.round((Number(d.total_ms || 0) / 60000) * 10) / 10,
  }));

  const trendChart = renderBarChartSvg({
    points: dailyPoints,
    valueKey: st.metric === 'time' ? 'minutes' : activeKey,
    labelKey: 'shortLabel',
    formatValue: (v) => (st.metric === 'time' ? `${Math.round(v)}${lang === 'en' ? 'm' : '分'}` : String(Math.round(v))),
    formatTooltip: (pt, val) => {
      if (st.metric === 'time') {
        return `${pt.day_iso}\n${formatDurationMs(lang, pt.total_ms || 0)}`;
      }
      return `${pt.day_iso}\n${t(lang, `stats.metric.${st.metric}`)}: ${Math.round(val)}`;
    },
    accentVar: st.metric === 'new' ? '--info' : (st.metric === 'added' ? '--ok' : '--accent'),
    emptyLabel: t(lang, 'stats.noData'),
  });

  const forecastAll = Array.isArray(data.forecast) ? data.forecast : [];
  const forecastSlice = forecastAll.slice(0, st.forecastDays || 14).map((f) => ({
    ...f,
    shortLabel: f.day_offset === 0 ? pick(lang, '今天', 'Today') : `+${f.day_offset}d`,
  }));

  const forecastChart = renderBarChartSvg({
    points: forecastSlice,
    valueKey: 'count',
    labelKey: 'shortLabel',
    formatValue: (v) => String(Math.round(v)),
    formatTooltip: (pt, val) => `${pt.day_iso || pt.shortLabel}\n${pick(lang, `${Math.round(val)} 张到期`, `${Math.round(val)} due`)}`,
    accentVar: '--info',
    emptyLabel: pick(lang, '未来暂无计划到期卡片', 'No upcoming scheduled cards'),
  });

  return `
    <section class="stats-hero">
      <div class="stats-hero-left">
        <div style="font-size:12.5px;color:var(--ink-muted);display:flex;align-items:center;gap:8px;">
          <span>${escapeHtml(scopeLabel)}</span>
          <span style="opacity:0.45;">·</span>
          <span class="tabular">${escapeHtml(data.day_iso || '')}</span>
        </div>
        <h2 style="font-size:21px;font-weight:680;">${escapeHtml(pick(lang, `今日已完成 ${today.reviews} 次复习`, `${today.reviews} reviews completed today`))}</h2>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span class="stats-streak-pill">
          ${icon('flame', 15)}
          <span>${escapeHtml(t(lang, 'stats.streak', { days: streak }))}</span>
        </span>
        <span class="pill pill-warn">${escapeHtml(t(lang, 'stats.overdueCount', { count: Number(data.overdue_count || 0) }))}</span>
        <span class="pill pill-info">${escapeHtml(t(lang, 'stats.tomorrowCount', { count: Number(data.tomorrow_count || 0) }))}</span>
      </div>
    </section>

    <div class="stats-kpi-grid">
      <div class="stats-kpi-card">
        <span class="stats-kpi-label">${escapeHtml(t(lang, 'stats.todayReviews'))}</span>
        <span class="stats-kpi-value">${Number(today.reviews || 0)}</span>
        <span class="stats-kpi-sub">${escapeHtml(pick(lang, '含重学与复习', 'Total answers'))}</span>
      </div>
      <div class="stats-kpi-card">
        <span class="stats-kpi-label">${escapeHtml(t(lang, 'stats.todayCards'))}</span>
        <span class="stats-kpi-value">${Number(today.cards || 0)}</span>
        <span class="stats-kpi-sub">${escapeHtml(pick(lang, '去重卡片数', 'Unique cards'))}</span>
      </div>
      <div class="stats-kpi-card">
        <span class="stats-kpi-label">${escapeHtml(t(lang, 'stats.todayTime'))}</span>
        <span class="stats-kpi-value">${escapeHtml(formatDurationMs(lang, today.total_ms || 0))}</span>
        <span class="stats-kpi-sub">${escapeHtml(pick(lang, '有效专注时长', 'Active focus time'))}</span>
      </div>
      <div class="stats-kpi-card">
        <span class="stats-kpi-label">${escapeHtml(t(lang, 'stats.avgPace'))}</span>
        <span class="stats-kpi-value">${escapeHtml(formatDurationMs(lang, today.avg_ms || 0))}</span>
        <span class="stats-kpi-sub">${escapeHtml(pick(lang, '平均响应速度', 'Mean response time'))}</span>
      </div>
    </div>

    <div class="stats-grid-2">
      <section class="stats-panel">
        <div class="stats-panel-header">
          <div>
            <div class="stats-panel-title">${escapeHtml(t(lang, 'stats.studyTrend'))}</div>
          </div>
          <div class="stats-panel-controls">
            <div class="segmented">
              ${[7, 30, 90, 365, 0].map((p) => `
                <button type="button" class="segmented-item${st.periodDays === p ? ' is-active' : ''}" data-stats-period="${p}" style="height:24px;padding:0 8px;font-size:11.5px;">
                  ${escapeHtml(t(lang, `stats.period.${p}`))}
                </button>
              `).join('')}
            </div>
            <div class="segmented">
              ${['reviews', 'time', 'new', 'added'].map((m) => `
                <button type="button" class="segmented-item${st.metric === m ? ' is-active' : ''}" data-stats-metric="${m}" style="height:24px;padding:0 8px;font-size:11.5px;">
                  ${escapeHtml(t(lang, `stats.metric.${m}`))}
                </button>
              `).join('')}
            </div>
          </div>
        </div>
        ${trendChart}
      </section>

      <section class="stats-panel">
        <div class="stats-panel-header">
          <div>
            <div class="stats-panel-title">${escapeHtml(t(lang, 'stats.dueForecast'))}</div>
            <div class="stats-panel-sub">${escapeHtml(t(lang, 'stats.overdueCount', { count: Number(data.overdue_count || 0) }))} · ${escapeHtml(t(lang, 'stats.tomorrowCount', { count: Number(data.tomorrow_count || 0) }))}</div>
          </div>
          <div class="stats-panel-controls">
            <div class="segmented">
              ${[14, 30, 90].map((fd) => `
                <button type="button" class="segmented-item${st.forecastDays === fd ? ' is-active' : ''}" data-stats-forecast="${fd}" style="height:24px;padding:0 9px;font-size:11.5px;">
                  ${escapeHtml(t(lang, `stats.forecast.${fd}`))}
                </button>
              `).join('')}
            </div>
          </div>
        </div>
        ${forecastChart}
      </section>
    </div>
  `;
}

function renderCalendarTab(data, st, lang) {
  const dailyMap = new Map();
  for (const d of Array.isArray(data.year_activity) ? data.year_activity : []) {
    if (d?.day_iso) dailyMap.set(d.day_iso, d);
  }
  for (const d of Array.isArray(data.daily) ? data.daily : []) {
    if (d?.day_iso) dailyMap.set(d.day_iso, { ...(dailyMap.get(d.day_iso) || {}), ...d });
  }
  if (Array.isArray(data.calendar_month?.cells)) {
    for (const c of data.calendar_month.cells) {
      if (c?.day_iso) dailyMap.set(c.day_iso, { ...(dailyMap.get(c.day_iso) || {}), ...c });
    }
  }

  const selectedIso = st.selectedDayIso || data.selected_day?.day_iso || data.day_iso || '';
  const sel = data.selected_day && data.selected_day.day_iso === selectedIso
    ? data.selected_day
    : (dailyMap.get(selectedIso) || { day_iso: selectedIso, reviews: 0, cards: 0, total_ms: 0, again: 0, hard: 0, good: 0, easy: 0, new_cards: 0 });

  const monthTitle = lang === 'en'
    ? `${MONTH_NAMES_EN[(st.calMonth - 1 + 12) % 12]} ${st.calYear}`
    : `${st.calYear}年 ${st.calMonth}月`;

  const cm = data.calendar_month || null;
  const monthSummary = cm
    ? pick(
        lang,
        `本月活跃 ${cm.active_days || 0} 天 · ${cm.total_reviews || 0} 次复习 · ${formatDurationMs(lang, cm.total_ms || 0)}`,
        `${cm.active_days || 0} active days · ${cm.total_reviews || 0} reviews · ${formatDurationMs(lang, cm.total_ms || 0)}`
      )
    : '';

  const calendarHtml = renderCalendarHtml({
    year: st.calYear,
    month: st.calMonth,
    dailyMap,
    selectedDayIso: selectedIso,
    lang,
    onSelectAttr: 'data-select-day',
  });

  const heatmapHtml = renderHeatmapHtml({
    days: data.year_activity || [],
    lang,
    selectedDayIso: selectedIso,
    onSelectAttr: 'data-select-day',
  });

  return `
    <section class="stats-panel">
      <div class="stats-panel-header">
        <div>
          <div class="stats-panel-title">${escapeHtml(t(lang, 'stats.monthlyCalendar'))}</div>
          <div class="stats-panel-sub">${escapeHtml(monthTitle)}${monthSummary ? ` · ${escapeHtml(monthSummary)}` : ''}</div>
        </div>
        <div class="stats-panel-controls">
          <button type="button" class="btn btn-secondary btn-icon btn-sm" data-cal-nav="prev" aria-label="Previous month">${icon('chevronLeft', 15)}</button>
          <button type="button" class="btn btn-secondary btn-sm" data-cal-nav="today">${escapeHtml(t(lang, 'stats.todayBtn'))}</button>
          <button type="button" class="btn btn-secondary btn-icon btn-sm" data-cal-nav="next" aria-label="Next month">${icon('chevronRight', 15)}</button>
        </div>
      </div>

      ${calendarHtml}

      <div class="calendar-detail-bar">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <strong class="tabular">${escapeHtml(sel.day_iso || selectedIso || '—')}</strong>
          <span class="pill pill-sm pill-accent">${escapeHtml(t(lang, 'stats.reviewsCount', { count: Number(sel.reviews || 0) }))}</span>
          <span class="pill pill-sm pill-neutral">${escapeHtml(formatDurationMs(lang, sel.total_ms || 0))}</span>
          ${Number(sel.new_cards || 0) > 0 ? `<span class="pill pill-sm pill-new">${escapeHtml(t(lang, 'decks.new'))} ${sel.new_cards}</span>` : ''}
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="pill pill-sm pill-danger">${escapeHtml(t(lang, 'review.rating.1'))} ${Number(sel.again || 0)}</span>
          <span class="pill pill-sm pill-warn">${escapeHtml(t(lang, 'review.rating.2'))} ${Number(sel.hard || 0)}</span>
          <span class="pill pill-sm pill-ok">${escapeHtml(t(lang, 'review.rating.3'))} ${Number(sel.good || 0)}</span>
          <span class="pill pill-sm pill-info">${escapeHtml(t(lang, 'review.rating.4'))} ${Number(sel.easy || 0)}</span>
        </div>
      </div>
    </section>

    <section class="stats-panel">
      <div class="stats-panel-header">
        <div class="stats-panel-title">${escapeHtml(t(lang, 'stats.yearHeatmap'))}</div>
      </div>
      ${heatmapHtml}
    </section>
  `;
}

function formatRetentionCellHtml(cell) {
  if (!cell || !cell.total || cell.pct === null || cell.pct === undefined) {
    return `<span style="color:var(--ink-subtle);">—</span>`;
  }
  return `<strong>${Number(cell.pct).toFixed(1)}%</strong><span class="retention-sub">${cell.passed}/${cell.total}</span>`;
}

function renderTrueRetentionSection(data, lang) {
  const rows = Array.isArray(data.true_retention) ? data.true_retention : [];
  if (rows.length === 0) return '';
  const targetPct = Number(data.desired_retention_pct || 90);
  const windowLabels = {
    today: pick(lang, '今天', 'Today'),
    yesterday: pick(lang, '昨天', 'Yesterday'),
    last_7d: pick(lang, '过去 7 天', 'Last 7 days'),
    last_30d: pick(lang, '过去 30 天', 'Last 30 days'),
    last_365d: pick(lang, '过去 1 年', 'Last 365 days'),
    all_time: pick(lang, '历史累计', 'All time'),
  };

  return `
    <section class="stats-panel">
      <div class="stats-panel-header">
        <div>
          <div class="stats-panel-title">${escapeHtml(t(lang, 'stats.trueRetention'))}</div>
          <div class="stats-panel-sub">${escapeHtml(pick(lang, '仅统计已掌握卡片每日首次作答（不含同日重学步进）', 'First daily answer on existing review cards (excludes same-day learning steps)'))}</div>
        </div>
        <span class="pill pill-sm pill-accent">${escapeHtml(pick(lang, `目标 ${targetPct}%`, `Target ${targetPct}%`))}</span>
      </div>
      <div class="retention-matrix-wrap">
        <table class="retention-matrix-table">
          <thead>
            <tr>
              <th>${escapeHtml(pick(lang, '时间窗口', 'Window'))}</th>
              <th>${escapeHtml(pick(lang, '短间隔 (<21天)', 'Young (<21d)'))}</th>
              <th>${escapeHtml(pick(lang, '长间隔 (≥21天)', 'Mature (≥21d)'))}</th>
              <th>${escapeHtml(pick(lang, '综合保持率', 'Overall'))}</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((w) => `
              <tr>
                <td>${escapeHtml(windowLabels[w.key] || w.key)}</td>
                <td>${formatRetentionCellHtml(w.short_gap)}</td>
                <td>${formatRetentionCellHtml(w.long_gap)}</td>
                <td>${formatRetentionCellHtml(w.all)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderPerformanceTab(data, lang) {
  const hoursRaw = Array.isArray(data.hours) ? data.hours : [];
  const hourMap = new Map(hoursRaw.map((h) => [Number(h.hour), h]));
  const hours24 = Array.from({ length: 24 }, (_, h) => {
    const item = hourMap.get(h) || { hour: h, reviews: 0, retention_pct: 0 };
    return {
      hour: h,
      label: `${h < 10 ? '0' : ''}${h}:00`,
      shortLabel: `${h}h`,
      reviews: Number(item.reviews || 0),
      retention_pct: Math.round(Number(item.retention_pct || 0)),
    };
  });

  const hourlyChart = renderBarChartSvg({
    points: hours24,
    valueKey: hourlyMode === 'retention' ? 'retention_pct' : 'reviews',
    labelKey: 'shortLabel',
    formatValue: (v) => (hourlyMode === 'retention' ? `${Math.round(v)}%` : String(Math.round(v))),
    formatTooltip: (pt) =>
      `${pt.label}\n${pick(lang, `${pt.reviews} 次复习 · 保持率 ${pt.retention_pct}%`, `${pt.reviews} reviews · ${pt.retention_pct}% retention`)}`,
    accentVar: hourlyMode === 'retention' ? '--ok' : '--accent',
    emptyLabel: t(lang, 'stats.noData'),
  });

  const btn = data.buttons || { again: 0, hard: 0, good: 0, easy: 0 };
  const totalBtns = Math.max(0, Number(btn.again || 0) + Number(btn.hard || 0) + Number(btn.good || 0) + Number(btn.easy || 0));
  const pct = (n) => (totalBtns > 0 ? Math.round((Number(n || 0) / totalBtns) * 1000) / 10 : 0);

  const distRows = [
    { key: 'again', cls: 'seg-again', color: 'var(--danger)', label: t(lang, 'review.rating.1'), val: Number(btn.again || 0) },
    { key: 'hard', cls: 'seg-hard', color: 'var(--warn)', label: t(lang, 'review.rating.2'), val: Number(btn.hard || 0) },
    { key: 'good', cls: 'seg-good', color: 'var(--ok)', label: t(lang, 'review.rating.3'), val: Number(btn.good || 0) },
    { key: 'easy', cls: 'seg-easy', color: 'var(--info)', label: t(lang, 'review.rating.4'), val: Number(btn.easy || 0) },
  ];

  return `
    ${renderTrueRetentionSection(data, lang)}

    <section class="stats-panel">
      <div class="stats-panel-header">
        <div class="stats-panel-title">${escapeHtml(t(lang, 'stats.hourlyPerformance'))}</div>
        <div class="segmented">
          <button type="button" class="segmented-item${hourlyMode === 'reviews' ? ' is-active' : ''}" data-hourly-mode="reviews" style="height:24px;padding:0 10px;font-size:11.5px;">
            ${escapeHtml(t(lang, 'stats.metric.reviews'))}
          </button>
          <button type="button" class="segmented-item${hourlyMode === 'retention' ? ' is-active' : ''}" data-hourly-mode="retention" style="height:24px;padding:0 10px;font-size:11.5px;">
            ${escapeHtml(pick(lang, '保持率 %', 'Retention %'))}
          </button>
        </div>
      </div>
      ${hourlyChart}
    </section>

    <section class="stats-panel">
      <div class="stats-panel-header">
        <div class="stats-panel-title">${escapeHtml(t(lang, 'stats.answerButtons'))}</div>
        <span class="pill pill-sm pill-neutral">${escapeHtml(t(lang, 'stats.reviewsCount', { count: totalBtns }))}</span>
      </div>
      ${totalBtns === 0
        ? `<div class="chart-empty">${escapeHtml(t(lang, 'stats.noData'))}</div>`
        : `
          <div class="answer-dist-bar">
            ${distRows.filter((r) => r.val > 0).map((r) => `
              <div class="answer-dist-seg ${r.cls}" style="width:${pct(r.val)}%" data-tip="${escapeAttr(`${r.label}\n${r.val} (${pct(r.val)}%)`)}"></div>
            `).join('')}
          </div>
          <div class="answer-dist-legend">
            ${distRows.map((r) => `
              <div class="answer-dist-item">
                <span class="answer-dist-label">
                  <span class="donut-swatch" style="background:${r.color}"></span>
                  <span>${escapeHtml(r.label)}</span>
                </span>
                <span class="answer-dist-val">${r.val} <span style="font-size:12px;font-weight:500;color:var(--ink-subtle);">(${pct(r.val)}%)</span></span>
              </div>
            `).join('')}
          </div>
        `
      }
    </section>
  `;
}

function renderFsrsHistogramsHtml(hist, lang) {
  if (!hist) return '';
  const ivlBins = lang === 'en' ? INTERVAL_BINS_EN : INTERVAL_BINS_ZH;
  const toPoints = (counts, labels) =>
    labels.map((lbl, idx) => ({ label: lbl, count: Number(counts?.[idx] || 0) }));

  const ivlChart = renderBarChartSvg({
    points: toPoints(hist.intervals, ivlBins),
    valueKey: 'count',
    labelKey: 'label',
    accentVar: '--info',
    emptyLabel: t(lang, 'stats.noData'),
  });
  const stabChart = renderBarChartSvg({
    points: toPoints(hist.stability, ivlBins),
    valueKey: 'count',
    labelKey: 'label',
    accentVar: '--ok',
    emptyLabel: t(lang, 'stats.noData'),
  });
  const diffChart = renderBarChartSvg({
    points: toPoints(hist.difficulty, DIFF_BINS),
    valueKey: 'count',
    labelKey: 'label',
    accentVar: '--warn',
    emptyLabel: t(lang, 'stats.noData'),
  });
  const retChart = renderBarChartSvg({
    points: toPoints(hist.retrievability, RET_BINS),
    valueKey: 'count',
    labelKey: 'label',
    accentVar: '--accent',
    emptyLabel: t(lang, 'stats.noData'),
  });

  return `
    <div class="stats-grid-2">
      <section class="stats-panel">
        <div class="stats-panel-header">
          <div class="stats-panel-title">${escapeHtml(t(lang, 'stats.hist.intervals'))}</div>
          <span class="pill pill-sm pill-info">${escapeHtml(pick(lang, `均值 ${hist.mean_interval_days || 0}天`, `Mean ${hist.mean_interval_days || 0}d`))}</span>
        </div>
        ${ivlChart}
      </section>
      <section class="stats-panel">
        <div class="stats-panel-header">
          <div class="stats-panel-title">${escapeHtml(t(lang, 'stats.hist.stability'))}</div>
          <span class="pill pill-sm pill-ok">${escapeHtml(pick(lang, `均值 ${hist.mean_stability_days || 0}天`, `Mean ${hist.mean_stability_days || 0}d`))}</span>
        </div>
        ${stabChart}
      </section>
      <section class="stats-panel">
        <div class="stats-panel-header">
          <div class="stats-panel-title">${escapeHtml(t(lang, 'stats.hist.difficulty'))}</div>
          <span class="pill pill-sm pill-warn">${escapeHtml(pick(lang, `均值 D=${hist.mean_difficulty || 0}`, `Mean D=${hist.mean_difficulty || 0}`))}</span>
        </div>
        ${diffChart}
      </section>
      <section class="stats-panel">
        <div class="stats-panel-header">
          <div class="stats-panel-title">${escapeHtml(t(lang, 'stats.hist.retrievability'))}</div>
          <span class="pill pill-sm pill-accent">${escapeHtml(pick(lang, `均值 R=${hist.mean_retrievability_pct || 0}%`, `Mean R=${hist.mean_retrievability_pct || 0}%`))}</span>
        </div>
        ${retChart}
      </section>
    </div>
  `;
}

function renderCardsTab(data, lang) {
  const mat = data.maturity || { new_count: 0, learning: 0, young: 0, mature: 0, suspended: 0 };
  const s7 = data.states_7 || null;
  const total = Number(data.total_cards || 0);

  const segments = [
    { label: t(lang, 'stats.maturity.new'), value: Number(mat.new_count || 0), color: '--info', browse: 'new', dsl: '' },
    { label: t(lang, 'stats.maturity.learning'), value: Number(mat.learning || 0), color: '--warn', browse: 'learning', dsl: '' },
    { label: t(lang, 'stats.maturity.young'), value: Number(mat.young || 0), color: '--accent', browse: 'all', dsl: 'is:young' },
    { label: t(lang, 'stats.maturity.mature'), value: Number(mat.mature || 0), color: '--ok', browse: 'all', dsl: 'is:mature' },
    { label: t(lang, 'stats.maturity.suspended'), value: Number(mat.suspended || 0), color: '--ink-subtle', browse: 'suspended', dsl: '' },
  ];

  const donutHtml = renderDonutSvg({
    segments,
    centerValue: total,
    centerLabel: t(lang, 'stats.totalCards'),
  });

  const denom = Math.max(1, total);

  const s7Badges = s7
    ? `
      <div style="display:flex;flex-wrap:wrap;gap:6px;padding-top:4px;">
        <span class="pill pill-sm pill-info">${escapeHtml(pick(lang, `新卡 ${s7.new_count}`, `New ${s7.new_count}`))}</span>
        <span class="pill pill-sm pill-warn">${escapeHtml(pick(lang, `学习中 ${s7.learning}`, `Learning ${s7.learning}`))}</span>
        <span class="pill pill-sm pill-warn">${escapeHtml(pick(lang, `重学 ${s7.relearning}`, `Relearning ${s7.relearning}`))}</span>
        <span class="pill pill-sm pill-accent">${escapeHtml(pick(lang, `近期 ${s7.young}`, `Young ${s7.young}`))}</span>
        <span class="pill pill-sm pill-ok">${escapeHtml(pick(lang, `熟记 ${s7.mature}`, `Mature ${s7.mature}`))}</span>
        <span class="pill pill-sm pill-neutral">${escapeHtml(pick(lang, `已搁置 ${s7.buried}`, `Buried ${s7.buried}`))}</span>
        <span class="pill pill-sm pill-danger">${escapeHtml(pick(lang, `已暂停 ${s7.suspended}`, `Suspended ${s7.suspended}`))}</span>
      </div>
    `
    : '';

  return `
    <div class="stats-grid-2">
      <section class="stats-panel">
        <div class="stats-panel-header">
          <div class="stats-panel-title">${escapeHtml(t(lang, 'stats.cardMaturity'))}</div>
          <span class="pill pill-sm pill-neutral">${escapeHtml(t(lang, 'decks.totalCards', { count: total }))}</span>
        </div>
        ${donutHtml}
        ${s7Badges}
      </section>

      <section class="stats-panel">
        <div class="stats-panel-header">
          <div class="stats-panel-title">${escapeHtml(pick(lang, '成熟度明细', 'Maturity Breakdown'))}</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${segments.map((s) => {
            const share = Math.round((s.value / denom) * 1000) / 10;
            return `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border-radius:var(--r-sm);background:var(--bg-canvas);border:1px solid var(--border-subtle);">
                <span style="display:inline-flex;align-items:center;gap:9px;font-weight:560;">
                  <span class="donut-swatch" style="background:var(${s.color})"></span>
                  <span>${escapeHtml(s.label)}</span>
                </span>
                <div style="display:flex;align-items:center;gap:14px;">
                  <span class="tabular" style="font-weight:640;">${s.value}</span>
                  <span class="tabular" style="min-width:44px;text-align:right;font-size:12px;color:var(--ink-subtle);">${share}%</span>
                  <button type="button" class="btn btn-ghost btn-sm" data-browse-maturity="${s.browse}" data-browse-dsl="${escapeAttr(s.dsl)}">
                    <span>${escapeHtml(t(lang, 'nav.browser'))}</span>
                    ${icon('arrowRight', 13)}
                  </button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    </div>

    ${renderFsrsHistogramsHtml(data.histograms, lang)}
  `;
}

/**
 * Render Interactive Statistics Studio into `containerEl`.
 */
export function renderStatisticsView(containerEl, state, actions) {
  currentActions = actions;
  wireStatsEvents(containerEl);

  const lang = state.lang;
  const st = state.stats;
  const decks = state.vault?.decks || [];
  const sig = `${lang}|${st.tab}|${st.deckPrefix}|${st.periodDays}|${st.metric}|${st.forecastDays}|${st.calYear}|${st.calMonth}|${st.selectedDayIso}|${st.loading}|${Boolean(st.error)}|${hourlyMode}|${st.data ? `${st.data.day_iso}:${st.data.total_cards}:${st.data.today?.reviews}:${st.data.selected_day?.day_iso}:${st.data.selected_day?.reviews}:${(st.data.daily || []).length}:${st.data.calendar_month?.year}-${st.data.calendar_month?.month}` : 'null'}|${decks.length}`;
  if (sig === lastRenderSig && containerEl.querySelector('[data-stats-page="1"]')) return;
  lastRenderSig = sig;

  hideFloatingTooltip();
  const prevHeatmapScroll = containerEl.querySelector('.heatmap-wrap')?.scrollLeft || 0;

  const tabs = [
    { id: 'overview', icon: 'stats', label: t(lang, 'stats.tab.overview') },
    { id: 'calendar', icon: 'calendar', label: t(lang, 'stats.tab.calendar') },
    { id: 'performance', icon: 'clock', label: t(lang, 'stats.tab.performance') },
    { id: 'cards', icon: 'layers', label: t(lang, 'stats.tab.cards') },
  ];

  let bodyHtml = '';
  if (st.loading && !st.data) {
    bodyHtml = renderLoadingSkeleton();
  } else if (st.error && !st.loading && !st.data) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon">${icon('alert', 22)}</div>
        <h2 class="empty-state-title">${escapeHtml(pick(lang, '无法加载统计数据', 'Could not load statistics'))}</h2>
        <p class="empty-state-desc">${escapeHtml(st.error)}</p>
        <div class="empty-state-actions">
          <button type="button" class="btn btn-primary btn-pill" data-action="stats-retry">${escapeHtml(t(lang, 'common.retry'))}</button>
        </div>
      </div>
    `;
  } else if (!st.data) {
    bodyHtml = renderLoadingSkeleton();
  } else if (st.tab === 'calendar') {
    bodyHtml = renderCalendarTab(st.data, st, lang);
  } else if (st.tab === 'performance') {
    bodyHtml = renderPerformanceTab(st.data, lang);
  } else if (st.tab === 'cards') {
    bodyHtml = renderCardsTab(st.data, lang);
  } else {
    bodyHtml = renderOverviewTab(st.data, st, lang);
  }

  containerEl.innerHTML = `
    <div class="page-container page-container-wide" data-stats-page="1">
      <div class="stats-shell">
        <div class="stats-header">
          <div class="tabs" role="tablist">
            ${tabs.map((tb) => `
              <button type="button" class="tab-item${st.tab === tb.id ? ' is-active' : ''}" data-stats-tab="${tb.id}" role="tab" aria-selected="${st.tab === tb.id}">
                ${icon(tb.icon, 15)}
                <span>${escapeHtml(tb.label)}</span>
              </button>
            `).join('')}
          </div>
          <div class="stats-controls">
            <select id="stats-deck-scope" class="select select-sm" style="width:auto;min-width:160px;" aria-label="${escapeAttr(t(lang, 'browser.col.deck'))}">
              <option value="">${escapeHtml(t(lang, 'nav.allDecks'))}</option>
              ${decks.map((d) => `<option value="${escapeAttr(d.full_path)}"${d.full_path === st.deckPrefix ? ' selected' : ''}>${escapeHtml(formatDeckPath(d.full_path))}</option>`).join('')}
            </select>
            <button type="button" id="btn-stats-refresh" class="btn btn-secondary btn-sm" ${st.loading ? 'disabled' : ''}>
              ${icon('refresh', 14)}
              <span>${escapeHtml(t(lang, 'stats.refresh'))}</span>
            </button>
          </div>
        </div>
        ${bodyHtml}
      </div>
    </div>
  `;

  if (prevHeatmapScroll > 0) {
    const nextHm = containerEl.querySelector('.heatmap-wrap');
    if (nextHm) nextHm.scrollLeft = prevHeatmapScroll;
  }
}
