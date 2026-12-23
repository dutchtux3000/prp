import { join } from "node:path";

// Bundle-time only. `serve.ts` imports this with `{ type: "macro" }`, so the
// browser JavaScript is inlined into both `bun` runs and the compiled executable.
// `Bun.build` deadlocks inside a macro; the CLI build does not.
export function browserClientSource(): string {
  const entry = join(import.meta.dir, "../client/main.ts");
  const result = Bun.spawnSync({
    cmd: ["bun", "build", entry, "--target=browser", "--format=esm"],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    const detail = result.stderr.toString().trim();
    throw new Error(detail || "client build failed");
  }
  return result.stdout.toString();
}
