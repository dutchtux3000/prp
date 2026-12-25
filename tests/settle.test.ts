import { afterAll, beforeAll, expect, test } from "bun:test";
import type { InboundEvent } from "../src/protocol/messages";
import { startServer, type RunningServer } from "../src/server/serve";
import { decodePng, rgba } from "./png";
import { PrpClient } from "./socket";

const delayMs = 1_800;

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: delayMs });
});

afterAll(async () => {
  await server.stop();
});

async function openedClient(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  return client;
}

async function handshake(client: PrpClient, updates: string): Promise<void> {
  client.send("HELLO 1 320 240 1");
  client.send("FEATURES scroll updates");
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send(`PREFER updates ${updates}`);
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
}

function messages(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "message" ? [event.message] : []));
}

function settleFrame(events: InboundEvent[]): Extract<InboundEvent, { type: "frame" }> | undefined {
  let statusAt = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (
      event?.type === "message" &&
      event.message.kind === "status" &&
      event.message.loading === 0 &&
      event.message.url.endsWith("/tests/settle")
    ) {
      statusAt = index;
      break;
    }
  }
  if (statusAt < 0) return undefined;
  for (let index = statusAt; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "frame") return event;
  }
  return undefined;
}

test("waits after load when updates are off and paints the settled color", async () => {
  const client = await openedClient();
  await handshake(client, "off");
  const before = client.events.length;
  const started = Date.now();
  client.send(`NAV 0 ${server.origin}/tests/settle`);
  await client.waitFor(() =>
    messages(client.events.slice(before)).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.endsWith("/tests/settle"),
    ),
  );
  const frame = settleFrame(client.events.slice(before));
  if (!frame) throw new Error("missing settle frame");
  expect(Date.now() - started).toBeGreaterThanOrEqual(delayMs - 200);
  expect(frame.width).toBe(320);
  expect(frame.height).toBe(240);
  expect(rgba(decodePng(frame.bytes), 40, 40)).toEqual([0, 0, 255, 255]);
  expect(messages(client.events.slice(before)).some((message) => message.kind === "changed")).toBe(false);
  const clickedAt = client.events.length;
  const clickStarted = Date.now();
  client.send("CLICK 0 10 10 1");
  await client.waitFor(() => client.events.slice(clickedAt).some((event) => event.type === "frame"));
  expect(Date.now() - clickStarted).toBeLessThan(delayMs - 200);
  client.close();
}, 20_000);

test("sends the load frame immediately when updates are on", async () => {
  const client = await openedClient();
  await handshake(client, "on");
  const before = client.events.length;
  const started = Date.now();
  client.send(`NAV 0 ${server.origin}/tests/settle`);
  await client.waitFor(() => settleFrame(client.events.slice(before)) !== undefined);
  const frame = settleFrame(client.events.slice(before));
  if (!frame) throw new Error("missing settle frame");
  expect(Date.now() - started).toBeLessThan(1_200);
  expect(rgba(decodePng(frame.bytes), 40, 40)).toEqual([255, 0, 0, 255]);
  client.close();
}, 20_000);
