/** Jain's fairness index: 1 = perfectly equal, 1/n = one party gets everything. */
export function jainIndex(xs: number[]): number {
  const n = xs.length;
  const s = xs.reduce((a, b) => a + b, 0);
  const sq = xs.reduce((a, b) => a + b * b, 0);
  return n === 0 || sq === 0 ? 1 : (s * s) / (n * sq);
}

/**
 * Weighted max-min fair allocation (water-filling). Each party gets at most its
 * demand; leftover capacity is shared in proportion to weights among the unsatisfied.
 */
export function waterFill(total: number, demands: number[], weights?: number[]): number[] {
  const n = demands.length;
  const w = weights ?? demands.map(() => 1);
  const alloc = new Array<number>(n).fill(0);
  let remaining = total;
  let active = demands.map((d, i) => i).filter((i) => demands[i] > 0 && w[i] > 0);
  while (active.length > 0 && remaining > 1e-9) {
    const wsum = active.reduce((a, i) => a + w[i], 0);
    const unit = remaining / wsum;
    const done = active.filter((i) => demands[i] - alloc[i] <= unit * w[i] + 1e-12);
    if (done.length === 0) {
      for (const i of active) alloc[i] += unit * w[i];
      remaining = 0;
    } else {
      for (const i of done) { remaining -= demands[i] - alloc[i]; alloc[i] = demands[i]; }
      active = active.filter((i) => !done.includes(i));
    }
  }
  return alloc;
}
