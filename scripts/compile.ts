import { cpSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { BunPlugin } from "bun";

// Compiled layout, kept next to the executable (not node_modules):
//   prp
//   playwright-core/   Flashwright core (package.json, browsers.json, lib helpers)
// Chromium is not embedded. The executable resolves it from PLAYWRIGHT_BROWSERS_PATH
// or ~/.cache/ms-playwright and reports a missing or incompatible browser at startup.
//
// Playwright optionally requires BiDi, Electron, and Vite. Chromium sessions do not
// load them. Stub those specifiers so the executable can compile without the packages.
const optionalSpecifier = /^(chromium-bidi\/|electron(?:\/|$)|vite(?:\/|$))/;
// coreBundle.js uses __dirname for packageRoot and the webp helper. Point every
// one of those at the sidecar copied next to the executable.
const playwrightLibDir =
  'require("path").join(require("path").dirname(process.execPath),"playwright-core","lib")';

const embedPlaywrightRuntime: BunPlugin = {
  name: "embed-playwright-runtime",
  setup(build) {
    build.onResolve({ filter: optionalSpecifier }, (args) => ({
      path: args.path,
      namespace: "optional-playwright-dep",
    }));
    build.onLoad({ filter: /.*/, namespace: "optional-playwright-dep" }, () => ({
      contents: "module.exports = {};\n",
      loader: "js",
    }));
    build.onLoad({ filter: /[/\\]playwright-core[/\\]lib[/\\]coreBundle\.js$/ }, async (args) => {
      const contents = await Bun.file(args.path).text();
      const found = contents.split("__dirname").length - 1;
      if (found !== 3) throw new Error(`expected 3 __dirname uses in coreBundle.js, found ${found}`);
      return { contents: contents.replaceAll("__dirname", playwrightLibDir), loader: "js" };
    });
  },
};

const entry = process.argv[2] ?? "src/server/main.ts";
const outfile = process.argv[3] ?? "dist/prp";

const result = await Bun.build({
  entrypoints: [entry],
  compile: {
    target: "bun-linux-x64",
    outfile,
  },
  plugins: [embedPlaywrightRuntime],
});

if (!result.success) {
  for (const log of result.logs) console.error(log.message ?? log);
  process.exit(1);
}

const outfilePath = resolve(outfile);
const coreDest = join(dirname(outfilePath), "playwright-core");
mkdirSync(dirname(outfilePath), { recursive: true });
cpSync(resolve("node_modules/playwright-core"), coreDest, { recursive: true, dereference: true });
console.log(outfilePath);
