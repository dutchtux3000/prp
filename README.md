# Page Render Protocol

PRP is a draft WebSocket protocol for viewing and controlling pages in a remote browser. This repository is a Bun server and a standards-based HTML5 client that the same process serves. Flashwright controls the remote Chromium.

- [PRP v1 draft](docs/PROTOCOL.md) defines the wire protocol.
- [Server architecture](docs/SERVER.md) describes the Bun service, Flashwright integration, and session lifecycle.
- [Protocol implementation plan](docs/IMPLEMENTATION_PLAN.md) maps the draft to server and web client behavior, records proposed wire decisions, and defines milestones.
- [Test plan](docs/TEST_PLAN.md) specifies how to verify the protocol, compare rendered canvas pixels, and test packaged releases.
- [Distribution plan](docs/DISTRIBUTION.md) covers the Docker image and native server executables.

The web client lives in `src/client/`. The root `clients/` directory is reserved for native clients and their shared support code.

## Developer setup

Use Bun 1.5.0, `flashwright@1.64.1-flashwright.22`, and Chromium 159.0.8154.6 (Playwright revision 1255, headless shell). The lockfile pins those packages. A global Playwright looks for a different Chromium; install and launch the browser from this repository.

```sh
bun --version   # must print 1.5.0
bun install
bunx playwright install chromium
```

On a fresh Linux host, Chromium also needs its system libraries. On Debian or Ubuntu that is `bunx playwright install-deps chromium`. The server launches Chromium with the sandbox enabled, so the host must allow user namespaces.

Start the server from the repository root:

```sh
bun run start
```

That listens on `http://127.0.0.1:4173`. Open that URL for the web client. `GET /healthz` returns `{"ok":true}` when Chromium is ready. Fixture pages are under `/tests`. The lab Basic-auth page is `/tests/auth` (user `ada`, password `secret prp`, realm `PRP Lab. User ada. Password secret prp`).

The process reads HTML, CSS, and the browser bundle when it starts. After a client or server change, restart `bun src/server/main.ts`.

### Environment and `prp.toml`

| Variable | Default | Role |
| --- | --- | --- |
| `PORT` | `4173` | Listen port. `0` picks a free port. |
| `HOST` | `127.0.0.1` | Bind address. `0.0.0.0` and `::` listen on every interface; page origins still use `127.0.0.1`. |
| `PRP_LOAD_DELAY_MS` | `2000` | Wait after a document `load` before the settled snapshot. |
| `PRP_SEARCH_ENGINE` | `https://duckduckgo.com/search?q=` | Search URL for words typed in the URL bar, used only when `prp.toml` is absent. |
| `PRP_RENDER_ZOOM` | unset | Set to `1` for render zoom when `prp.toml` is absent. Otherwise zoom is CSS. |
| `PRP_TRUSTED_PROXY` | unset | Immediate proxy IP. Required together with `PRP_PUBLIC_ORIGIN`. |
| `PRP_PUBLIC_ORIGIN` | unset | Canonical public origin, no trailing slash. Required together with `PRP_TRUSTED_PROXY`. |

`GET /config` is the settings page. The first save writes `prp.toml` in the working directory. When that file exists, startup uses its `search_engine` and `zoom` and ignores `PRP_SEARCH_ENGINE` and `PRP_RENDER_ZOOM`. Restart the server after editing the file.

### Tests and checks

```sh
bun test
bun run typecheck
bun run format:check
```

`bun test` starts its own servers. A web UI change needs a Playwright end-to-end test. Do not add Docker to `bun test`.

## Docker

The image is `linux/amd64`. It contains the compiled server, the Flashwright runtime beside it, and the pinned Chromium. The process listens on `0.0.0.0:4173` inside the container. Publish that port on the host loopback. Chromium needs a 1g `/dev/shm` and the seccomp profile in `docker/seccomp_profile.json` (Docker's default plus the user-namespace calls the sandbox uses). `tini` is PID 1.

Build and run from this directory:

```sh
docker build -t prp:local .
docker run --rm --name prp \
  --shm-size=1g \
  --security-opt seccomp=docker/seccomp_profile.json \
  -p 127.0.0.1:4173:4173 \
  prp:local
```

`bun run image` is the same `docker build`. Then open `http://127.0.0.1:4173`. Stop the container with Ctrl-C, or `docker stop prp` from another terminal.

Rebuild the image after source changes. A container already named `prp` keeps the code it was started with.

## Docker Compose

`docker-compose.yml` builds the same `prp:local` image, names the container `prp`, publishes `127.0.0.1:4173`, sets `/dev/shm` to 1g, and applies the seccomp profile.

```sh
docker compose up --build
```

Open `http://127.0.0.1:4173`. Stop with Ctrl-C, or:

```sh
docker compose down
```

Use `--build` so Compose rebuilds from the current source. `docker compose up` without `--build` reuses an existing `prp:local` image.
