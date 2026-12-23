import playwrightPackage from "playwright/package.json" with { type: "json" };

export const PINNED_BUN = "1.4.5";
export const PINNED_FLASHWRIGHT = "1.64.1-flashwright.19";
export const PINNED_CHROMIUM = "159.0.8154.6";

export function assertPinnedRuntime(): void {
  if (Bun.version !== PINNED_BUN) {
    throw new Error(`Bun ${Bun.version} is not the pinned ${PINNED_BUN}`);
  }
  if (playwrightPackage.version !== PINNED_FLASHWRIGHT) {
    throw new Error(
      `Flashwright ${playwrightPackage.version ?? "unknown"} is not the pinned ${PINNED_FLASHWRIGHT}`,
    );
  }
}
