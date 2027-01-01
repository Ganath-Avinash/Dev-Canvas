/** Shared helper: fixed-length epochs over an injectable clock. */
export class EpochClock {
  private start: number | null = null;
  constructor(readonly epochMs: number) {}

  /** Returns how many epoch boundaries were crossed at `now` (0 if still in the same epoch). */
  advance(now: number): number {
    if (this.start === null) { this.start = now; return 0; }
    const n = Math.floor((now - this.start) / this.epochMs);
    if (n > 0) this.start += n * this.epochMs;
    return Math.max(0, n);
  }
}
