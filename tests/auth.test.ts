import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { AUTH_PASSWORD, AUTH_REALM, AUTH_USER, basicHeader, basicRealm } from "../src/server/auth";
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

test("reads a basic realm and ignores other schemes", () => {
  expect(basicRealm('Basic realm="PRP Lab", charset="UTF-8"')).toBe("PRP Lab");
  expect(basicRealm("Basic realm=Lab")).toBe("Lab");
  expect(basicRealm('Digest realm="PRP Lab"')).toBeNull();
  expect(basicRealm(undefined)).toBeNull();
  expect(basicHeader(`${AUTH_USER}:${AUTH_PASSWORD}`)).toBe(
    `Basic ${Buffer.from(`${AUTH_USER}:${AUTH_PASSWORD}`).toString("base64")}`,
  );
});

test("serves the auth page only with the fixture password", async () => {
  const denied = await fetch(`${server.origin}/tests/auth`);
  expect(denied.status).toBe(401);
  expect(denied.headers.get("www-authenticate")).toBe(`Basic realm="${AUTH_REALM}", charset="UTF-8"`);
  const deniedPage = await denied.text();
  expect(deniedPage).toContain(`User ${AUTH_USER}`);
  expect(deniedPage).toContain(`Password ${AUTH_PASSWORD}`);
  const wrong = await fetch(`${server.origin}/tests/auth`, {
    headers: { authorization: basicHeader(`${AUTH_USER}:nope`) },
  });
  expect(wrong.status).toBe(401);
  const allowed = await fetch(`${server.origin}/tests/auth`, {
    headers: { authorization: basicHeader(`${AUTH_USER}:${AUTH_PASSWORD}`) },
  });
  expect(allowed.status).toBe(200);
  expect(await allowed.text()).toContain("#0000ff");
});

async function openedClient(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  return client;
}

async function handshake(client: PrpClient, features = "scroll auth"): Promise<void> {
  client.send("HELLO 1 320 240 1");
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

function newestFrame(events: InboundEvent[]) {
  const found = frames(events);
  return found[found.length - 1];
}

async function waitSwatch(client: PrpClient, since: number, expected: [number, number, number, number]): Promise<void> {
  await client.waitFor(() => {
    const frame = newestFrame(client.events.slice(since));
    if (!frame || frame.width !== 320 || frame.height !== 240) return false;
    const pixel = rgba(decodePng(frame.bytes), 40, 40);
    return pixel[0] === expected[0] && pixel[1] === expected[1] && pixel[2] === expected[2] && pixel[3] === expected[3];
  });
}

function latestAreas(events: InboundEvent[], pageId: number) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "map" && event.pageId === pageId) return event.areas;
  }
  return [];
}

async function clickArea(client: PrpClient, pageId: number, suffix: string): Promise<void> {
  await client.waitFor(() => latestAreas(client.events, pageId).some((area) => area.href?.endsWith(suffix)));
  const area = latestAreas(client.events, pageId).find((item) => item.href?.endsWith(suffix));
  if (!area) throw new Error(`missing area ${suffix}`);
  const x = area.x + Math.floor(area.w / 2);
  const y = area.y + Math.floor(area.h / 2);
  client.send(`MOUSE ${pageId} ${x} ${y}`);
  client.send(`CLICK ${pageId} ${x} ${y} 1`);
}

async function waitAuth(client: PrpClient, since: number) {
  await client.waitFor(() => messages(client.events.slice(since)).some((message) => message.kind === "authreq"));
  const message = messages(client.events.slice(since)).find((item) => item.kind === "authreq");
  if (message?.kind !== "authreq") throw new Error("missing auth request");
  return message;
}

test("leaves a 401 in the page when auth is not negotiated", async () => {
  const client = await openedClient();
  try {
    await handshake(client, "scroll");
    expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
      kind: "features",
      features: ["scroll"],
    });
    const before = client.events.length;
    client.send(`NAV 0 ${server.origin}/tests/auth`);
    await waitSwatch(client, before, [255, 0, 0, 255]);
    expect(messages(client.events).some((message) => message.kind === "authreq")).toBe(false);
  } finally {
    client.close();
  }
}, 20_000);

test("retries a basic challenge and reuses the accepted credentials", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
      kind: "features",
      features: ["scroll", "auth"],
    });
    const before = client.events.length;
    client.send(`NAV 0 ${server.origin}/tests/auth`);
    const challenge = await waitAuth(client, before);
    expect(challenge).toEqual({ kind: "authreq", pageId: 0, scheme: "basic", realm: AUTH_REALM });
    client.send(`AUTH 0 basic ${AUTH_USER}:${AUTH_PASSWORD}`);
    await waitSwatch(client, before, [0, 0, 255, 255]);
    const blank = client.events.length;
    client.send("NAV 0 about:blank");
    await client.waitFor(() =>
      messages(client.events.slice(blank)).some(
        (message) => message.kind === "status" && message.loading === 0 && message.url === "about:blank",
      ),
    );
    const again = client.events.length;
    client.send(`NAV 0 ${server.origin}/tests/auth`);
    await waitSwatch(client, again, [0, 0, 255, 255]);
    expect(messages(client.events.slice(again)).some((message) => message.kind === "authreq")).toBe(false);
  } finally {
    client.close();
  }
}, 20_000);

test("a wrong password stays on the 401 page", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    const before = client.events.length;
    client.send(`NAV 0 ${server.origin}/tests/auth`);
    await waitAuth(client, before);
    client.send(`AUTH 0 basic ${AUTH_USER}:nope`);
    await waitSwatch(client, before, [255, 0, 0, 255]);
    expect(messages(client.events.slice(before)).filter((message) => message.kind === "authreq")).toHaveLength(1);
  } finally {
    client.close();
  }
}, 20_000);

test("an empty value cancels the challenge", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    const before = client.events.length;
    client.send(`NAV 0 ${server.origin}/tests/auth`);
    await waitAuth(client, before);
    client.send("AUTH 0 basic");
    await waitSwatch(client, before, [255, 0, 0, 255]);
    expect(messages(client.events.slice(before)).filter((message) => message.kind === "authreq")).toHaveLength(1);
  } finally {
    client.close();
  }
}, 20_000);

test("rejects auth when nothing is pending or the page is unknown", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    const before = client.events.length;
    client.send(`AUTH 0 basic ${AUTH_USER}:${AUTH_PASSWORD}`);
    await client.waitFor(() =>
      messages(client.events.slice(before)).some(
        (message) => message.kind === "error" && message.text === "no authentication is requested",
      ),
    );
    const unknown = client.events.length;
    client.send("AUTH 4 basic ada:x");
    await client.waitFor(() =>
      messages(client.events.slice(unknown)).some(
        (message) => message.kind === "error" && message.text === "unknown page",
      ),
    );
  } finally {
    client.close();
  }
}, 20_000);

test("an unsupported scheme does not answer the basic challenge", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    const before = client.events.length;
    client.send(`NAV 0 ${server.origin}/tests/auth`);
    await waitAuth(client, before);
    client.send("AUTH 0 digest nope");
    await client.waitFor(() =>
      messages(client.events.slice(before)).some(
        (message) => message.kind === "error" && message.text === "unsupported scheme",
      ),
    );
    client.send("AUTH 0 basic");
    await waitSwatch(client, before, [255, 0, 0, 255]);
  } finally {
    client.close();
  }
}, 20_000);

test("passes a non-basic challenge through without a prompt", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    const before = client.events.length;
    client.send(`NAV 0 ${server.origin}/tests/auth?scheme=digest`);
    await waitSwatch(client, before, [255, 0, 0, 255]);
    expect(messages(client.events).some((message) => message.kind === "authreq")).toBe(false);
  } finally {
    client.close();
  }
}, 20_000);

test("closing the session unblocks a pending challenge", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    client.send(`NAV 0 ${server.origin}/tests/auth`);
    await waitAuth(client, 0);
    client.send("QUIT");
    await client.waitFor(() => client.closed !== null);
    const next = await openedClient();
    try {
      await handshake(next, "scroll");
      const before = next.events.length;
      next.send(`NAV 0 ${server.origin}/tests/fixture`);
      await next.waitFor(() =>
        frames(next.events.slice(before)).some((frame) => frame.width === 320 && frame.height === 240),
      );
    } finally {
      next.close();
    }
  } finally {
    client.close();
  }
}, 20_000);

test("snapshots the signed-in page after a link click when updates are off", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    const before = client.events.length;
    client.send(`NAV 0 ${server.origin}/tests`);
    await clickArea(client, 0, "/tests/auth");
    await waitAuth(client, before);
    const answered = client.events.length;
    client.send(`AUTH 0 basic ${AUTH_USER}:${AUTH_PASSWORD}`);
    await waitSwatch(client, answered, [0, 0, 255, 255]);
    expect(messages(client.events).filter((message) => message.kind === "authreq")).toHaveLength(1);
    expect(
      messages(client.events).some((message) => message.kind === "error" && message.text === "navigation failed"),
    ).toBe(false);
  } finally {
    client.close();
  }
}, 20_000);

test("a slow sign-in still snapshots the page", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    const before = client.events.length;
    client.send(`NAV 0 ${server.origin}/tests/auth`);
    await waitAuth(client, before);
    await new Promise((resolve) => setTimeout(resolve, 16_000));
    expect(
      messages(client.events).some((message) => message.kind === "error" && message.text === "navigation failed"),
    ).toBe(false);
    const answered = client.events.length;
    client.send(`AUTH 0 basic ${AUTH_USER}:${AUTH_PASSWORD}`);
    await waitSwatch(client, answered, [0, 0, 255, 255]);
    expect(
      messages(client.events).some((message) => message.kind === "error" && message.text === "navigation failed"),
    ).toBe(false);
  } finally {
    client.close();
  }
}, 40_000);

test("signs in from the web client", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    await page.fill("#url", "/tests/auth");
    await page.click("#go");
    await page.waitForFunction((realm) => {
      const dialog = document.querySelector("#auth") as HTMLDialogElement | null;
      const user = document.querySelector("#auth-user") as HTMLInputElement | null;
      return Boolean(
        dialog?.open && user && !user.disabled && document.querySelector("#auth-realm")?.textContent === realm,
      );
    }, AUTH_REALM);
    expect(await page.getAttribute("#auth-pass", "type")).toBe("password");
    await page.fill("#auth-user", AUTH_USER);
    await page.fill("#auth-pass", AUTH_PASSWORD);
    await page.click("#auth-submit");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 1024 || canvas.height !== 768) return false;
      const pixel = canvas.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return pixel?.[0] === 0 && pixel?.[1] === 0 && pixel?.[2] === 255;
    });
    expect(await page.textContent("#status")).not.toContain(AUTH_PASSWORD);
    expect(await page.inputValue("#auth-pass")).toBe("");
    expect(await page.locator("#auth").evaluate((dialog: HTMLDialogElement) => dialog.open)).toBe(false);
  } finally {
    await browser.close();
  }
}, 20_000);

test("shows the signed-in page after clicking Auth when updates are off", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const tests = document.querySelector("#tests") as HTMLButtonElement | null;
      return Boolean(tests && !tests.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    expect(await page.inputValue("#updates")).toBe("off");
    await page.click("#more");
    await page.click("#tests");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(160, 19, 1, 1).data;
      return Boolean(pixel && pixel[0] === 230 && pixel[1] === 230 && pixel[2] === 230 && pixel[3] === 255);
    });
    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("canvas has no box");
    // Auth is the eighth row: top 202, height 26, so the center is y=215.
    await page.mouse.click(box.x + (160 / 1024) * box.width, box.y + (215 / 768) * box.height);
    await page.waitForFunction((realm) => {
      const dialog = document.querySelector("#auth") as HTMLDialogElement | null;
      const user = document.querySelector("#auth-user") as HTMLInputElement | null;
      return Boolean(
        dialog?.open && user && !user.disabled && document.querySelector("#auth-realm")?.textContent === realm,
      );
    }, AUTH_REALM);
    await page.fill("#auth-user", AUTH_USER);
    await page.fill("#auth-pass", AUTH_PASSWORD);
    await page.click("#auth-submit");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const url = document.querySelector("#url") as HTMLInputElement | null;
      if (!canvas || canvas.width !== 1024 || canvas.height !== 768) return false;
      const pixel = canvas.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return Boolean(pixel?.[0] === 0 && pixel?.[1] === 0 && pixel?.[2] === 255 && url?.value.endsWith("/tests/auth"));
    });
    expect(await page.textContent("#status")).not.toContain(AUTH_PASSWORD);
  } finally {
    await browser.close();
  }
}, 20_000);

test("Basic credentials follow document origins across redirects and stay off subresources", async () => {
  const client = await openedClient();
  const seen: [string, string | null][] = [];
  const secret = "member:two: words";
  const header = basicHeader(secret);
  const target = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      seen.push([new URL(req.url).pathname, req.headers.get("authorization")]);
      return new Response("done");
    },
  });
  const site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      const auth = req.headers.get("authorization");
      seen.push([path, auth]);
      if (path === "/leave") return Response.redirect(new URL("/final", target.url));
      if (auth !== header || path === "/reject") {
        return new Response("denied", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Other site"' } });
      }
      return new Response('<img src="/asset">', { headers: { "Content-Type": "text/html" } });
    },
  });
  try {
    await handshake(client);
    const loaded = (path: string) =>
      client.waitFor(() =>
        messages(client.events).some((m) => m.kind === "status" && !m.loading && m.url.endsWith(path)),
      );
    client.send(`NAV 0 ${site.url}private`);
    expect((await waitAuth(client, 0)).realm).toBe("Other site");
    client.send(`AUTH 0 basic ${secret}`);
    await loaded("/private");
    client.send(`NAV 0 ${site.url}leave`);
    await loaded("/final");
    client.send(`NAV 0 ${site.url}reject`);
    await loaded("/reject");
    expect(seen.filter(([path]) => path !== "/favicon.ico")).toEqual([
      ["/private", null],
      ["/private", header],
      ["/asset", null],
      ["/leave", header],
      ["/final", null],
      ["/reject", header],
    ]);
    const since = client.events.length;
    client.send(`NAV 0 ${site.url}again`);
    expect((await waitAuth(client, since)).realm).toBe("Other site");
    client.send("AUTH 0 basic");
    await loaded("/again");
  } finally {
    client.close();
    site.stop(true);
    target.stop(true);
  }
}, 20_000);
