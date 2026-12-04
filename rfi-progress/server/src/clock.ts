/**
 * The server's notion of "now". Every time-based rule (curing time, 48-hour
 * overdue, 30-day stuck, timestamps on actions) reads this clock, never
 * Date.now() directly, so a demo or a test can move time forward.
 */
let offsetMs = 0;

export const clock = {
  now(): Date {
    return new Date(Date.now() + offsetMs);
  },
  offsetMs(): number {
    return offsetMs;
  },
  setOffset(ms: number): void {
    offsetMs = ms;
  },
  /** Move the clock so that now() returns `target`. */
  setNow(target: Date): void {
    offsetMs = target.getTime() - Date.now();
  },
  reset(): void {
    offsetMs = 0;
  },
};
