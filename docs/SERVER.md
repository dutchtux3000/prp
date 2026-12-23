# PRP server architecture

This is the proposed design for the first implementation. See the [PRP v1 draft](PROTOCOL.md) for wire rules and the [implementation plan](IMPLEMENTATION_PLAN.md) for scope and sequencing.

## Repository layout

| Path | Planned responsibility |
| --- | --- |
| `src/server/` | TypeScript Bun entry point, HTTP and WebSocket transport, session and page state, Flashwright adapter, rendering, and transfers. |
| `src/client/` | Framework-free HTML5 web client. Draw remote page pixels into a visible `<canvas>` with a 2D context. Client logic may be authored in TypeScript and bundled to browser JavaScript. |
| `src/protocol/` | Proposed shared TypeScript wire parsing, formatting, and message types. Keep it portable across Bun and browsers. |
| `clients/` | Native clients organized by OS, including the existing `clients/dos/` directory, and shared native support under `clients/lib/`. |

## One service and origin

Use one `Bun.serve()` listener for the web shell, PRP connection, and file transfers. The route names below are proposed service conventions. The PRP wire commands remain those defined by the spec and any accepted amendments. [Bun HTTP server](https://bun.com/docs/runtime/http/server), [Bun WebSockets](https://bun.com/docs/runtime/http/websockets)

| Route | Responsibility |
| --- | --- |
| `GET /` and `GET /assets/…` | Serve the HTML shell and built JavaScript, CSS, and static assets. |
| `GET /prp` with WebSocket upgrade | Carry PRP control messages and binary images on one connection per session. |
| `GET /transfers/download/…` | Stream a file through an active session's download grant. |
| `POST /transfers/upload/…` | Proposed later endpoint for the negotiated `upload` feature. |
| `GET /healthz` | Report server readiness, including whether the browser can accept sessions. |

The web shell derives its socket URL from the current origin and uses `ws:` on HTTP and `wss:` on HTTPS. Transfers use same-origin HTTP(S). A deployment can terminate TLS at a reverse proxy that forwards upgrades and streams. Keep the listener address, port, browser path, resource limits, and allowed browser destinations configurable.

## Browser and session ownership

- Start with one supervised headless Chromium process controlled by the Flashwright library. Create a fresh browser context for each established PRP session and a Flashwright page for each PRP page ID. The initial page starts at `about:blank`. Treat a context as the boundary for cookies and storage, and keep page IDs scoped to the session. Flashwright uses Playwright browser builds. Validate the library under Bun before committing to the runtime packaging. [Flashwright repository](https://github.com/xcodebeast/flashwright)
- Keep the negotiated settings on the session. Keep viewport, scale, scroll position, URL, title, history, focus, and current render state on each page. The adapter translates navigation, input, and resize requests into browser operations and sends browser events back to the session.
- Give each connection an ordered command dispatcher and a single outbound writer. Queue complete `FRAME` and `TEST` header-and-binary pairs, plus complete `MAP` and `PAGES` batches. Under backpressure, coalesce stale render work before sending its header and bound pending bytes. If a pair cannot finish, close the connection. Invalidate outdated capture work when the page changes or closes.
- Capture only the current viewport. Derive `MAP` regions and `FOCUS` from the same page state as the frame and clip regions to the viewport. Keep viewport-space coordinates consistent when the client scales the rendered image for display.
- Store session state in memory for the first release. On socket close or `QUIT`, revoke transfer grants, cancel active streams, stop queued work, and dispose of the context. On browser failure, terminate affected sessions and recover readiness after Chromium restarts. On server shutdown, stop upgrades, send `SHUTDOWN` where possible, and bound the time allowed for cleanup. Add retained contexts only when `resume` is implemented.

## Deployment boundaries

- Start local development on loopback. For remote use, put the service behind deployment-level access control and TLS, validate browser WebSocket origins, and define an explicit access policy for native clients that omit the `Origin` header. The optional PRP `auth` feature handles remote page authentication.
- Run Chromium with OS sandboxing enabled and apply browser egress restrictions to navigation, redirects, and subresources. Deny access to the host, private networks, and infrastructure endpoints by default. Keep browser state and temporary transfer files scoped to the session.
- Generate opaque, high-entropy session IDs and transfer grants. Bind transfers to the live session on the server and cancel them on either HTTP or WebSocket disconnect. Apply limits to session and page counts, viewport sizes, message and queue sizes, and transfer volumes.
- Keep operational logs focused on lifecycle events and failures. Exclude typed text, credentials, and transfer URLs from logs.
