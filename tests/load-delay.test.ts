import { expect, test } from "bun:test";
import { DEFAULT_LOAD_DELAY_MS, loadDelayMsFromEnv } from "../src/server/load-delay";

test("load delay defaults to 2 seconds and accepts a non-negative integer", () => {
  expect(loadDelayMsFromEnv({})).toBe(DEFAULT_LOAD_DELAY_MS);
  expect(loadDelayMsFromEnv({ PRP_LOAD_DELAY_MS: "" })).toBe(2_000);
  expect(loadDelayMsFromEnv({ PRP_LOAD_DELAY_MS: "0" })).toBe(0);
  expect(loadDelayMsFromEnv({ PRP_LOAD_DELAY_MS: "1500" })).toBe(1_500);
  expect(loadDelayMsFromEnv({ PRP_LOAD_DELAY_MS: " 2500 " })).toBe(2_500);
  expect(loadDelayMsFromEnv({ PRP_LOAD_DELAY_MS: "nope" })).toBe(2_000);
  expect(loadDelayMsFromEnv({ PRP_LOAD_DELAY_MS: "-1" })).toBe(2_000);
  expect(loadDelayMsFromEnv({ PRP_LOAD_DELAY_MS: "1.5" })).toBe(2_000);
});
