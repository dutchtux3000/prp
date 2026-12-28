import { loadDelayMsFromEnv } from "./load-delay";
import { PINNED_BUN, PINNED_CHROMIUM, PINNED_FLASHWRIGHT } from "./runtime";
import { startServer } from "./serve";
import { renderZoomFromEnv } from "./zoom-render";

const port = Number(process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error("PORT must be an integer from 0 to 65535");
}

const hostname = process.env.HOST ?? "127.0.0.1";
if (hostname.length === 0 || /[\s/]/.test(hostname)) {
  throw new Error("HOST must be a bind address");
}

const loadDelayMs = loadDelayMsFromEnv();
const renderZoom = renderZoomFromEnv();
let running;
try {
  running = await startServer({
    port,
    hostname,
    loadDelayMs,
    renderZoom,
    trustedProxy: process.env.PRP_TRUSTED_PROXY,
    publicOrigin: process.env.PRP_PUBLIC_ORIGIN,
  });
} catch (error) {
  const message = error instanceof Error ? error.message : "PRP server failed to start";
  console.error(message);
  process.exit(1);
}
console.info(
  `PRP server ${running.origin} bun ${PINNED_BUN} flashwright ${PINNED_FLASHWRIGHT} chromium ${PINNED_CHROMIUM} load delay ${loadDelayMs}ms render zoom ${renderZoom ? "on" : "off"}`,
);

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  await running.stop();
  process.exit(0);
};

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
