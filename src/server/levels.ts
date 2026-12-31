/** Optional features, in the order the server negotiates them. `docs/PROTOCOL.md` section 6.3. */
export const PROTOCOL_FEATURES = [
  "scroll",
  "multipage",
  "newpage",
  "search",
  "updates",
  "partial",
  "upload",
  "auth",
  "resume",
  "darkmode",
  "selection",
] as const;

/** Features a Level 1 client may offer. Anything else in the protocol is Level 2. */
export const LEVEL2_FEATURES = PROTOCOL_FEATURES.filter((feature) => feature !== "scroll");

const LEVEL1_PREF_KEYS = ["format", "colors", "quality", "dither", "scale"] as const;

export function sessionLevel(features: Iterable<string>): 1 | 2 {
  const offered = new Set(features);
  for (const feature of LEVEL2_FEATURES) {
    if (offered.has(feature)) return 2;
  }
  return 1;
}

/**
 * Preferences the session applies. Level 1 uses the picture and zoom keys.
 * Level 2 adds `updates`, `newpage` and `darkmode` only when the client offered that feature.
 */
export function prefsForSession(features: Iterable<string>, prefers: ReadonlyMap<string, string>): Map<string, string> {
  const offered = new Set(features);
  const allowed = new Set<string>(LEVEL1_PREF_KEYS);
  if (sessionLevel(offered) === 2) {
    if (offered.has("darkmode")) allowed.add("darkmode");
    if (offered.has("updates")) allowed.add("updates");
    if (offered.has("newpage")) allowed.add("newpage");
  }
  const active = new Map<string, string>();
  for (const [key, value] of prefers) {
    if (allowed.has(key)) active.set(key, value);
  }
  return active;
}
