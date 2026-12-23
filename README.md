# Page Render Protocol

PRP is a draft WebSocket protocol for viewing and controlling pages in a remote browser. The first implementation will pair a Bun server with a standards-based HTML5 client that the same server serves. Flashwright will control the remote browser.

The repository is in the planning phase.

- [PRP v1 draft](docs/PROTOCOL.md) defines the wire protocol.
- [Server architecture](docs/SERVER.md) describes the Bun service, Flashwright integration, and session lifecycle.
- [Protocol implementation plan](docs/IMPLEMENTATION_PLAN.md) maps the draft to server and web client behavior, records proposed wire decisions, and defines milestones.
- [Test plan](docs/TEST_PLAN.md) specifies how to verify the protocol, compare rendered canvas pixels, and test packaged releases.
- [Distribution plan](docs/DISTRIBUTION.md) covers the Docker image and native server executables.

The web client will live in `src/client/`. The root `clients/` directory is reserved for native clients and their shared support code.
