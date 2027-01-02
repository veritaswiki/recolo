/**
 * The queue ruler: one tick per card in today's queue, with a clay dot at the
 * current position. Done ticks come first, then due, then new. Large queues are
 * scaled so each tick stands for several cards, and every non-empty group keeps
 * at least one tick.
 */

/**
 * @param {{ done?: number, due?: number, fresh?: number, max?: number }} counts
 * @returns {{ html: string, perCell: number }} decorative markup; label the numbers in text nearby
 */
export function renderSheet({ done = 0, due = 0, fresh = 0, max = 60 }) {
  const [d, u, f] = [done, due, fresh].map((n) => Math.max(0, Number(n) || 0));
  const total = d + u + f;
  const perCell = Math.max(1, Math.ceil(total / max));
  const ticks = (kind, n) => `<i class="cell is-${kind}"></i>`.repeat(n ? Math.max(1, Math.round(n / perCell)) : 0);
  const html = total ? `${ticks('done', d)}<i class="cell-now"></i>${ticks('due', u)}${ticks('new', f)}` : '';
  return { html, perCell };
}
