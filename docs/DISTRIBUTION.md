# PRP server distribution plan

Ship two forms of the same Bun service. A Linux Docker image will contain the app, browser, and browser system dependencies. Native releases will contain a PRP server executable with embedded web assets and a documented way to provision a compatible Chromium build.

## Shared build inputs

- Pin Bun, Flashwright, and the matching Chromium revision. Record the versions in release metadata and use the same dependency lockfile across distribution paths.
- Build the HTML5 client assets first and emit browser JavaScript from any client TypeScript. Serve that output from the Bun application in every distribution.
- Verify Flashwright as a library under the chosen Bun version, both in source mode and after compilation. The upstream README describes Bun test-runner usage and lists a Node.js requirement. Treat clean-host library launch, browser asset discovery, and any helper processes as compatibility checks. If compilation needs Flashwright runtime files alongside the executable, include them in the release archive and document their layout. [Flashwright repository](https://github.com/xcodebeast/flashwright)

## Docker image

1. Use a multi-stage build with a pinned Bun build stage and a supported glibc-based Linux runtime. Build the client, package the server, and provision the tested Chromium revision and its Linux dependencies during the image build.
2. Run the server and browser as a non-root user. Keep Chromium sandboxing enabled and verify the required container profile and shared memory settings on a target Docker host. Keep browser profiles and transfer scratch space writable only where needed. [Playwright Docker guidance](https://playwright.dev/docs/docker)
3. Listen on one configurable container port for the web shell, PRP upgrades, transfers, and health. Publish the port to loopback in the default local run instructions. Use an init process or verified equivalent for browser child reaping, and verify that container stop triggers orderly session cleanup.
4. Publish versioned images for `linux/amd64` and `linux/arm64` after native smoke tests on each architecture. A user should be able to pull and start the image, open the web UI on the published port, and render a page without provisioning Chromium on the host. [Docker multi-platform builds](https://docs.docker.com/build/building/multi-platform/)

## Native executables

Use Bun's executable compiler for the TypeScript entry point. Embed the built HTML, JavaScript, and CSS so the executable can serve the web UI independently of the working directory. The executable contains Bun. Provision Chromium separately through a documented install step or a verified platform-specific browser bundle. Resolve its path consistently and report a missing or incompatible browser at startup. [Bun executable and asset embedding documentation](https://bun.com/docs/compiler/executables)

| Platform | Initial release target | Additional target after verification |
| --- | --- | --- |
| Linux | `bun-linux-x64` (glibc) | `bun-linux-arm64` (glibc). Required by the ARM64 Docker build if it ships the compiled server. |
| macOS | `bun-darwin-arm64` | `bun-darwin-x64` for Intel Macs. |
| Windows | `bun-windows-x64` with an `.exe` artifact | `bun-windows-arm64`. |

Build archives and checksums per target. Document supported OS versions, browser provisioning, launch and configuration, and any signing requirements. Cross-compilation can produce an artifact, but publishing a supported target requires a run on that OS and architecture with the provisioned browser.

## Distribution acceptance

- On a clean Docker host, pull and start the released image with a published port and wait for readiness. From the served UI, establish a PRP session, render and interact with a fixture, and complete a download. Stop the container and verify shutdown and browser cleanup.
- On a clean machine for each published native target, provision Chromium as documented and launch the executable from a different working directory. Confirm it serves the embedded client and opens a working PRP session without a separate Bun install. Exercise rendering, input, and transfer cancellation. Verify that missing-browser startup fails with a clear message.
