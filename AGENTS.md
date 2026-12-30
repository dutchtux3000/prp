# PRP agent rules

Follow `docs/PROTOCOL.md` for the wire. `docs/SERVER.md`, `docs/IMPLEMENTATION_PLAN.md`, `docs/TEST_PLAN.md`, and `docs/DISTRIBUTION.md` describe the server, the plan, the tests, and packaging. Do not edit `README.md` or those planning docs unless the user asks. Change `docs/PROTOCOL.md` only when the user asks for a protocol change, and implement that change in the same piece of work.

Do not claim full v1 conformance. Do not start packaging, image publishing, native builds, or a Docker or `dist/prp` rebuild unless the user asks. Listing `MAP` areas in the status line stays parked until the user asks.

## Runtime

Pin Bun 1.5.0, `flashwright@1.64.1-flashwright.22`, and Chromium 159.0.8154.6 (Playwright revision 1255, headless shell). Import `playwright` from this repo. A script that imports a global Playwright looks for the wrong Chromium. Launch the server browser with `chromiumSandbox: true`. Leave Playwright's `--disable-dev-shm-usage`.

The client HTML, CSS, and browser bundle are loaded when the process starts. A running `bun src/server/main.ts`, or a container named `prp` on port 4173, keeps the old code. Do not kill that process. Tell the user to restart it.

## Browser

`scale` on `HELLO`, `PREFER`, and `VIEW` is session zoom, not device pixel density. There is no `ZOOM` command. Draw zoom with CSS `documentElement.style.zoom` unless `prp.toml` sets `zoom = "render"`, or that file is absent and `PRP_RENDER_ZOOM=1`. Render zoom lays the page out at viewport/scale and scales the picture back. A `prp.toml` on disk overrides `PRP_RENDER_ZOOM` and `PRP_SEARCH_ENGINE`. Keep `deviceScaleFactor` at 1. The frame stays one pixel per viewport pixel. Zoom does not recreate the context, cancel auth, or revoke downloads and uploads. On resume, check the `HELLO` width, height, and scale, and do not apply them over the pages already open.

Allow any `http` or `https` URL. Resolve a relative path against the PRP origin. Allow `about:blank`. Reject `file:`, `javascript:`, and a URL that embeds a username or password. Intercept Basic auth only for document navigations on this server. Let Chromium load other sites, including redirects and subresources. Keep download and upload grants same-origin.

Report a normal Chrome user agent for the pinned build, not `HeadlessChrome`. In the client hints, rename the `HeadlessChrome` brand to `Google Chrome` and keep the grease token this headless shell already sends. `navigator.webdriver` stays false. Do not add more fingerprint hiding. Sites can still show a robot check.

A click or button-up on a same-page link returns before the document route runs. Wait, without a CDP command, until that route starts or the URL changes, then wait for the route. Modifier keys stay down through that wait. Presses that do not navigate wait about 50ms. Downloads still return on "Download is starting". `DOWN` and `MOUSE` do not take that wait.

`PREFER` applies once, at the end of the handshake. Picture, update, and popup changes need a new connection. Resume keeps the browser and applies the new connection's preferences.

## Web client

The default remote viewport is 1024×768, drawn at the same CSS size. Protocol zoom defaults to 1. Socket tests that send `HELLO 1 320 240 1` stay 320×240.

Settings commit on Apply. Cancel and Escape discard the form. Picture, updates, and popups reconnect and keep the session. Viewport and map boxes apply immediately and do not reconnect. Do not replace a URL the user is still editing when a status line arrives.

The auth dialog shows the server realm string and nothing copied from the client. The lab realm is `PRP Lab. User ada. Password secret prp`. After a Basic answer, including a wrong password or an empty cancel, snapshot that page even when updates are off. The 15 second navigation timer does not run while the challenge is pending. `STOP` cancels a pending Basic challenge for that page and ends the timer. The load that was waiting sends the one snapshot.

The Network panel is client-only. It records from connect, even while closed. In, Out, and Images start checked. Connect and disconnect notes stay visible. Keep the newest 200 rows and revoke blob URLs when a row is dropped. An `AUTH` line includes the password.

Map boxes (`#show-map`) start off. The overlay does not take pointer events. A link (`a`) uses the hand cursor. Text-like controls use the caret: `input`, `textarea`, `text`, `password`, `email`, `search`, `url`, `number`, `tel`, `date`, `time`, `datetime-local`, `month`, and `week`. Other controls stay on the crosshair.

An input's map type is its input type (`text`, `file`, `checkbox`, and so on). A `button` element stays `button`. `textarea` and `select` keep those names. Skip controls with an empty box, including a hidden input.

Test pages live in `src/server/pages/` and are served under `/tests`. The session still starts on `about:blank`. Download bytes stay at `/files/hello.txt` and `/files/slow/…`. `/tests/stall` blocks document load on a script that never finishes. It is not linked from the test index.

## Tests

Run `bun test`. A web UI change needs a Playwright end-to-end test. Bun 1.5.0 ignores `bunfig.toml` `[test] timeout`, so pass an explicit third-argument timeout (`20_000`, or `40_000` when the test sleeps past 15 seconds). Tests in one file run at the same time and share one server. Do not add Docker to `bun test`.

Keep the fixture swatches intact. The auth swatch at (40, 40) stays the color block. Web clicks use viewport ratios; the default denominator is 1024×768.

Delete temporary probes. Do not leave Chromium or containers running.

## Current code

One Bun process is the whole server. `src/server/main.ts` reads `PORT` (default 4173), `HOST` (default `127.0.0.1`), and `PRP_LOAD_DELAY_MS` (default 2000). When `prp.toml` exists in the working directory, startup uses its `search_engine` and `zoom` and ignores `PRP_SEARCH_ENGINE` and `PRP_RENDER_ZOOM`. A missing file leaves those variables in effect. The file is created on the first save from `/config`, not at startup. `main.ts` calls `startServer` in `src/server/serve.ts`. `0.0.0.0` and `::` bind all interfaces, but page origins use `127.0.0.1` on that port.

`serve.ts` is the HTTP and WebSocket front. `GET /` is the web client. `/assets/client.css` and `/assets/client.js` are the client stylesheet and the browser bundle. `/healthz` returns `{ ok: true }`. `/prp` upgrades to a WebSocket. `GET /config` and `POST /config` are the settings page. `src/server/config-page.ts` fills `src/server/views/config.html` with `@warblerjs/view` 0.7.0. The template is compiled once when the process loads. Do not turn on that package's Tailwind or Sass hooks, and do not serve the template as a static page. `POST` writes `prp.toml` with a comment on each setting. This is not a protocol command. `/tests` and the pages under it come from `src/server/pages/`, except `/tests/auth`, which `src/server/auth.ts` generates. `/files/hello.txt` and `/files/slow/…` are download bytes. `/transfers/download/…` and `/transfers/upload/…` are session grants. Other paths are 404.

The browser JavaScript is not read from disk at request time. `src/server/client-bundle.ts` is a Bun macro: `bun build --target=browser` runs while the server is loading, and the source is inlined. Do not call `Bun.build` from inside that macro. HTML and CSS are text imports. A compiled binary must not `Bun.file` the client through `import.meta.dir`.

`src/protocol/` is the wire, shared by the server and the tests. `line.ts` splits one LF-terminated line. `parse.ts` and `format.ts` turn lines into typed messages. `assemble.ts` (`InboundAssembler`) pairs a `FRAME` or `TEST` header with the next binary payload and collects a `MAP` until its `AREA` lines arrive. `messages.ts` holds the message types. `png`, `jpeg`, and `gif` are implemented. `gip`, `abm`, `abm3`, and `ab8` are example tokens.

`src/server/session.ts` (`PrpSession`) owns one socket. The handshake is `HELLO`, then `FEATURES`, `FORMATS`, and `PREFER`, then `READY`. The server answers `SESSION`, `FEATURES`, `FORMATS`, then one `PAGE 0` on `about:blank` for a new session. A feature is on only when the client offers it. The order is `scroll`, `multipage`, `newpage`, `search`, `updates`, `partial`, `upload`, `auth`, `resume`. `RELOAD` and `STOP` have no feature flag. Known preferences are `format`, `colors`, `quality`, `dither`, `scale`, `updates`, and `newpage`. `src/server/levels.ts` applies the picture and zoom keys for every session, and applies `updates` and `newpage` only when the client offered that feature. Live `PREFER` lines after `READY` are ignored.

Most commands run on one queue so navigations cannot overlap. `AUTH` is handled immediately. The document route is waiting for it, and queueing it behind that navigation would deadlock. `STOP` is handled immediately too. It stops document loading for that page, ends the navigation timer and the settling delay, and does not send `navigation failed`. `LIST` is accepted. The web client does not send `LIST` and does not start `PING`; it answers a server `PING` with `PONG`.

`src/server/browser.ts` is one Chromium for the process (`BrowserPool`) and one context per session (`RemoteSession`). A context is the cookie and storage boundary. Page ids start at 0, are not reused, and stop at 8. `NEWPAGE` and `CLOSE` need `multipage`. The last page cannot be closed. Popup policy is `allow` (default), `block`, or `samepage`, and `newpage` must be negotiated for that preference. Keys the server accepts are enter, backspace, tab, escape, arrows, pageup, pagedown, home, end, delete, space, shift, ctrl, alt, meta, letters `a` through `z`, and digits `0` through `9`. The web client sends keys only while a remote text field is focused. Space is `KEY space`. A letter or digit with Ctrl, Alt, or Meta is a `KEY` line. Other text stays `TYPE`. At Level 2, pointer gestures are `DOWN`, throttled `MOUSE`, and `UP`. That client does not also send `CLICK` for the same gesture. Level 1 sends `CLICK` and does not send `DOWN`, `MOUSE`, or `UP`. `CLICK` remains a whole press. Click count is 1, 2, or 3. Modifiers are `shift`, `ctrl`, `alt`, and `meta`, in that order, and are repeated on every line of a gesture. The server holds them only for that command. `UP` outside the viewport still releases the button.

`src/server/outbound.ts` writes the socket. A `FRAME` or `TEST` header and its binary body are queued as a pair so nothing lands between them. `send` returning -1 is backpressure, and 0 means the payload was dropped. WebSocket idle time is 120 seconds and the max payload is 1MB. Ordinary HTTP keeps Bun's 10 second idle timeout. `server.timeout(req, 0)` is used for `/files/slow/…` and granted transfers.

Pictures go through `src/server/png.ts`, `src/server/palette.ts`, `src/server/gif.ts`, and `src/server/codec.ts`. JPEG uses `jpeg-js` 0.4.4. GIF uses `gifenc` 1.0.3 and is one still image. The server picks the palette, then `gifenc` writes the file. Quality applies only to JPEG and defaults to 75 when the preference is missing or invalid. The web client sends 90 until the user changes it. Colors are 2, 16, 216, or 256. Dither `n`, `d`, or `p` applies only when colors are set. With no color count, a GIF keeps every color when there are at most 256, and otherwise uses the 256-color palette with nearest dither. `TEST` renders `/tests/article` outside the session at the client's width and height, or 640×480 when the size is omitted, using the session's quality, colors, and dither. `src/server/test-image.ts` is the 1×1 PNG used by the codec probe helper.

Search lives on the remote page: case-insensitive, non-overlapping, document order, with input and textarea values included. The current match is a DOM selection, so it shows up in the capture. `/tests/search` must not set `::selection { background: transparent }`.

Updates, when negotiated, watch DOM mutations and push at the chosen rate. `on` is 4 per second. An integer 1 through 30 is that many per second. `REFRESH` is a base command. It takes one snapshot of the loaded page and does not send `CHANGED`, including when `updates` was not negotiated. With updates off, a snapshot still follows navigation, reload, input that changes the page, and a Basic answer. After a document `load` event, that snapshot waits `PRP_LOAD_DELAY_MS` (default 2 seconds) so the picture is the settled page. `STOP` ends that wait and snapshots the current document. A click, key, or other command that does not load a document does not wait. When updates are on, the snapshot stays at load and later changes use `CHANGED`. Browser tests pass `loadDelayMs: 0`. `/tests/settle` is the fixture for that wait and is not linked from the test index.

Downloads and uploads are in `src/server/downloads.ts`, `src/server/uploads.ts`, and `src/server/files.ts`. The proof file is `hello prp\n`. An upload is a raw POST, capped at 32 MiB, to a one-time grant. The wire size of a download is always 0.

Resume is `src/server/resume.ts`. The session id is the bearer. A clean `QUIT` or a server shutdown discards it. Any other close parks it for 60 seconds when `resume` was negotiated. A new socket with that id keeps the browser, renegotiates features and preferences, and does not apply the new `HELLO` viewport or zoom. Unknown, expired, and mismatched ids all fail as `resume failed`.

`src/client/` is one page: `index.html`, `client.css`, and `main.ts`. No framework. Settings has a Usage control, Level 2 by default. Level 1 offers only `scroll`, sends picture and zoom preferences, clicks with `CLICK`, moves a page with `SCROLL` (including Page Up and Page Down), and takes a new picture with `REFRESH`. Both levels send `STOP` to stop a load. Level 2 offers `scroll multipage newpage search updates partial upload auth resume` and keeps the pointer, keys, find bar, tabs, reconnect, updates, popups, and map boxes. Words in the URL bar go to the search engine in `prp.toml`. The default is `https://duckduckgo.com/search?q=`. A path, `about:blank`, or an `http` or `https` URL is sent as written. The header is Back, Forward, Reload, Stop, the URL bar, Tests, Config, Settings, Refresh, Test PNG, Test JPEG, or Test GIF, Reconnect, and Network. Find sits under that. Tabs and New sit above the canvas. Scrollbars sit beside the canvas. The status line shows the short session id, status, title, focus, map count, test result, and changed. Downloads and uploads are lists under the network panel. Settings and sign-in are dialogs. The canvas keeps a backing store per page and blits the active page. Each page stores its `AREA` list. The status map line is only the count.

`tests/` is `bun test`. `tests/socket.ts` is the line client. `tests/png.ts` decodes frames. `tests/protocol.test.ts` and `tests/outbound.test.ts` do not need a browser. The other files start a server on port 0 and, where the name says so, drive the web client with Playwright. Files in one test file share that server.

`clients/` is reserved for native clients and is not part of this server. `scripts/compile.ts` writes `dist/prp` and copies `playwright-core` beside it. Chromium is not inside the binary. `Dockerfile` and `docker-compose.yml` build a linux/amd64 image tagged `prp:local`, published on `127.0.0.1:4173`, with the sandbox seccomp profile and a 1g `/dev/shm`. That image and `dist/prp` are older than the current source. Do not treat them as up to date.

Last full `bun test` on this tree was 170 pass and 0 fail. Re-run it after a change that touches the wire, the browser, or the client. Do not record a new count here until you have run the suite.
