import { expect, test } from "bun:test";
import { startServer } from "../src/server/serve";

const trustedProxy = "127.0.0.1";
const publicOrigin = "https://prp.example:8443";

function connects(backend: string, origin?: string): Promise<boolean> {
  const headers: Record<string, string> = {
    "X-Forwarded-For": trustedProxy,
    "X-Forwarded-Proto": "https",
    "X-Forwarded-Host": "prp.example:8443",
  };
  if (origin !== undefined) headers.Origin = origin;
  return new Promise((resolve) => {
    // The DOM constructor type omits Bun’s headers option.
    const BunSocket = WebSocket as typeof WebSocket & (new (url: string, options: Bun.WebSocketOptions) => WebSocket);
    const socket = new BunSocket(backend.replace("http:", "ws:") + "/prp", { headers });
    socket.onopen = () => {
      socket.close();
      resolve(true);
    };
    socket.onerror = () => resolve(false);
  });
}

test("proxy configuration requires an IP and exact public origin together", async () => {
  await expect(startServer({ publicOrigin })).rejects.toThrow("PRP_TRUSTED_PROXY");
  await expect(startServer({ trustedProxy })).rejects.toThrow("PRP_PUBLIC_ORIGIN");
  for (const invalid of ["https://user@site", "https://site/path", "https://site?q", "file:///tmp"]) {
    await expect(startServer({ trustedProxy, publicOrigin: invalid })).rejects.toThrow("PRP_PUBLIC_ORIGIN");
  }
});

test("proxy upgrades check the socket peer and public origin independently of forwarded headers", async () => {
  for (const peer of [trustedProxy, "127.0.0.2"]) {
    const server = await startServer({ trustedProxy: peer, publicOrigin });
    try {
      expect(await connects(server.origin, publicOrigin)).toBe(peer === trustedProxy);
      expect(await connects(server.origin)).toBe(peer === trustedProxy);
      for (const invalid of [
        server.origin,
        "http://prp.example:8443",
        "https://prp.example",
        "https://other.example:8443",
        "null",
      ]) {
        expect(await connects(server.origin, invalid)).toBe(false);
      }
    } finally {
      await server.stop();
    }
  }
}, 20_000);
