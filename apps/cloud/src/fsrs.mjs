// Worker version of pkg/sched/fsrs7.blood, a port of open-spaced-repetition/fsrs-rs
// (BSD-3-Clause, see ../THIRD-PARTY-NOTICES.txt). Use the native preset's
// 34 weights and both stability traces. All elapsed times here are in days.
export const DAY = 86400000;
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const clipS = s => clamp(s, 0.0001, 36500);
const clipD = d => clamp(d, 1, 10);
const initD = (w, rating) => w[4] - Math.exp(w[5] * (rating - 1)) + 1;

export function curve(card, w) {
  const {fsrs_s: slow, fsrs_s_fast: fast, fsrs_d: d} = card;
  const a = -clamp(w[23] * fast ** (w[33] - 0.3), 0.01, 0.95);
  const b = -clamp(w[24], 0.01, 0.95);
  const f = Math.expm1(Math.min(Math.log(w[25]) / a, 60)) / fast;
  const g = (w[26] ** (1 / b) - 1) * Math.exp((d - 5) * (w[32] - 0.3)) / slow;
  const x = w[27] * fast ** -w[29];
  const y = w[28] * slow ** w[30] * Math.exp((d - 5) * (w[31] - 0.5));
  return t => {
    const rFast = (1 + f * t) ** a;
    const rSlow = (1 + g * t) ** b;
    return { rFast, recall: 1e-5 + 0.99998 * (x * rFast + y * rSlow) / (x + y) };
  };
}

export function advance(card, days, rating, w) {
  if (!card.fsrs_s) {
    const s = clipS(w[rating - 1]);
    return {fsrs_s: s, fsrs_s_fast: clipS(s * 0.8), fsrs_d: clipD(initD(w, rating))};
  }
  const {recall, rFast} = curve(card, w)(Math.max(0, days));
  const d = card.fsrs_d;
  function stability(s, r, k) {
    const lapse = Math.min(s, w[k + 3] * ((s + 1) ** w[k + 4] - 1) * Math.exp((1 - r) * w[k + 5]));
    if (rating === 1) return clipS(lapse);
    const factor = rating === 2 ? w[k + 6] : rating === 4 ? w[k + 7] : 1;
    const gain = Math.exp(w[k] - 1.5) * (11 - d) * s ** -w[k + 1] * Math.expm1((1 - r) * w[k + 2]) * factor;
    return clipS(Math.max(lapse, s * (gain + 1)));
  }
  const slow = stability(card.fsrs_s, recall, 7);
  const fast = stability(card.fsrs_s_fast, rFast, 15);
  const delta = -w[6] * (rating - 3) * (rating === 1 ? recall + 0.1 : 1);
  return {
    fsrs_s: slow, fsrs_s_fast: clipS(rating === 1 ? Math.min(fast, slow * 0.8) : fast),
    fsrs_d: clipD(0.01 * initD(w, 4) + 0.99 * (d + (10 - d) * delta / 9)),
  };
}

export function interval(card, w, retention, maxDays = 36500) {
  const predict = curve(card, w);
  let lo = 1 / 86400;
  let hi = Math.min(maxDays, 36500);
  // Invert the monotone curve with the native solver's bisection fallback.
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (predict(mid).recall > retention) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function project(card, now, rating, preset) {
  const weights = JSON.parse(preset.fsrs7_params_json);
  const elapsed = card.last_review_ms == null ? 0 : Math.max(0, (now - card.last_review_ms) / DAY);
  const memory = advance(card, elapsed, rating, weights);
  const days = interval(memory, weights, preset.desired_retention, preset.max_interval_days);
  return {memory, days, elapsed};
}

export function presetView(p) {
  const w = JSON.parse(p.fsrs7_params_json);
  const mature = {fsrs_s: 21, fsrs_s_fast: 21, fsrs_d: 5};
  return {
    uid: p.uid, name: p.name, desired_retention: p.desired_retention,
    max_interval_days: p.max_interval_days, rwkv_instant_on: false, instant_pool_size: p.instant_pool_size,
    fsrs7_params: w, interval_ratio_vs_90: interval(mature, w, p.desired_retention) / interval(mature, w, 0.9),
  };
}

function measure(events, w) {
  let loss = 0, squared = 0, seen = 0, observed = 0, expected = 0;
  const memories = new Map();
  for (const e of events) {
    const last = e.is_first_review ? null : e.baseline ?? memories.get(e.card_uid);
    const days = Math.max(0, e.elapsed_days || 0);
    if (last && days >= 0.01) {
      const p = clamp(curve(last, w)(days).recall, 1e-5, 1 - 1e-5);
      const y = Number(e.rating !== 1);
      loss -= Math.log(y ? p : 1 - p);
      squared += (p - y) ** 2;
      observed += y;
      expected += p;
      seen++;
    }
    memories.set(e.card_uid, advance(last || {}, days, e.rating, w));
  }
  const n = seen || 1;
  return {seen, loss: loss / n, rmse: Math.sqrt(squared / n), actual: observed / n, predicted: expected / n};
}

export function calibrate(preset, events, defaults, {optimize, apply}) {
  const before = JSON.parse(preset.fsrs7_params_json);
  const first = measure(events, before);
  let best = first, weights = before;
  const focus = [0, 1, 2, 3, 4, 5, 6, 7, 8, 11];
  const objective = (m, w) => m.loss + 0.0015 * focus.reduce((s, i) => s + (w[i] - defaults[i]) ** 2, 0);
  const limits = [[0.0001,50],[0,100],[0,100],[0,100],[1,10],[0.001,4],[0.1,4],[0,4],[0,1.2]];
  if (optimize && first.seen >= 16) {
    for (const scale of [0.18, 0.07, 0.025]) {
      for (const i of focus) {
        const base = weights[i], step = Math.max(base * scale, 0.02);
        for (const dir of [1,-1]) {
          const candidate = [...weights];
          candidate[i] = clamp(base + dir * step, ...(limits[i] || [0.1,1]));
          for (let j = 1; j <= 3; j++) candidate[j] = Math.max(candidate[j-1], candidate[j]);
          const score = measure(events, candidate);
          if (objective(score, candidate) + 1e-6 < objective(best, weights)) {
            best = score;
            weights = candidate;
          }
        }
      }
    }
  }
  const applied = Boolean(apply && weights !== before);
  if (applied) preset.fsrs7_params_json = JSON.stringify(weights);
  return {
    preset_uid: preset.uid, evaluated_reviews: first.seen, log_loss_before: first.loss, log_loss_after: best.loss,
    rmse_before: first.rmse, rmse_after: best.rmse, empirical_retention: first.actual,
    predicted_retention_before: first.predicted, predicted_retention_after: best.predicted,
    optimized: weights !== before, applied, params_before: before, params_after: weights,
  };
}
