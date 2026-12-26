import type { RemoteSession } from "./browser";

export const DEFAULT_RESUME_TTL_MS = 60_000;

export type ResumedPage = {
  id: number;
  width: number;
  height: number;
  textFocus: boolean;
};

export type ResumedBrowser = {
  remote: RemoteSession;
  pages: Map<number, ResumedPage>;
  scale: number;
};

type Release = (reason: string) => Promise<void>;

export type ResumeAction =
  | { action: "hold"; release: Release }
  | { action: "park" }
  | { action: "discard" };

type Entry = {
  id: string;
  origin: string;
  remote: RemoteSession;
  pages: Map<number, ResumedPage>;
  scale: number;
  drain: Promise<void>;
  expiresAt: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  release: Release | null;
  claim: Promise<void>;
};

export class ResumeRegistry {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly ttlMs: number) {}

  has(id: string): boolean {
    return this.entries.has(id);
  }

  remember(id: string, origin: string, remote: RemoteSession, release: Release): void {
    this.entries.set(id, {
      id,
      origin,
      remote,
      pages: new Map(),
      scale: remote.viewportScale,
      drain: Promise.resolve(),
      expiresAt: null,
      timer: null,
      release,
      claim: Promise.resolve(),
    });
  }

  notePages(id: string, pages: Map<number, ResumedPage>, scale: number): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.pages = pages;
    entry.scale = scale;
  }

  park(id: string, pages: Map<number, ResumedPage>, scale: number, drain: Promise<void>): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.pages = pages;
    entry.scale = scale;
    entry.drain = drain;
    entry.release = null;
    entry.expiresAt = Date.now() + this.ttlMs;
    entry.timer = setTimeout(() => {
      void this.expire(id);
    }, this.ttlMs);
  }

  hold(id: string, release: Release, pages: Map<number, ResumedPage>, scale: number): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    entry.expiresAt = null;
    entry.release = release;
    entry.pages = pages;
    entry.scale = scale;
    entry.drain = Promise.resolve();
  }

  async claim(
    id: string,
    origin: string,
    decide: (held: ResumedBrowser) => ResumeAction,
    reason = "resumed",
  ): Promise<ResumedBrowser | null> {
    const entry = this.entries.get(id);
    if (!entry || entry.origin !== origin) return null;
    let releaseClaim!: () => void;
    const gate = new Promise<void>((done) => {
      releaseClaim = done;
    });
    const previous = entry.claim;
    entry.claim = gate;
    await previous;
    try {
      if (!this.entries.has(id) || entry.origin !== origin) return null;
      if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
        await this.expire(id);
        return null;
      }
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      entry.expiresAt = null;
      if (entry.release) await entry.release(reason);
      await entry.drain;
      if (!this.entries.has(id)) return null;
      const held = { remote: entry.remote, pages: entry.pages, scale: entry.scale };
      const decision = decide(held);
      if (decision.action === "discard") {
        this.discard(id);
        return held;
      }
      if (decision.action === "park") {
        this.park(id, held.pages, held.scale, Promise.resolve());
        return null;
      }
      this.hold(id, decision.release, held.pages, held.scale);
      return held;
    } finally {
      releaseClaim();
    }
  }

  async discardFailedResume(id: string, origin: string): Promise<void> {
    // Serialize with takeovers and wait for any parked commands before disposal.
    const held = await this.claim(id, origin, () => ({ action: "discard" }), "resume failed");
    await held?.remote.close().catch(() => {});
  }

  discard(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    this.entries.delete(id);
  }

  async closeAll(): Promise<void> {
    const entries = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(
      entries.map(async (entry) => {
        if (entry.timer) clearTimeout(entry.timer);
        await entry.drain.catch(() => {});
        if (!entry.release) await entry.remote.close().catch(() => {});
      }),
    );
  }

  private async expire(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry || entry.release || entry.expiresAt === null) return;
    this.entries.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    console.info(`prp session ${id.slice(0, 8)} expired`);
    await entry.drain.catch(() => {});
    await entry.remote.close().catch(() => {});
  }
}
