/**
 * Recolo Animated Interactive SVG Chart Engine
 * Zero external charting libraries — crisp vector SVG bar charts, maturity donut,
 * 52-week activity heatmap, monthly calendar, and clamped floating tooltips.
 */

import { pick } from './i18n.js';

function escapeAttr(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * Compute human-friendly nice upper tick scale (`1, 2, 5 × 10^n`).
 * @param {number} maxVal
 * @param {number} [tickCount=4]
 */
function niceAxis(maxVal, tickCount = 4) {
  if (!Number.isFinite(maxVal) || maxVal <= 0) {
    return { max: 4, ticks: [0, 1, 2, 3, 4] };
  }
  const roughStep = maxVal / tickCount;
  const pow10 = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const norm = roughStep / pow10;
  let niceStep;
  if (norm <= 1) niceStep = 1 * pow10;
  else if (norm <= 2) niceStep = 2 * pow10;
  else if (norm <= 5) niceStep = 5 * pow10;
  else niceStep = 10 * pow10;

  if (niceStep < 1) niceStep = 1;
  const niceMax = Math.ceil(maxVal / niceStep) * niceStep;
  const ticks = [];
  for (let v = 0; v <= niceMax + 1e-9; v += niceStep) {
    ticks.push(Math.round(v * 100) / 100);
  }
  return { max: niceMax, ticks };
}

/** True when charts are drawn for a phone-width viewport. */
export function isCompactChart() {
  return typeof window !== 'undefined' && window.innerWidth <= 560;
}

function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}

function toIsoDate(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseIsoDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function heatLevel(count, maxRef) {
  if (!count || count <= 0) return 0;
  const top = Math.max(maxRef, 8);
  const ratio = count / top;
  if (ratio <= 0.22) return 1;
  if (ratio <= 0.48) return 2;
  if (ratio <= 0.76) return 3;
  return 4;
}

/* --------------------------------------------------------------------------
   1. Responsive Animated SVG Bar Chart
   -------------------------------------------------------------------------- */
/**
 * Render an interactive responsive SVG bar chart.
 * @param {{
 *   points?: Array<Record<string, any>>,
 *   valueKey?: string,
 *   labelKey?: string,
 *   formatValue?: (v: number) => string,
 *   formatTooltip?: (point: any, value: number) => string,
 *   highlight?: 'first' | 'last' | 'max' | '', // bar drawn in clay and labelled with its value
 *   emptyLabel?: string,
 * }} [opts]
 * @returns {string}
 */
export function renderBarChartSvg({
  points = [],
  valueKey = 'value',
  labelKey = 'label',
  formatValue = (v) => String(Math.round(v)),
  formatTooltip,
  highlight = '',
  emptyLabel = 'No data',
  wide,
} = {}) {
  if (!Array.isArray(points) || points.length === 0) {
    return `<div class="chart-empty">${escapeHtml(emptyLabel)}</div>`;
  }

  const values = points.map((p) => {
    const v = Number(p?.[valueKey] ?? 0);
    return Number.isFinite(v) && v > 0 ? v : 0;
  });
  const maxVal = Math.max(...values, 0);
  if (maxVal <= 0) {
    return `<div class="chart-empty">${escapeHtml(emptyLabel)}</div>`;
  }

  const isWide = typeof wide === 'boolean'
    ? wide
    : (points.length === 24 && typeof points[0]?.hour === 'number');

  // Phones get a smaller canvas so the type stays near its nominal size.
  const compact = isCompactChart();
  const W = compact ? 340 : isWide ? 880 : 560;
  const H = isWide ? 216 : 204;
  const padL = compact ? 30 : 42;
  const padR = 12;
  const padT = 22;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const { max: yMax, ticks } = niceAxis(maxVal, 4);

  // Gridlines & Y ticks
  const gridSvg = ticks
    .map((tick) => {
      const y = padT + plotH - (tick / yMax) * plotH;
      const cls = tick === 0 ? 'chart-baseline' : 'chart-gridline';
      return (
        `<line class="${cls}" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/>` +
        `<text class="chart-axis-label" x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${escapeHtml(formatValue(tick))}</text>`
      );
    })
    .join('');

  const n = points.length;
  const slotW = plotW / n;
  const barGap = n > 60 ? 1 : n > 24 ? 2.2 : (isWide && !compact ? 8 : 5);
  const barW = Math.max(2, Math.min(24, slotW - barGap));
  const rx = Math.min(4, barW / 2);

  // Pick evenly spaced X-axis labels that never overlap
  const maxXLabels = compact ? 4 : isWide ? 8 : 6;
  const step = n <= maxXLabels ? 1 : Math.ceil((n - 1) / (maxXLabels - 1));

  const nowIdx = { first: 0, last: n - 1, max: values.indexOf(maxVal) }[highlight] ?? -1;

  const barsSvg = points
    .map((pt, idx) => {
      const val = values[idx];
      const slotX = padL + idx * slotW;
      const bx = slotX + (slotW - barW) / 2;
      const rawH = val > 0 ? (val / yMax) * plotH : 0;
      const bh = val > 0 ? Math.max(3, rawH) : 0;
      const by = padT + plotH - bh;
      const rawLabel = String(pt?.[labelKey] ?? '');
      const tip = formatTooltip
        ? formatTooltip(pt, val)
        : `${rawLabel}\n${formatValue(val)}`;

      const delay = Math.min(240, Math.round((idx / Math.max(n, 1)) * 180));

      // Top-rounded bar path (flat bottom, rounded top corners)
      let barShape = '';
      if (bh > 0) {
        const r = Math.min(rx, bh);
        const d = [
          `M ${bx.toFixed(1)} ${(by + bh).toFixed(1)}`,
          `L ${bx.toFixed(1)} ${(by + r).toFixed(1)}`,
          `Q ${bx.toFixed(1)} ${by.toFixed(1)} ${(bx + r).toFixed(1)} ${by.toFixed(1)}`,
          `L ${(bx + barW - r).toFixed(1)} ${by.toFixed(1)}`,
          `Q ${(bx + barW).toFixed(1)} ${by.toFixed(1)} ${(bx + barW).toFixed(1)} ${(by + r).toFixed(1)}`,
          `L ${(bx + barW).toFixed(1)} ${(by + bh).toFixed(1)}`,
          'Z',
        ].join(' ');
        const isNow = idx === nowIdx;
        barShape = `<path class="chart-bar${isNow ? ' is-now' : ''}" d="${d}" style="animation-delay:${delay}ms"/>`;
        if (isNow) {
          const atEnd = n > 12 && idx === n - 1;
          barShape += `<text class="chart-value-label" x="${(atEnd ? W - padR : slotX + slotW / 2).toFixed(1)}" y="${(by - 7).toFixed(1)}" text-anchor="${atEnd ? 'end' : 'middle'}">${escapeHtml(formatValue(val))}</text>`;
        }
      }

      const showX = idx === 0 || idx === n - 1 || (idx % step === 0 && n - 1 - idx >= Math.ceil(step * 0.55));
      const xLabel = showX
        ? `<text class="chart-axis-label" x="${(slotX + slotW / 2).toFixed(1)}" y="${H - 7}" text-anchor="${idx === 0 ? 'start' : idx === n - 1 ? 'end' : 'middle'}">${escapeHtml(rawLabel)}</text>`
        : '';

      return (
        `<g class="chart-bar-group" tabindex="0" data-tip="${escapeAttr(tip)}">` +
        `<rect class="chart-bar-hit" x="${slotX.toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH}"/>` +
        barShape +
        `</g>` +
        xLabel
      );
    })
    .join('');

  return (
    `<div class="chart-svg-wrap">` +
    `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Bar chart">` +
    gridSvg +
    barsSvg +
    `</svg>` +
    `</div>`
  );
}

/* --------------------------------------------------------------------------
   2. Smooth SVG Maturity Donut Ring + Interactive Legend
   -------------------------------------------------------------------------- */
/**
 * Render an interactive SVG donut chart beside a caller-supplied legend.
 * @param {{
 *   segments?: Array<{ label: string, value: number, color: string }>,
 *   centerValue?: string | number,
 *   centerLabel?: string,
 *   legendHtml?: string,
 * }} [opts] `legendHtml` is trusted markup placed beside the ring
 * @returns {string}
 */
export function renderDonutSvg({
  segments = [],
  centerValue = '0',
  centerLabel = '',
  legendHtml = '',
} = {}) {
  const safeSegments = Array.isArray(segments) ? segments : [];
  const total = safeSegments.reduce((acc, s) => acc + Math.max(0, Number(s?.value || 0)), 0);

  const size = 184;
  const cx = size / 2;
  const cy = size / 2;
  const r = 74;
  const strokeW = 14;
  const circ = 2 * Math.PI * r;

  const nonZero = safeSegments.filter((s) => Number(s?.value || 0) > 0);
  const gapPx = nonZero.length > 1 ? 3 : 0;

  let offsetAcc = 0;
  const arcsSvg = total > 0
    ? nonZero
        .map((seg) => {
          const val = Math.max(0, Number(seg.value || 0));
          const frac = val / total;
          const pct = Math.round(frac * 1000) / 10;
          const rawLen = frac * circ;
          const dashLen = Math.max(2, rawLen - gapPx);
          const dashOffset = circ * 0.25 - offsetAcc;
          offsetAcc += rawLen;
          const color = seg.color?.startsWith('--') ? `var(${seg.color})` : (seg.color || 'var(--accent)');
          const tip = `${seg.label}\n${val} (${pct}%)`;
          return (
            `<circle class="donut-segment" cx="${cx}" cy="${cy}" r="${r}" ` +
            `stroke="${color}" stroke-width="${strokeW}" stroke-linecap="butt" ` +
            `stroke-dasharray="${dashLen.toFixed(2)} ${(circ - dashLen).toFixed(2)}" ` +
            `stroke-dashoffset="${dashOffset.toFixed(2)}" ` +
            `tabindex="0" data-tip="${escapeAttr(tip)}"/>`
          );
        })
        .join('')
    : '';

  return (
    `<div class="donut-layout">` +
    `<div class="donut-svg-wrap">` +
    `<svg class="donut-svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${escapeAttr(centerLabel || 'Distribution')}">` +
    `<circle class="donut-ring-bg" cx="${cx}" cy="${cy}" r="${r}" stroke-width="${strokeW}"/>` +
    arcsSvg +
    `<text class="donut-center-val" x="${cx}" y="${cy - 2}" text-anchor="middle" dominant-baseline="central">${escapeHtml(String(centerValue))}</text>` +
    `<text class="donut-center-label" x="${cx}" y="${cy + 20}" text-anchor="middle" dominant-baseline="central">${escapeHtml(centerLabel)}</text>` +
    `</svg>` +
    `</div>` +
    legendHtml +
    `</div>`
  );
}

/* --------------------------------------------------------------------------
   3. 52-Week / 365-Day Activity Heatmap
   -------------------------------------------------------------------------- */
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_ZH = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];

/**
 * Render a 52/53-week (365-day) clickable activity heatmap.
 * @param {{
 *   days?: Array<{ day_iso?: string, date?: string, reviews?: number, count?: number }>,
 *   lang?: string,
 *   selectedDayIso?: string,
 *   onSelectAttr?: string,
 * }} [opts]
 * @returns {string}
 */
export function renderHeatmapHtml({
  days = [],
  lang = 'zh',
  selectedDayIso = '',
  onSelectAttr = 'data-select-day',
} = {}) {
  const countMap = new Map();
  let maxReviews = 0;
  let latestDate = null;

  for (const d of Array.isArray(days) ? days : []) {
    const iso = d?.day_iso || d?.date || '';
    if (!iso) continue;
    const cnt = Math.max(0, Number(d?.reviews ?? d?.count ?? 0));
    countMap.set(iso, cnt);
    if (cnt > maxReviews) maxReviews = cnt;
    const parsed = parseIsoDate(iso);
    if (parsed && (!latestDate || parsed > latestDate)) latestDate = parsed;
  }

  const endDate = latestDate || new Date();
  endDate.setHours(0, 0, 0, 0);

  // Build 365 days ending on endDate, aligned Monday-first (Mon=0..Sun=6)
  const startRaw = new Date(endDate);
  startRaw.setDate(startRaw.getDate() - 364);
  const startDow = (startRaw.getDay() + 6) % 7; // Mon=0..Sun=6
  const gridStart = new Date(startRaw);
  gridStart.setDate(gridStart.getDate() - startDow);

  const cells = [];
  const monthLabels = [];
  let prevMonth = -1;
  let lastMonthCol = -10;

  const cursor = new Date(gridStart);
  let col = 0;
  let row = 0;

  while (cursor <= endDate || row !== 0) {
    const iso = toIsoDate(cursor);
    const inRange = cursor >= startRaw && cursor <= endDate;

    if (row === 0 && inRange) {
      const m = cursor.getMonth();
      if (m !== prevMonth && col - lastMonthCol >= 3) {
        monthLabels.push({
          col,
          label: lang === 'en' ? MONTHS_EN[m] : MONTHS_ZH[m],
        });
        prevMonth = m;
        lastMonthCol = col;
      }
    }

    if (!inRange) {
      cells.push(`<span class="heatmap-cell is-empty" aria-hidden="true"></span>`);
    } else {
      const count = countMap.get(iso) || 0;
      const lvl = heatLevel(count, maxReviews);
      const isSelected = selectedDayIso === iso;
      const tip = `${iso}\n${pick(lang, `${count} 次复习`, `${count} reviews`)}`;
      cells.push(
        `<button type="button" class="heatmap-cell heat-${lvl}${isSelected ? ' is-selected' : ''}" ` +
        `${onSelectAttr}="${escapeAttr(iso)}" data-tip="${escapeAttr(tip)}" ` +
        `aria-label="${escapeAttr(`${iso}: ${count}`)}"></button>`
      );
    }

    cursor.setDate(cursor.getDate() + 1);
    row++;
    if (row === 7) {
      row = 0;
      col++;
    }
    if (cursor > endDate && row === 0) break;
  }

  const colPitch = 16; // 13px cell + 3px gap
  const monthsHtml = monthLabels
    .map(
      (m) =>
        `<span class="heatmap-month-label" style="left:${m.col * colPitch}px">${escapeHtml(m.label)}</span>`
    )
    .join('');

  const wdMon = lang === 'en' ? 'Mon' : '一';
  const wdWed = lang === 'en' ? 'Wed' : '三';
  const wdFri = lang === 'en' ? 'Fri' : '五';

  const totalActiveDays = [...countMap.values()].filter((v) => v > 0).length;

  return (
    `<div class="heatmap-wrap">` +
    `<div class="heatmap-inner">` +
    `<div class="heatmap-months"><span></span><div class="heatmap-months-track">${monthsHtml}</div></div>` +
    `<div class="heatmap-body">` +
    `<div class="heatmap-weekdays"><span>${wdMon}</span><span></span><span>${wdWed}</span><span></span><span>${wdFri}</span><span></span><span></span></div>` +
    `<div class="heatmap-grid">${cells.join('')}</div>` +
    `</div>` +
    `</div>` +
    `<div class="heatmap-footer">` +
    `<span>${escapeHtml(pick(lang, `过去一年活跃 ${totalActiveDays} 天`, `${totalActiveDays} active days in the past year`))}</span>` +
    `<div class="heatmap-legend">` +
    `<span>${escapeHtml(pick(lang, '少', 'Less'))}</span>` +
    `<span class="heatmap-legend-swatch" style="background:var(--heat-0)"></span>` +
    `<span class="heatmap-legend-swatch" style="background:var(--heat-1)"></span>` +
    `<span class="heatmap-legend-swatch" style="background:var(--heat-2)"></span>` +
    `<span class="heatmap-legend-swatch" style="background:var(--heat-3)"></span>` +
    `<span class="heatmap-legend-swatch" style="background:var(--heat-4)"></span>` +
    `<span>${escapeHtml(pick(lang, '多', 'More'))}</span>` +
    `</div>` +
    `</div>` +
    `</div>`
  );
}

/* --------------------------------------------------------------------------
   4. Monthly Interactive Calendar Grid
   -------------------------------------------------------------------------- */
/**
 * Render an aligned Monday-first monthly study calendar grid with intensity tiles.
 * @param {{
 *   year: number,
 *   month: number, // 1..12
 *   dailyMap?: Record<string, any> | Map<string, any>,
 *   selectedDayIso?: string,
 *   lang?: string,
 *   onSelectAttr?: string,
 * }} opts
 * @returns {string}
 */
export function renderCalendarHtml({
  year,
  month,
  dailyMap = {},
  selectedDayIso = '',
  lang = 'zh',
  onSelectAttr = 'data-select-day',
}) {
  const y = Number(year) || new Date().getFullYear();
  const m = Number(month) || (new Date().getMonth() + 1);
  const firstOfMonth = new Date(y, m - 1, 1);
  const daysInMonth = new Date(y, m, 0).getDate();
  const leadPad = (firstOfMonth.getDay() + 6) % 7; // Mon=0..Sun=6
  const todayIso = toIsoDate(new Date());

  const getEntry = (iso) => {
    if (dailyMap instanceof Map) return dailyMap.get(iso);
    if (dailyMap && typeof dailyMap === 'object') return dailyMap[iso];
    return null;
  };

  let maxMonthReviews = 0;
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${y}-${pad2(m)}-${pad2(d)}`;
    const entry = getEntry(iso);
    const rev = typeof entry === 'number' ? entry : Number(entry?.reviews ?? entry?.count ?? 0);
    if (rev > maxMonthReviews) maxMonthReviews = rev;
  }

  const weekdays = lang === 'en'
    ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    : ['一', '二', '三', '四', '五', '六', '日'];

  const totalCells = Math.ceil((leadPad + daysInMonth) / 7) * 7;
  const tiles = [];

  for (let i = 0; i < totalCells; i++) {
    const dayNum = i - leadPad + 1;
    if (dayNum < 1 || dayNum > daysInMonth) {
      const outside = new Date(y, m - 1, dayNum);
      tiles.push(
        `<div class="calendar-day is-other-month" aria-hidden="true">` +
        `<span class="calendar-day-num">${outside.getDate()}</span>` +
        `</div>`
      );
      continue;
    }

    const iso = `${y}-${pad2(m)}-${pad2(dayNum)}`;
    const entry = getEntry(iso);
    const reviews = typeof entry === 'number' ? entry : Math.max(0, Number(entry?.reviews ?? entry?.count ?? 0));
    const lvl = heatLevel(reviews, maxMonthReviews);
    const isToday = iso === todayIso;
    const isSelected = iso === selectedDayIso;

    const tip = `${iso}\n${pick(lang, `${reviews} 次复习`, `${reviews} reviews`)}`;
    const classes = [
      'calendar-day',
      `heat-${lvl}`,
      isToday ? 'is-today' : '',
      isSelected ? 'is-selected' : '',
    ]
      .filter(Boolean)
      .join(' ');

    tiles.push(
      `<button type="button" class="${classes}" ${onSelectAttr}="${escapeAttr(iso)}" data-tip="${escapeAttr(tip)}">` +
      `<span class="calendar-day-num">${dayNum}</span>` +
      (reviews > 0 ? `<span class="calendar-day-count">${reviews}</span>` : '') +
      `</button>`
    );
  }

  return (
    `<div class="calendar-wrap">` +
    `<div class="calendar-weekdays">${weekdays.map((w) => `<span>${w}</span>`).join('')}</div>` +
    `<div class="calendar-grid">${tiles.join('')}</div>` +
    `</div>`
  );
}

/* --------------------------------------------------------------------------
   5. Floating Clamped Tooltip Binder (`[data-tip]`)
   -------------------------------------------------------------------------- */
/** @type {WeakSet<EventTarget>} */
const boundRoots = new WeakSet();

/**
 * Attach idempotent delegated floating tooltips targeting `#tooltip-root` for any `[data-tip]` inside `rootEl`.
 * @param {HTMLElement | Document} [rootEl=document]
 */
export function bindTooltips(rootEl = document) {
  if (!rootEl || typeof document === 'undefined' || boundRoots.has(rootEl)) return;
  boundRoots.add(rootEl);

  let activeTarget = null;

  const getTipEl = () => document.getElementById('tooltip-root');

  const hide = () => {
    activeTarget = null;
    const tipEl = getTipEl();
    if (tipEl) tipEl.hidden = true;
  };

  const renderTipContent = (tipEl, raw) => {
    const lines = String(raw || '').split('\n').filter((l) => l.length > 0);
    if (lines.length === 0) {
      tipEl.hidden = true;
      return false;
    }
    tipEl.innerHTML = lines
      .map((line, idx) => `<div class="${idx === 0 ? 'tip-title' : 'tip-sub'}">${escapeHtml(line)}</div>`)
      .join('');
    tipEl.hidden = false;
    return true;
  };

  const positionTip = (tipEl, anchorX, anchorY) => {
    const margin = 10;
    const rect = tipEl.getBoundingClientRect();
    let x = anchorX - rect.width / 2;
    let y = anchorY - rect.height - 12;

    if (y < margin) {
      y = anchorY + 18;
    }
    if (x < margin) {
      x = margin;
    } else if (x + rect.width > window.innerWidth - margin) {
      x = window.innerWidth - margin - rect.width;
    }
    tipEl.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  };

  const showForTarget = (target, pointerX, pointerY) => {
    const tipEl = getTipEl();
    if (!tipEl) return;
    const raw = target.getAttribute('data-tip');
    if (!raw) {
      hide();
      return;
    }
    activeTarget = target;
    if (!renderTipContent(tipEl, raw)) return;

    if (typeof pointerX === 'number' && typeof pointerY === 'number') {
      positionTip(tipEl, pointerX, pointerY);
    } else {
      const box = target.getBoundingClientRect();
      positionTip(tipEl, box.left + box.width / 2, box.top);
    }
  };

  rootEl.addEventListener('pointerover', (ev) => {
    const target = ev.target instanceof Element ? ev.target.closest('[data-tip]') : null;
    if (!target) return;
    showForTarget(target, ev.clientX, ev.clientY);
  });

  rootEl.addEventListener('pointermove', (ev) => {
    if (!activeTarget) return;
    const tipEl = getTipEl();
    if (!tipEl || tipEl.hidden) return;
    positionTip(tipEl, ev.clientX, ev.clientY);
  });

  rootEl.addEventListener('pointerout', (ev) => {
    if (!activeTarget) return;
    const next = ev.relatedTarget instanceof Element ? ev.relatedTarget.closest('[data-tip]') : null;
    if (next !== activeTarget) {
      hide();
    }
  });

  rootEl.addEventListener('focusin', (ev) => {
    const target = ev.target instanceof Element ? ev.target.closest('[data-tip]') : null;
    if (!target) return;
    showForTarget(target);
  });

  rootEl.addEventListener('focusout', (ev) => {
    if (!activeTarget) return;
    const next = ev.relatedTarget instanceof Element ? ev.relatedTarget.closest('[data-tip]') : null;
    if (next !== activeTarget) hide();
  });

  rootEl.addEventListener('scroll', hide, true);
}
