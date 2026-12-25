/** Wait after the document load event when spontaneous updates are off. */
export const DEFAULT_LOAD_DELAY_MS = 2_000;

/**
 * `PRP_LOAD_DELAY_MS` is a non-negative integer in milliseconds.
 * An unset or invalid value uses the default.
 */
export function loadDelayMsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PRP_LOAD_DELAY_MS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_LOAD_DELAY_MS;
  if (!/^(?:0|[1-9]\d*)$/.test(raw.trim())) return DEFAULT_LOAD_DELAY_MS;
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value)) return DEFAULT_LOAD_DELAY_MS;
  return value;
}
