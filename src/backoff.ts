/**
 * Exponential backoff with full jitter.
 * Base delays per attempt (seconds): 60, 300, 1800, 7200, 21600 (1m, 5m, 30m, 2h, 6h),
 * then capped at 6h. Actual delay is random in [base/2, base] to spread retries.
 */
export const BASE_DELAYS_SECONDS = [60, 300, 1800, 7200, 21600];

export function backoffDelayMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const base =
    BASE_DELAYS_SECONDS[
      Math.min(attempt - 1, BASE_DELAYS_SECONDS.length - 1)
    ] * 1000;
  return Math.floor(base / 2 + random() * (base / 2));
}
