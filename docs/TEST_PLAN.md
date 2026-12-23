# PRP server and web client test plan

The first release must prove that a page rendered by Flashwright-controlled Chromium reaches the web client over PRP and appears correctly in its visible HTML5 canvas. Run the tests through the same-origin UI and WebSocket endpoint described in the [server architecture](SERVER.md). Use the [implementation plan](IMPLEMENTATION_PLAN.md) to determine which capabilities are in scope for each milestone.

## Rendering fixtures and expected pixels

Use a local deterministic page with an opaque background, four distinct color regions, markers at known viewport coordinates, a marker below the initial viewport, and a focusable control that changes a region's color on click or input. Fix the fixture's layout, viewport, and scale. Use static assets and disable animation so the expected image is stable. Compute expected colors and marker positions from the fixture layout. The incoming PRP image can help diagnose failures after comparison with those independent expectations.

For the baseline fixture, use a 320 × 240 viewport at scale 1. Place red, green, blue, and yellow swatches with interior sample points at (40, 40), (280, 40), (40, 200), and (280, 200), respectively. Place a uniquely colored marker at document coordinate (20, 260). After scrolling down 80 CSS pixels, its top-left corner should appear at canvas coordinate (20, 180). Keep the fixture tall enough to reach that scroll offset.

For pixel assertions, read RGBA values from the actual displayed canvas with its 2D context. At scale 1, check exact colors inside the solid regions and marker bounds at known coordinates. Check the canvas backing width and height against the `FRAME` descriptor and the expected viewport at that scale. Also capture the visible canvas element in the client browser to verify that its CSS display box shows the full image in the correct orientation and with the expected crop and proportions. Use stable interior pixels for screenshots taken at fractional display scales.

## Canvas acceptance cases

| Case | Expected result |
| --- | --- |
| Initial navigation | Navigate through the real web UI and wait for the fixture's expected pixels. The visible canvas matches the fixture's colors, marker positions, dimensions, and clipping. The below-viewport marker is outside the initial image. |
| Scroll and viewport resize | Scroll to known offsets. The expected markers move by the corresponding amounts and the below-viewport marker enters the image at the expected location. Resize the viewport and check the new canvas backing dimensions, edge pixels, and clipping. |
| Scaled display and input | Display the canvas at a different CSS size from its backing bitmap. Click the displayed control and verify that the expected canvas region changes color after the server handles the click. Give the control focus, enter text, and verify the fixture's rendered response. |
| Frame replacement | Deliver distinguishable full frames in quick succession and delay the older decode in the client integration test. The newest accepted frame stays visible, with no pixels carried over from a previous viewport size. |
| Invalid images and format probes | Send a valid PNG `TEST` response, then exercise a length mismatch, corrupt PNG, and a decoded image whose dimensions disagree with its descriptor. Only the valid probe completes its measurement. None of these messages commits pixels to the viewport canvas. Verify the selected error or close behavior for malformed frames. |
| Partial updates, once negotiated | Start with a known full frame, deliver an offset patch, and compare the affected rectangle and surrounding pixels. Verify that stale patches from before a resize cannot modify the new canvas. |

## Protocol and lifecycle coverage

| Test level | Coverage |
| --- | --- |
| Wire unit tests | Use fixed transcripts for handshake, offers, free-text fields, unknown extensions, invalid arguments, and unsupported versions. Confirm byte-length checks, consecutive `FRAME` and `TEST` payload pairing, and count validation for `MAP` and `PAGES` batches. Pin fixtures to the accepted draft decisions. |
| Bun integration tests | Start a local server with Flashwright and open real WebSocket connections. Verify version rejection, page state and history, focus gating, ping in both directions, and write order under backpressure. Check that concurrent sessions have isolated cookies and page state. |
| Browser end-to-end tests | Load the app from Bun in a separate client browser and drive its normal controls against the deterministic page. Run the canvas acceptance cases and check status, title, history controls, and shutdown messages. For a canvas failure, retain the fixture state, frame descriptor, received image, and canvas capture. |
| Transfer and cleanup tests | Check downloaded bytes and abort the HTTP request and the WebSocket in separate cases. Verify that the underlying stream stops, grants become unusable at session teardown, and browser contexts and scratch files are cleaned up. Exercise `QUIT`, shutdown, and browser restart. |
| Distribution smoke tests | Run the initial navigation canvas check and a download against the actual Docker image and each published native package. Use clean test hosts and follow the startup and cleanup checks in the [distribution plan](DISTRIBUTION.md). |

Run wire, integration, and browser tests in continuous integration once their milestones land. Run package smoke tests for each published OS and architecture before release. A first-release failure in canvas rendering, protocol ordering, session isolation, transfer cancellation, or package startup blocks release. Add acceptance cases for each later feature before advertising it.
