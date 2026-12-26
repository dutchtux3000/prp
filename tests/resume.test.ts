import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { startServer, type RunningServer } from "../src/server/serve";
import { decodePng, rgba } from "./png";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
});

afterAll(async () => {
  await server.stop();
});

async function openedClient(origin = server.origin): Promise<PrpClient> {
  const client = new PrpClient(`${origin.replace("http", "ws")}/prp`);
  await client.open();
  return client;
}

async function handshake(client: PrpClient, features = "scroll resume", hello = "HELLO 1 320 240 1"): Promise<void> {
  client.send(hello);
  client.send(`FEATURES ${features}`);
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send("PREFER updates off");
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
}

function messages(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "message" ? [event.message] : []));
}

function frames(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "frame" ? [event] : []));
}

function sessionIdOf(client: PrpClient): string {
  const message = messages(client.events).find((item) => item.kind === "session");
  if (message?.kind !== "session") throw new Error("missing session");
  return message.sessionId;
}

function redFrame(events: InboundEvent[], width: number, height: number): boolean {
  const frame = frames(events).at(-1);
  if (!frame || frame.width !== width || frame.height !== height) return false;
  const pixel = rgba(decodePng(frame.bytes), 40, 40);
  return pixel[0] === 255 && pixel[1] === 0 && pixel[2] === 0 && pixel[3] === 255;
}

async function waitRed(client: PrpClient, since: number, width: number, height: number): Promise<void> {
  await client.waitFor(() => redFrame(client.events.slice(since), width, height));
}

function latestAreas(events: InboundEvent[]) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "map") return event.areas;
  }
  return [];
}

test("advertises resume only when the client offers it", async () => {
  const offered = await openedClient();
  const plain = await openedClient();
  try {
    await handshake(offered);
    await handshake(plain, "scroll");
    expect(messages(offered.events).find((message) => message.kind === "features")).toEqual({
      kind: "features",
      features: ["scroll", "resume"],
    });
    expect(messages(plain.events).find((message) => message.kind === "features")).toEqual({
      kind: "features",
      features: ["scroll"],
    });
  } finally {
    offered.close();
    plain.close();
  }
});

test("rejects an unknown session id", async () => {
  const client = await openedClient();
  try {
    client.send("HELLO 1 320 240 1 not-a-real-session");
    await client.waitFor(
      () =>
        client.closed !== null ||
        messages(client.events).some((message) => message.kind === "error" && message.text === "resume failed"),
    );
    expect(
      messages(client.events).some((message) => message.kind === "error" && message.text === "resume failed"),
    ).toBe(true);
    expect(messages(client.events).some((message) => message.kind === "session")).toBe(false);
    await client.waitFor(() => client.closed !== null);
  } finally {
    client.close();
  }
});

test("resumes a parked page without applying the new viewport", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    const before = client.events.length;
    client.send(`NAV 0 ${server.origin}/tests/fixture`);
    await waitRed(client, before, 320, 240);
    const resized = client.events.length;
    client.send("VIEW 0 200 100");
    await waitRed(client, resized, 200, 100);
    const id = sessionIdOf(client);
    client.close();
    await client.waitFor(() => client.closed !== null);

    const next = await openedClient();
    try {
      await handshake(next, "scroll resume", `HELLO 1 320 240 1 ${id}`);
      expect(sessionIdOf(next)).toBe(id);
      expect(messages(next.events).find((message) => message.kind === "features")).toEqual({
        kind: "features",
        features: ["scroll", "resume"],
      });
      const pages = messages(next.events).find((message) => message.kind === "pages");
      expect(pages).toEqual({ kind: "pages", count: 1 });
      expect(
        messages(next.events).some((message) => message.kind === "page" && message.url.includes("/tests/fixture")),
      ).toBe(true);
      await waitRed(next, 0, 200, 100);
    } finally {
      next.close();
    }
  } finally {
    client.close();
  }
}, 20_000);

test("does not park a session that did not negotiate resume", async () => {
  const client = await openedClient();
  try {
    await handshake(client, "scroll");
    const id = sessionIdOf(client);
    client.close();
    await client.waitFor(() => client.closed !== null);
    const next = await openedClient();
    try {
      next.send(`HELLO 1 320 240 1 ${id}`);
      await next.waitFor(
        () =>
          next.closed !== null ||
          messages(next.events).some((message) => message.kind === "error" && message.text === "resume failed"),
      );
      expect(messages(next.events).some((message) => message.kind === "session")).toBe(false);
      await next.waitFor(() => next.closed !== null);
    } finally {
      next.close();
    }
  } finally {
    client.close();
  }
});

test("discards a session after QUIT", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    const id = sessionIdOf(client);
    client.send("QUIT");
    await client.waitFor(() => client.closed !== null);
    const next = await openedClient();
    try {
      next.send(`HELLO 1 320 240 1 ${id}`);
      await next.waitFor(
        () =>
          next.closed !== null ||
          messages(next.events).some((message) => message.kind === "error" && message.text === "resume failed"),
      );
      expect(
        messages(next.events).some((message) => message.kind === "error" && message.text === "resume failed"),
      ).toBe(true);
      await next.waitFor(() => next.closed !== null);
    } finally {
      next.close();
    }
  } finally {
    client.close();
  }
});

test("expires a parked session", async () => {
  const expiring = await startServer({ port: 0, hostname: "127.0.0.1", resumeTtlMs: 300, loadDelayMs: 0 });
  try {
    const client = await openedClient(expiring.origin);
    await handshake(client);
    const id = sessionIdOf(client);
    client.close();
    await client.waitFor(() => client.closed !== null);
    await Bun.sleep(450);
    const next = await openedClient(expiring.origin);
    try {
      next.send(`HELLO 1 320 240 1 ${id}`);
      next.send("FEATURES scroll resume");
      next.send("READY");
      await next.waitFor(
        () =>
          next.closed !== null ||
          messages(next.events).some((message) => message.kind === "error" && message.text === "resume failed"),
      );
      expect(
        messages(next.events).some((message) => message.kind === "error" && message.text === "resume failed"),
      ).toBe(true);
      expect(messages(next.events).some((message) => message.kind === "session")).toBe(false);
      await next.waitFor(() => next.closed !== null);
    } finally {
      next.close();
    }
  } finally {
    await expiring.stop();
  }
}, 20_000);

test("revokes a download grant when the socket closes and still resumes the page", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    client.send("NAV 0 /tests/download");
    await client.waitFor(() => latestAreas(client.events).some((area) => area.href?.endsWith("/files/hello.txt")));
    const area = latestAreas(client.events).find((item) => item.href?.endsWith("/files/hello.txt"));
    if (!area) throw new Error("missing download link");
    client.send(`MOUSE 0 ${area.x + Math.floor(area.w / 2)} ${area.y + Math.floor(area.h / 2)}`);
    client.send(`CLICK 0 ${area.x + Math.floor(area.w / 2)} ${area.y + Math.floor(area.h / 2)} 1`);
    await client.waitFor(() => messages(client.events).some((message) => message.kind === "download"));
    const download = messages(client.events).find((message) => message.kind === "download");
    if (download?.kind !== "download") throw new Error("missing download");
    const id = sessionIdOf(client);
    const url = new URL(download.url, server.origin);
    client.close();
    await client.waitFor(() => client.closed !== null);
    expect((await fetch(url)).status).toBe(404);

    const next = await openedClient();
    try {
      await handshake(next, "scroll resume", `HELLO 1 320 240 1 ${id}`);
      expect(sessionIdOf(next)).toBe(id);
      expect(
        messages(next.events).some((message) => message.kind === "page" && message.url.includes("/tests/download")),
      ).toBe(true);
    } finally {
      next.close();
    }
  } finally {
    client.close();
  }
}, 20_000);

test("gives the live session to the newest connection", async () => {
  const first = await openedClient();
  try {
    await handshake(first);
    const before = first.events.length;
    first.send(`NAV 0 ${server.origin}/tests/fixture`);
    await waitRed(first, before, 320, 240);
    const id = sessionIdOf(first);
    const second = await openedClient();
    try {
      await handshake(second, "scroll resume", `HELLO 1 320 240 1 ${id}`);
      expect(sessionIdOf(second)).toBe(id);
      expect(
        messages(second.events).some((message) => message.kind === "page" && message.url.includes("/tests/fixture")),
      ).toBe(true);
      await waitRed(second, 0, 320, 240);
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const stole = messages(first.events).some(
          (message) => message.kind === "shutdown" && message.reason === "resumed",
        );
        if (stole || first.closed) break;
        await Bun.sleep(20);
      }
      const stole = messages(first.events).some(
        (message) => message.kind === "shutdown" && message.reason === "resumed",
      );
      expect(stole || first.closed !== null).toBe(true);
    } finally {
      second.close();
    }
  } finally {
    first.close();
  }
}, 20_000);

test("reconnects the web client on the same session", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    await page.fill("#url", "/tests/fixture");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 1024 || canvas.height !== 768) return false;
      const pixel = canvas.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 0 && pixel?.[2] === 0;
    });
    const session = (await page.locator("#session").textContent()) ?? "";
    expect(session.length).toBeGreaterThan(0);
    await page.evaluate(() => {
      const status = document.querySelector("#status");
      const record = { seen: [] as string[] };
      (window as unknown as { __resume: { seen: string[] } }).__resume = record;
      if (!status) return;
      new MutationObserver(() => {
        record.seen.push(status.textContent ?? "");
      }).observe(status, { childList: true, characterData: true, subtree: true });
    });
    await page.click("#reconnect");
    await page.waitForFunction((prior) => {
      const seen = (window as unknown as { __resume?: { seen: string[] } }).__resume?.seen ?? [];
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 1024 || canvas.height !== 768) return false;
      const pixel = canvas.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      const url = (document.querySelector("#url") as HTMLInputElement | null)?.value ?? "";
      const label = document.querySelector("#session")?.textContent ?? "";
      return (
        seen.includes("handshake") &&
        document.querySelector("#status")?.textContent === "ready" &&
        pixel?.[0] === 255 &&
        pixel?.[1] === 0 &&
        pixel?.[2] === 0 &&
        url.includes("/tests/fixture") &&
        label === prior
      );
    }, session);
  } finally {
    await browser.close();
  }
}, 20_000);

test("a failed format negotiation discards the parked session", async () => {
  const first = await openedClient();
  try {
    await handshake(first);
    const hello = `HELLO 1 320 240 1 ${sessionIdOf(first)}`;
    first.close();
    await first.waitFor(() => first.closed !== null);
    for (const [format, error] of [
      ["ab8", "no common image format"],
      ["png", "resume failed"],
    ]) {
      const next = await openedClient();
      try {
        next.send(hello);
        next.send("FEATURES resume");
        next.send(`FORMATS ${format}`);
        next.send("READY");
        await next.waitFor(() => messages(next.events).some((m) => m.kind === "error" || m.kind === "session"));
        expect(messages(next.events)[0]).toMatchObject({ kind: "error", text: error });
      } finally {
        next.close();
      }
    }
  } finally {
    first.close();
  }
}, 20_000);

test("enabling updates on resume watches the loaded document without reload", async () => {
  const first = await openedClient();
  try {
    await handshake(first, "scroll resume updates");
    first.send("NAV 0 /tests/updates");
    await first.waitFor(() =>
      messages(first.events).some((m) => m.kind === "status" && !m.loading && m.url.endsWith("/tests/updates")),
    );
    first.close();
    await first.waitFor(() => first.closed !== null);
    const next = await openedClient();
    try {
      next.send(`HELLO 1 320 240 1 ${sessionIdOf(first)}`);
      next.send("FEATURES scroll resume updates");
      next.send("PREFER updates on");
      next.send("READY");
      await next.waitFor(() => messages(next.events).some((m) => m.kind === "status" && !m.loading));
      next.send("CLICK 0 120 30");
      await next.waitFor(() => messages(next.events).some((m) => m.kind === "changed"));
      await next.waitFor(() => frames(next.events).length >= 3);
      expect(rgba(decodePng(frames(next.events).at(-1)!.bytes), 40, 40)).toEqual([0, 0, 255, 255]);
    } finally {
      next.close();
    }
  } finally {
    first.close();
  }
}, 20_000);
