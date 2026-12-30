import playwrightPackage from "playwright/package.json" with { type: "json" };

export const PINNED_BUN = "1.5.0";
export const PINNED_FLASHWRIGHT = "1.64.1-flashwright.22";
export const PINNED_CHROMIUM = "159.0.8154.6";

export function flashwrightVersion(): string {
  return playwrightPackage.version ?? "unknown";
}

export function assertPinnedRuntime(): void {
  if (Bun.version !== PINNED_BUN) {
    throw new Error(`Bun ${Bun.version} is not the pinned ${PINNED_BUN}`);
  }
  if (flashwrightVersion() !== PINNED_FLASHWRIGHT) {
    throw new Error(`Flashwright ${flashwrightVersion()} is not the pinned ${PINNED_FLASHWRIGHT}`);
  }
}
