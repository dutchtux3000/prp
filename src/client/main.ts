import { InboundAssembler } from "../protocol/assemble";
import type { Area, InboundEvent, ServerMessage } from "../protocol/messages";
import { locationTarget } from "./location";

const DISPLAY_SCALE = 1;
let viewWidth = 1024;
let viewHeight = 768;
let viewScale = 1;
let viewScaleText = "1";
let frameEpoch = 0;
let shownUrl = "";
let pictureFormat: "png" | "jpeg" | "gif" = "png";
let jpegQualityText = "90";
let colorText = "";
let ditherText = "n";
let updatesText = "off";
let popupText = "allow";
let showMap = false;
let clientLevel: 1 | 2 = 2;
const LEVEL2_FEATURES = "scroll multipage newpage search updates partial upload auth resume";
let pendingView = false;
const rememberedViews = new Map<number, { width: number; height: number }>();

const canvas = document.querySelector<HTMLCanvasElement>("#screen");
const mapOverlay = document.querySelector<HTMLElement>("#map-overlay");
const scrollY = document.querySelector<HTMLElement>("#scroll-y");
const scrollX = document.querySelector<HTMLElement>("#scroll-x");
const thumbY = document.querySelector<HTMLElement>("#thumb-y");
const thumbX = document.querySelector<HTMLElement>("#thumb-x");
const urlInput = document.querySelector<HTMLInputElement>("#url");
const navForm = document.querySelector<HTMLFormElement>("#nav");
const backButton = document.querySelector<HTMLButtonElement>("#back");
const forwardButton = document.querySelector<HTMLButtonElement>("#forward");
const reloadButton = document.querySelector<HTMLButtonElement>("#reload");
const goButton = document.querySelector<HTMLButtonElement>("#go");
const testsButton = document.querySelector<HTMLButtonElement>("#tests");
const probeButton = document.querySelector<HTMLButtonElement>("#probe");
const settingsDialog = document.querySelector<HTMLDialogElement>("#settings");
const settingsForm = document.querySelector<HTMLFormElement>("#settings-form");
const settingsOpen = document.querySelector<HTMLButtonElement>("#settings-open");
const settingsApply = document.querySelector<HTMLButtonElement>("#settings-apply");
const settingsCancel = document.querySelector<HTMLButtonElement>("#settings-cancel");
const formatSelect = document.querySelector<HTMLSelectElement>("#format");
const qualityInput = document.querySelector<HTMLInputElement>("#quality");
const colorsSelect = document.querySelector<HTMLSelectElement>("#colors");
const ditherSelect = document.querySelector<HTMLSelectElement>("#dither");
const updatesSelect = document.querySelector<HTMLSelectElement>("#updates");
const newpageSelect = document.querySelector<HTMLSelectElement>("#newpage");
const refreshButton = document.querySelector<HTMLButtonElement>("#refresh");
const viewWidthInput = document.querySelector<HTMLInputElement>("#view-width");
const viewHeightInput = document.querySelector<HTMLInputElement>("#view-height");
const viewScaleInput = document.querySelector<HTMLInputElement>("#view-scale");
const showMapInput = document.querySelector<HTMLInputElement>("#show-map");
const levelSelect = document.querySelector<HTMLSelectElement>("#level");
const settingsUpdates = document.querySelector<HTMLElement>("#settings-updates");
const settingsPopups = document.querySelector<HTMLElement>("#settings-popups");
const settingsMap = document.querySelector<HTMLElement>("#settings-map");
const settingsNote = document.querySelector<HTMLElement>("#settings-note");
const pagesEl = document.querySelector<HTMLElement>("#pages");
const findForm = document.querySelector<HTMLFormElement>("#find");
const queryInput = document.querySelector<HTMLInputElement>("#query");
const findNext = document.querySelector<HTMLButtonElement>("#find-next");
const findPrev = document.querySelector<HTMLButtonElement>("#find-prev");
const findClear = document.querySelector<HTMLButtonElement>("#find-clear");
const findCount = document.querySelector<HTMLElement>("#find-count");
const authDialog = document.querySelector<HTMLDialogElement>("#auth");
const authForm = document.querySelector<HTMLFormElement>("#auth-form");
const authRealm = document.querySelector<HTMLElement>("#auth-realm");
const authUser = document.querySelector<HTMLInputElement>("#auth-user");
const authPass = document.querySelector<HTMLInputElement>("#auth-pass");
const authSubmit = document.querySelector<HTMLButtonElement>("#auth-submit");
const authCancel = document.querySelector<HTMLButtonElement>("#auth-cancel");
const reconnectButton = document.querySelector<HTMLButtonElement>("#reconnect");
const sessionEl = document.querySelector<HTMLElement>("#session");
const statusEl = document.querySelector<HTMLElement>("#status");
const titleEl = document.querySelector<HTMLElement>("#title");
const focusEl = document.querySelector<HTMLElement>("#focus");
const mapEl = document.querySelector<HTMLElement>("#map");
const testEl = document.querySelector<HTMLElement>("#test");
const changedEl = document.querySelector<HTMLElement>("#changed");
const downloadsEl = document.querySelector<HTMLElement>("#downloads");
const uploadsEl = document.querySelector<HTMLElement>("#uploads");
const networkOpen = document.querySelector<HTMLButtonElement>("#network-open");
const networkPanel = document.querySelector<HTMLElement>("#network");
const networkClear = document.querySelector<HTMLButtonElement>("#network-clear");
const networkIn = document.querySelector<HTMLInputElement>("#network-in");
const networkOut = document.querySelector<HTMLInputElement>("#network-out");
const networkImages = document.querySelector<HTMLInputElement>("#network-images");
const networkLog = document.querySelector<HTMLOListElement>("#network-log");
const keyCapture = document.querySelector<HTMLInputElement>("#key-capture");
const tabsEl = document.querySelector<HTMLElement>("#tabs");
const newPageButton = document.querySelector<HTMLButtonElement>("#new-page");

if (
  !canvas ||
  !mapOverlay ||
  !scrollY ||
  !scrollX ||
  !thumbY ||
  !thumbX ||
  !urlInput ||
  !navForm ||
  !backButton ||
  !forwardButton ||
  !reloadButton ||
  !goButton ||
  !testsButton ||
  !probeButton ||
  !settingsDialog ||
  !settingsForm ||
  !settingsOpen ||
  !settingsApply ||
  !settingsCancel ||
  !formatSelect ||
  !qualityInput ||
  !colorsSelect ||
  !ditherSelect ||
  !updatesSelect ||
  !newpageSelect ||
  !refreshButton ||
  !viewWidthInput ||
  !viewHeightInput ||
  !viewScaleInput ||
  !showMapInput ||
  !levelSelect ||
  !settingsUpdates ||
  !settingsPopups ||
  !settingsMap ||
  !settingsNote ||
  !pagesEl ||
  !findForm ||
  !queryInput ||
  !findNext ||
  !findPrev ||
  !findClear ||
  !findCount ||
  !authDialog ||
  !authForm ||
  !authRealm ||
  !authUser ||
  !authPass ||
  !authSubmit ||
  !authCancel ||
  !reconnectButton ||
  !sessionEl ||
  !statusEl ||
  !titleEl ||
  !focusEl ||
  !mapEl ||
  !testEl ||
  !changedEl ||
  !downloadsEl ||
  !uploadsEl ||
  !networkOpen ||
  !networkPanel ||
  !networkClear ||
  !networkIn ||
  !networkOut ||
  !networkImages ||
  !networkLog ||
  !keyCapture ||
  !tabsEl ||
  !newPageButton
) {
  throw new Error("PRP client markup is incomplete");
}

const screen = canvas;

for (let rate = 1; rate <= 30; rate += 1) {
  const option = document.createElement("option");
  option.value = String(rate);
  option.textContent = String(rate);
  updatesSelect.append(option);
}
let socket: WebSocket | null = null;
let ready = false;
let textFocus = false;
let canBack = false;
let canForward = false;
let sawShutdown = false;
let lastMove = 0;
let level1Armed = false;
const buttonCounts = new Map<number, number>();
let activeId = 0;
let multipage = false;
let searchEnabled = false;
let updatesEnabled = false;
let authPageId: number | null = null;
let authScheme = "";
let sessionId = "";
let resumeEnabled = false;
let batchLeft = 0;
let batchIds: number[] | null = null;

type PageView = {
  id: number;
  url: string;
  title: string;
  backing: HTMLCanvasElement;
  frameSize: { width: number; height: number } | null;
  paint: Promise<void>;
  canBack: boolean;
  canForward: boolean;
  scrollX: number;
  scrollY: number;
  sentScroll: string;
  viewWidth: number;
  viewHeight: number;
  contentWidth: number;
  contentHeight: number;
  textFocus: boolean;
  focusId: number | "none";
  mapCount: number;
  areas: Area[];
  findQuery: string | null;
  findLabel: string;
  changed: boolean;
};

const pages = new Map<number, PageView>();

function ensurePage(id: number): PageView {
  const existing = pages.get(id);
  if (existing) return existing;
  const backing = document.createElement("canvas");
  backing.width = 0;
  backing.height = 0;
  const remembered = rememberedViews.get(id);
  const template = pages.get(0) ?? [...pages.values()].sort((left, right) => left.id - right.id)[0];
  const width = remembered?.width ?? template?.viewWidth ?? viewWidth;
  const height = remembered?.height ?? template?.viewHeight ?? viewHeight;
  const page: PageView = {
    id,
    url: "about:blank",
    title: "",
    backing,
    frameSize: null,
    paint: Promise.resolve(),
    canBack: false,
    canForward: false,
    scrollX: 0,
    scrollY: 0,
    sentScroll: "",
    viewWidth: width,
    viewHeight: height,
    contentWidth: width,
    contentHeight: height,
    textFocus: false,
    focusId: "none",
    mapCount: 0,
    areas: [],
    findQuery: null,
    findLabel: "",
    changed: false,
  };
  pages.set(id, page);
  return page;
}

function currentPage(): PageView | null {
  return pages.get(activeId) ?? null;
}

function tabLabel(page: PageView): string {
  if (page.title) return page.title;
  if (page.url !== "about:blank") return page.url;
  return `Page ${page.id}`;
}

function renderTabs(): void {
  tabsEl.replaceChildren();
  const ids = [...pages.keys()].sort((left, right) => left - right);
  for (const id of ids) {
    const page = pages.get(id);
    if (!page) continue;
    const tab = document.createElement("button");
    tab.type = "button";
    tab.dataset.page = String(id);
    tab.setAttribute("aria-selected", id === activeId ? "true" : "false");
    tab.textContent = tabLabel(page);
    tab.addEventListener("click", () => selectPage(id));
    tabsEl.append(tab);
    if (multipage && pages.size > 1) {
      const close = document.createElement("button");
      close.type = "button";
      close.dataset.close = String(id);
      close.textContent = "Close";
      close.addEventListener("click", () => sendLine(`CLOSE ${id}`));
      tabsEl.append(close);
    }
  }
}

function remoteUrlText(url: string): string {
  return url === "about:blank" ? "" : url;
}

function showRemoteUrl(url: string, force = false): void {
  const shown = remoteUrlText(url);
  if (force || urlInput.value === shownUrl) {
    urlInput.value = shown;
    shownUrl = shown;
    return;
  }
  if (urlInput.value === shown) shownUrl = shown;
}

function applyPage(page: PageView): void {
  showRemoteUrl(page.url, true);
  titleEl.textContent = page.title;
  document.title = page.title || "PRP";
  canBack = page.canBack;
  canForward = page.canForward;
  textFocus = page.textFocus;
  focusEl.textContent = textFocus ? `focus ${page.focusId}` : "focus none";
  mapEl.textContent = `map ${page.mapCount}`;
  changedEl.textContent = page.changed ? "changed" : "";
  applyHistory();
  if (textFocus) keyCapture.focus({ preventScroll: true });
  else if (document.activeElement === keyCapture) keyCapture.blur();
  fitDisplay(page);
  if (page.frameSize) blit(page.backing);
  renderScrollbars(page);
  renderMapOverlay(page);
  syncViewForm(page, true);
}

function showFind(page: PageView): void {
  queryInput.value = page.findQuery ?? "";
  findCount.textContent = page.findLabel;
}

function selectPage(id: number): void {
  const page = pages.get(id);
  if (!page) return;
  activeId = id;
  applyPage(page);
  showFind(page);
  renderTabs();
}

function setStatus(text: string): void {
  statusEl.textContent = text;
}

function sameOriginTransfer(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw, location.origin);
  } catch {
    return null;
  }
  if (url.origin !== location.origin) return null;
  if (url.username || url.password) return null;
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url.href;
}

function offerDownload(filename: string, href: string): void {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = `Save ${filename}`;
  button.addEventListener("click", () => {
    const link = document.createElement("a");
    link.href = href;
    link.download = filename;
    link.rel = "noopener";
    document.body.append(link);
    link.click();
    link.remove();
  });
  item.append(button);
  downloadsEl.append(item);
}

function offerUpload(rawUrl: string): void {
  const href = sameOriginTransfer(rawUrl);
  if (!href) return;
  const item = document.createElement("li");
  const input = document.createElement("input");
  input.type = "file";
  input.ariaLabel = "Choose upload";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel upload";
  let controller: AbortController | null = null;
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file || controller) return;
    controller = new AbortController();
    void fetch(href, {
      method: "POST",
      body: file,
      signal: controller.signal,
      headers: {
        "content-type": file.type || "application/octet-stream",
        "content-disposition": `attachment; filename="${file.name.replaceAll('"', "")}"`,
      },
    })
      .then((response) => {
        if (!response.ok) setStatus(`upload failed ${response.status}`);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setStatus("upload failed");
      })
      .finally(() => {
        item.remove();
      });
  });
  cancel.addEventListener("click", () => {
    controller?.abort();
    void fetch(href, { method: "DELETE" }).catch(() => {});
    item.remove();
  });
  item.append(input, cancel);
  uploadsEl.append(item);
}

function applyHistory(): void {
  backButton.disabled = !ready || !canBack;
  forwardButton.disabled = !ready || !canForward;
}

function syncFind(): void {
  const on = ready && searchEnabled;
  queryInput.disabled = !on;
  findNext.disabled = !on;
  findPrev.disabled = !on;
  findClear.disabled = !on;
}

function syncUpdates(): void {
  refreshButton.disabled = !ready;
}

function clearAuth(): void {
  authPageId = null;
  authScheme = "";
  authRealm.textContent = "";
  authUser.value = "";
  authPass.value = "";
  authUser.disabled = true;
  authPass.disabled = true;
  authSubmit.disabled = true;
  authCancel.disabled = true;
  if (authDialog.open) authDialog.close();
}

function submitAuth(): void {
  if (authPageId === null || authSubmit.disabled) return;
  const user = authUser.value;
  const password = authPass.value;
  if (user.includes("\n") || password.includes("\n") || user.includes(":")) {
    setStatus("sign in failed");
    return;
  }
  const pageId = authPageId;
  const scheme = authScheme;
  clearAuth();
  sendLine(`AUTH ${pageId} ${scheme} ${user}:${password}`);
}

function setReady(value: boolean): void {
  ready = value;
  goButton.disabled = !value;
  testsButton.disabled = !value;
  reloadButton.disabled = !value;
  probeButton.disabled = !value;
  urlInput.disabled = !value;
  viewWidthInput.disabled = !value;
  viewHeightInput.disabled = !value;
  viewScaleInput.disabled = !value;
  showMapInput.disabled = !value || clientLevel !== 2;
  formatSelect.disabled = !value;
  qualityInput.disabled = !value;
  colorsSelect.disabled = !value;
  updatesSelect.disabled = !value || clientLevel !== 2;
  newpageSelect.disabled = !value || clientLevel !== 2;
  levelSelect.disabled = !value;
  settingsApply.disabled = !value;
  syncDither();
  newPageButton.disabled = !value || !multipage;
  syncFind();
  syncUpdates();
  applyHistory();
  if (value) flushPendingView();
}

const NETWORK_LIMIT = 200;
let expectImage: { format: string; width: number; height: number } | null = null;

function imageHeader(text: string): { format: string; width: number; height: number } | null {
  const parts = text.split(" ");
  if (parts[0] === "FRAME" && parts.length >= 5) {
    return { format: parts[2] ?? "", width: Number(parts[3]), height: Number(parts[4]) };
  }
  if (parts[0] === "TEST" && parts.length >= 4) {
    return { format: parts[1] ?? "", width: Number(parts[2]), height: Number(parts[3]) };
  }
  return null;
}

function imageMime(format: string): string | null {
  if (format === "png") return "image/png";
  if (format === "jpeg") return "image/jpeg";
  if (format === "gif") return "image/gif";
  return null;
}

function splitWire(raw: string): string[] {
  const parts = raw.split("\n");
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  return parts.filter((part) => part.length > 0);
}

function dropNetworkRow(row: Element): void {
  const img = row.querySelector("img");
  if (img?.src.startsWith("blob:")) URL.revokeObjectURL(img.src);
  row.remove();
}

function applyNetworkFilter(): void {
  networkPanel.classList.toggle("hide-in", !networkIn.checked);
  networkPanel.classList.toggle("hide-out", !networkOut.checked);
  networkPanel.classList.toggle("hide-images", !networkImages.checked);
}

function recordNetwork(direction: "in" | "out" | "note", text: string, image?: { bytes: Uint8Array; mime: string; alt: string }): void {
  const nearBottom = networkLog.scrollHeight - networkLog.scrollTop - networkLog.clientHeight < 24;
  const item = document.createElement("li");
  item.dataset.dir = direction;
  if (image) item.dataset.image = "";
  const dir = document.createElement("span");
  dir.className = direction === "out" ? "dir-out" : direction === "in" ? "dir-in" : "dir-note";
  dir.textContent = direction === "note" ? "—" : direction;
  const body = document.createElement("span");
  body.className = "body";
  body.textContent = text;
  item.append(dir, body);
  if (image) {
    const img = document.createElement("img");
    img.alt = image.alt;
    img.src = URL.createObjectURL(new Blob([image.bytes], { type: image.mime }));
    item.append(img);
  }
  networkLog.append(item);
  while (networkLog.children.length > NETWORK_LIMIT) {
    const first = networkLog.firstElementChild;
    if (!first) break;
    dropNetworkRow(first);
  }
  if (nearBottom) networkLog.scrollTop = networkLog.scrollHeight;
}

function recordOutbound(raw: string): void {
  for (const text of splitWire(raw)) recordNetwork("out", text);
}

function recordInboundText(raw: string): void {
  for (const text of splitWire(raw)) {
    expectImage = imageHeader(text);
    recordNetwork("in", text);
  }
}

function recordInboundBinary(bytes: Uint8Array): void {
  const header = expectImage;
  expectImage = null;
  const mime = header ? imageMime(header.format) : null;
  const label = header
    ? `binary ${bytes.byteLength} ${header.format} ${header.width}×${header.height}`
    : `binary ${bytes.byteLength}`;
  recordNetwork("in", label, mime ? { bytes, mime, alt: label } : undefined);
}

function sendLine(line: string): void {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  const wire = line.endsWith("\n") ? line : `${line}\n`;
  socket.send(wire);
  recordOutbound(wire);
}

function submitFind(step: "NEXT" | "PREV"): void {
  if (!ready || !searchEnabled || queryInput.value.includes("\n")) return;
  const page = currentPage();
  if (!page) return;
  const query = queryInput.value;
  if (query !== page.findQuery) {
    page.findQuery = query;
    sendLine(`SEARCH ${activeId} ${query}`);
    return;
  }
  sendLine(`${step} ${activeId}`);
}

function namedKey(key: string): string | null {
  switch (key) {
    case "Enter":
      return "enter";
    case "Backspace":
      return "backspace";
    case "Tab":
      return "tab";
    case "Escape":
      return "escape";
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    case "ArrowLeft":
      return "left";
    case "ArrowRight":
      return "right";
    case "PageUp":
      return "pageup";
    case "PageDown":
      return "pagedown";
    case "Home":
      return "home";
    case "End":
      return "end";
    case "Delete":
      return "delete";
    case " ":
      return "space";
    default:
      return null;
  }
}

function modifierSuffix(event: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }): string {
  const names: string[] = [];
  if (event.shiftKey) names.push("shift");
  if (event.ctrlKey) names.push("ctrl");
  if (event.altKey) names.push("alt");
  if (event.metaKey) names.push("meta");
  return names.length === 0 ? "" : ` ${names.join(" ")}`;
}

function protocolButton(button: number): number | null {
  if (button === 0) return 1;
  if (button === 1) return 2;
  if (button === 2) return 3;
  return null;
}

function clickCount(detail: number): number {
  if (detail < 1) return 1;
  if (detail > 3) return 3;
  return detail;
}

function mapPoint(event: MouseEvent, clampOutside = false): { x: number; y: number } | null {
  const page = currentPage();
  const rect = screen.getBoundingClientRect();
  if (!page || rect.width <= 0 || rect.height <= 0 || page.viewWidth < 1 || page.viewHeight < 1) return null;
  let x = Math.round(((event.clientX - rect.left) / rect.width) * page.viewWidth);
  let y = Math.round(((event.clientY - rect.top) / rect.height) * page.viewHeight);
  const outside = x < 0 || y < 0 || x >= page.viewWidth || y >= page.viewHeight;
  if (outside && !clampOutside) return null;
  if (outside) {
    x = clamp(x, 0, page.viewWidth - 1);
    y = clamp(y, 0, page.viewHeight - 1);
  }
  return { x, y };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

const MIN_THUMB = 24;
let scrollDrag: { axis: "x" | "y"; pointerId: number; origin: number; start: number } | null = null;
let lastScrollSend = 0;

function barMetrics(page: PageView, axis: "x" | "y"): { max: number; thumb: number; travel: number } {
  const content = axis === "y" ? page.contentHeight : page.contentWidth;
  const viewport = axis === "y" ? page.viewHeight : page.viewWidth;
  const element = axis === "y" ? scrollY : scrollX;
  const measured = axis === "y" ? element.clientHeight : element.clientWidth;
  const track = measured > 0 ? measured : viewport * DISPLAY_SCALE;
  const max = Math.max(0, content - viewport);
  const ratio = content > 0 ? (track * viewport) / content : track;
  const thumb = Math.min(track, Math.max(MIN_THUMB, ratio));
  return { max, thumb, travel: Math.max(0, track - thumb) };
}

function writeRange(element: HTMLElement, now: number, max: number): void {
  element.setAttribute("aria-valuemin", "0");
  element.setAttribute("aria-valuemax", String(max));
  element.setAttribute("aria-valuenow", String(now));
}

function placeThumb(page: PageView, axis: "x" | "y"): void {
  const { max, thumb, travel } = barMetrics(page, axis);
  const scroll = axis === "y" ? page.scrollY : page.scrollX;
  const offset = max <= 0 || travel <= 0 ? 0 : (scroll / max) * travel;
  const element = axis === "y" ? thumbY : thumbX;
  if (axis === "y") {
    element.style.height = `${thumb}px`;
    element.style.top = `${offset}px`;
    return;
  }
  element.style.width = `${thumb}px`;
  element.style.left = `${offset}px`;
}

function renderScrollbars(page: PageView | null): void {
  const maxX = page ? Math.max(0, page.contentWidth - page.viewWidth) : 0;
  const maxY = page ? Math.max(0, page.contentHeight - page.viewHeight) : 0;
  scrollX.hidden = maxX <= 0;
  scrollY.hidden = maxY <= 0;
  writeRange(scrollX, page ? Math.round(page.scrollX) : 0, Math.round(maxX));
  writeRange(scrollY, page ? Math.round(page.scrollY) : 0, Math.round(maxY));
  if (page && maxX > 0) placeThumb(page, "x");
  if (page && maxY > 0) placeThumb(page, "y");
}

function commitScroll(page: PageView): void {
  if (!ready || page.id !== activeId) return;
  const line = `SCROLL ${page.id} ${Math.round(page.scrollX)} ${Math.round(page.scrollY)}`;
  if (line === page.sentScroll) return;
  page.sentScroll = line;
  sendLine(line);
}

function setScroll(page: PageView, x: number, y: number, send: boolean): void {
  const maxX = Math.max(0, page.contentWidth - page.viewWidth);
  const maxY = Math.max(0, page.contentHeight - page.viewHeight);
  page.scrollX = clamp(x, 0, maxX);
  page.scrollY = clamp(y, 0, maxY);
  if (page.id === activeId) renderScrollbars(page);
  if (send) commitScroll(page);
}

function resetScroll(page: PageView): void {
  page.scrollX = 0;
  page.scrollY = 0;
  page.sentScroll = "";
  if (page.id === activeId) renderScrollbars(page);
}

function jumpScroll(page: PageView, axis: "x" | "y", local: number): void {
  const { max, thumb, travel } = barMetrics(page, axis);
  const offset = clamp(local - thumb / 2, 0, travel);
  const next = travel <= 0 ? 0 : (offset / travel) * max;
  if (axis === "y") setScroll(page, page.scrollX, next, true);
  else setScroll(page, next, page.scrollY, true);
}

function bindThumb(thumb: HTMLElement, axis: "x" | "y"): void {
  thumb.addEventListener("pointerdown", (event) => {
    if (!ready || event.button !== 0) return;
    const page = currentPage();
    if (!page) return;
    event.preventDefault();
    event.stopPropagation();
    thumb.setPointerCapture(event.pointerId);
    scrollDrag = {
      axis,
      pointerId: event.pointerId,
      origin: axis === "y" ? event.clientY : event.clientX,
      start: axis === "y" ? page.scrollY : page.scrollX,
    };
  });
  thumb.addEventListener("pointermove", (event) => {
    if (!scrollDrag || scrollDrag.pointerId !== event.pointerId || scrollDrag.axis !== axis) return;
    const page = currentPage();
    if (!page) return;
    const { max, travel } = barMetrics(page, axis);
    const delta = (axis === "y" ? event.clientY : event.clientX) - scrollDrag.origin;
    const next = travel <= 0 ? scrollDrag.start : scrollDrag.start + (delta / travel) * max;
    const send = performance.now() - lastScrollSend >= 50;
    if (send) lastScrollSend = performance.now();
    if (axis === "y") setScroll(page, page.scrollX, next, send);
    else setScroll(page, next, page.scrollY, send);
  });
  const finish = (event: PointerEvent) => {
    if (!scrollDrag || scrollDrag.pointerId !== event.pointerId || scrollDrag.axis !== axis) return;
    scrollDrag = null;
    const page = currentPage();
    if (!page) return;
    lastScrollSend = performance.now();
    setScroll(page, page.scrollX, page.scrollY, true);
  };
  thumb.addEventListener("pointerup", finish);
  thumb.addEventListener("pointercancel", finish);
}

function bindTrack(track: HTMLElement, axis: "x" | "y"): void {
  track.addEventListener("pointerdown", (event) => {
    if (!ready || event.button !== 0 || event.target !== track) return;
    const page = currentPage();
    if (!page) return;
    event.preventDefault();
    const rect = track.getBoundingClientRect();
    const local = axis === "y" ? event.clientY - rect.top : event.clientX - rect.left;
    jumpScroll(page, axis, local);
  });
}

function onWheel(event: WheelEvent): void {
  if (!ready) return;
  const page = currentPage();
  if (!page) return;
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? page.viewHeight : 1;
  setScroll(page, page.scrollX + event.deltaX * unit, page.scrollY + event.deltaY * unit, true);
}

function fitDisplay(page: PageView | null): void {
  const cssWidth = page?.viewWidth ?? viewWidth;
  const cssHeight = page?.viewHeight ?? viewHeight;
  const width = Math.max(1, Math.round(cssWidth * DISPLAY_SCALE));
  const height = Math.max(1, Math.round(cssHeight * DISPLAY_SCALE));
  screen.style.width = `${width}px`;
  screen.style.height = `${height}px`;
  scrollX.style.width = `${width}px`;
}

function areaAt(page: PageView, x: number, y: number): Area | null {
  for (let index = page.areas.length - 1; index >= 0; index -= 1) {
    const area = page.areas[index];
    if (!area) continue;
    if (x >= area.x && y >= area.y && x < area.x + area.w && y < area.y + area.h) return area;
  }
  return null;
}

const TEXT_CURSOR = new Set([
  "input",
  "textarea",
  "text",
  "password",
  "email",
  "search",
  "url",
  "number",
  "tel",
  "date",
  "time",
  "datetime-local",
  "month",
  "week",
]);

function cursorFor(area: Area | null): string {
  if (area?.type === "a") return "pointer";
  if (area && TEXT_CURSOR.has(area.type)) return "text";
  return "crosshair";
}

function renderMapOverlay(page: PageView | null): void {
  mapOverlay.replaceChildren();
  if (clientLevel !== 2 || !showMap || !page) {
    mapOverlay.hidden = true;
    return;
  }
  mapOverlay.hidden = false;
  for (const area of page.areas) {
    const box = document.createElement("div");
    box.className = "map-box";
    box.dataset.type = area.type;
    box.style.left = `${area.x * DISPLAY_SCALE}px`;
    box.style.top = `${area.y * DISPLAY_SCALE}px`;
    box.style.width = `${Math.max(0, area.w) * DISPLAY_SCALE}px`;
    box.style.height = `${Math.max(0, area.h) * DISPLAY_SCALE}px`;
    const label = document.createElement("span");
    label.textContent = area.type;
    box.append(label);
    mapOverlay.append(box);
  }
}

function syncDither(): void {
  ditherSelect.disabled = !ready || colorsSelect.value === "";
}

function formLevel(): 1 | 2 {
  return levelSelect.value === "1" ? 1 : 2;
}

function syncLevelFields(level: 1 | 2): void {
  const advanced = level === 2;
  settingsUpdates.hidden = !advanced;
  settingsPopups.hidden = !advanced;
  settingsMap.hidden = !advanced;
  settingsNote.textContent = advanced
    ? "Picture, updates, and popups apply when the session reconnects. Viewport and map boxes apply immediately."
    : "Picture applies when the session reconnects. Viewport applies immediately.";
}

function applyLevelChrome(): void {
  const advanced = clientLevel === 2;
  findForm.hidden = !advanced;
  pagesEl.hidden = !advanced;
  reconnectButton.hidden = !advanced;
  uploadsEl.hidden = !advanced;
  syncLevelFields(clientLevel);
  if (!advanced) {
    mapOverlay.replaceChildren();
    mapOverlay.hidden = true;
    screen.style.cursor = "crosshair";
  }
}

function syncViewForm(page: PageView, force = false): void {
  if (settingsDialog.open) return;
  if (!force) {
    const active = document.activeElement;
    if (active === viewWidthInput || active === viewHeightInput || active === viewScaleInput) return;
  }
  viewWidthInput.value = String(page.viewWidth);
  viewHeightInput.value = String(page.viewHeight);
  viewScaleInput.value = viewScaleText;
}

function adoptFrameSize(page: PageView, width: number, height: number): void {
  rememberedViews.set(page.id, { width, height });
  if (page.viewWidth === width && page.viewHeight === height) return;
  page.viewWidth = width;
  page.viewHeight = height;
  if (page.id !== activeId) return;
  fitDisplay(page);
  renderScrollbars(page);
  syncViewForm(page);
}

function settingsProblem(): string {
  const widthText = viewWidthInput.value.trim();
  const heightText = viewHeightInput.value.trim();
  const scaleText = viewScaleInput.value.trim();
  const width = /^(?:0|[1-9]\d*)$/.test(widthText) ? Number(widthText) : Number.NaN;
  const height = /^(?:0|[1-9]\d*)$/.test(heightText) ? Number(heightText) : Number.NaN;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 1920 || height > 1080) {
    return "viewport is out of range";
  }
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(scaleText)) return "scale is out of range";
  const scale = Number(scaleText);
  if (!(scale > 0) || scale > 4) return "scale is out of range";
  const quality = qualityInput.value.trim();
  if (!/^(?:[1-9]\d?|100)$/.test(quality)) return "quality is out of range";
  const colors = colorsSelect.value;
  if (colors !== "" && colors !== "2" && colors !== "16" && colors !== "216" && colors !== "256") return "colors are out of range";
  const updates = updatesSelect.value;
  if (updates !== "off" && updates !== "on" && !/^(?:[1-9]|[12]\d|30)$/.test(updates)) return "updates are out of range";
  if (formatSelect.value !== "png" && formatSelect.value !== "jpeg" && formatSelect.value !== "gif") return "format is not supported";
  if (ditherSelect.value !== "n" && ditherSelect.value !== "d" && ditherSelect.value !== "p") return "dither is not supported";
  if (newpageSelect.value !== "allow" && newpageSelect.value !== "block" && newpageSelect.value !== "samepage") {
    return "popups are not supported";
  }
  return "";
}

function fillSettingsForm(): void {
  const page = currentPage();
  viewWidthInput.value = String(page?.viewWidth ?? viewWidth);
  viewHeightInput.value = String(page?.viewHeight ?? viewHeight);
  viewScaleInput.value = viewScaleText;
  formatSelect.value = pictureFormat;
  qualityInput.value = jpegQualityText;
  colorsSelect.value = colorText;
  ditherSelect.value = ditherText;
  updatesSelect.value = updatesText;
  newpageSelect.value = popupText;
  showMapInput.checked = showMap;
  levelSelect.value = String(clientLevel);
  syncDither();
  syncLevelFields(clientLevel);
}

function flushPendingView(): void {
  if (!pendingView || !ready) return;
  const page = currentPage();
  if (!page) return;
  pendingView = false;
  frameEpoch += 1;
  page.viewWidth = viewWidth;
  page.viewHeight = viewHeight;
  rememberedViews.set(page.id, { width: viewWidth, height: viewHeight });
  fitDisplay(page);
  renderScrollbars(page);
  sendLine(`VIEW ${page.id} ${viewWidth} ${viewHeight} ${viewScaleText}`);
}

function applySettings(): void {
  if (settingsApply.disabled) return;
  const problem = settingsProblem();
  if (problem) {
    setStatus(problem);
    return;
  }
  const width = Number(viewWidthInput.value.trim());
  const height = Number(viewHeightInput.value.trim());
  const scaleText = viewScaleInput.value.trim();
  const scale = Number(scaleText);
  const format = formatSelect.value === "jpeg" || formatSelect.value === "gif" ? formatSelect.value : "png";
  const quality = qualityInput.value.trim();
  const colors = colorsSelect.value;
  const dither = ditherSelect.value;
  const updates = updatesSelect.value;
  const popups = newpageSelect.value;
  const maps = showMapInput.checked;
  const level = formLevel();
  const page = currentPage();
  const prefsChanged =
    format !== pictureFormat ||
    quality !== jpegQualityText ||
    colors !== colorText ||
    dither !== ditherText ||
    (level === 2 && (updates !== updatesText || popups !== popupText));
  const levelChanged = level !== clientLevel;
  const viewChanged =
    width !== (page?.viewWidth ?? viewWidth) ||
    height !== (page?.viewHeight ?? viewHeight) ||
    scaleText !== viewScaleText;
  pictureFormat = format;
  jpegQualityText = quality;
  colorText = colors;
  ditherText = dither;
  updatesText = updates;
  popupText = popups;
  showMap = maps;
  clientLevel = level;
  viewWidth = width;
  viewHeight = height;
  viewScale = scale;
  viewScaleText = scaleText;
  if (page) {
    page.viewWidth = width;
    page.viewHeight = height;
    rememberedViews.set(page.id, { width, height });
  }
  settingsDialog.close();
  applyLevelChrome();
  renderMapOverlay(currentPage());
  if (prefsChanged || levelChanged) {
    pendingView = viewChanged;
    connect();
    return;
  }
  if (!viewChanged) return;
  pendingView = true;
  flushPendingView();
}

function imageType(format: string): string | null {
  if (format === "png") return "image/png";
  if (format === "jpeg") return "image/jpeg";
  if (format === "gif") return "image/gif";
  return null;
}

function selectedFormat(): "png" | "jpeg" | "gif" {
  return pictureFormat;
}

function probeLabel(format: "png" | "jpeg" | "gif"): string {
  if (format === "jpeg") return "Test JPEG";
  if (format === "gif") return "Test GIF";
  return "Test PNG";
}

function blit(backing: HTMLCanvasElement): void {
  if (backing.width < 1 || backing.height < 1) return;
  if (screen.width !== backing.width || screen.height !== backing.height) {
    screen.width = backing.width;
    screen.height = backing.height;
  }
  const context = screen.getContext("2d");
  if (!context) return;
  context.imageSmoothingEnabled = false;
  context.drawImage(backing, 0, 0);
}

function enqueuePaint(page: PageView, task: () => Promise<void>): void {
  page.paint = page.paint.then(task).catch(() => {
    setStatus("image decode failed");
  });
}

async function paintFrame(
  page: PageView,
  bytes: Uint8Array,
  width: number,
  height: number,
  format: string,
  origin: { x: number; y: number } | null,
): Promise<void> {
  const seen = frameEpoch;
  const type = imageType(format);
  if (!type) {
    setStatus(`unsupported frame format ${format}`);
    return;
  }
  const bitmap = await createImageBitmap(new Blob([bytes], { type }));
  try {
    if (frameEpoch !== seen) return;
    if (bitmap.width !== width || bitmap.height !== height) {
      setStatus("frame size does not match its descriptor");
      return;
    }
    if (origin) {
      if (!page.frameSize) {
        setStatus("partial frame before a full frame");
        return;
      }
      if (origin.x + width > page.backing.width || origin.y + height > page.backing.height) {
        setStatus("partial frame is outside the viewport");
        return;
      }
    } else {
      page.backing.width = width;
      page.backing.height = height;
      page.frameSize = { width, height };
      adoptFrameSize(page, width, height);
    }
    const context = page.backing.getContext("2d");
    if (!context) return;
    context.imageSmoothingEnabled = false;
    context.drawImage(bitmap, origin?.x ?? 0, origin?.y ?? 0);
    if (page.id === activeId) blit(page.backing);
  } finally {
    bitmap.close();
  }
}

async function measureTest(bytes: Uint8Array, format: string, width: number, height: number): Promise<void> {
  const started = performance.now();
  try {
    const type = imageType(format);
    if (!type) {
      testEl.textContent = "test decode failed";
      return;
    }
    const bitmap = await createImageBitmap(new Blob([bytes], { type }));
    if (bitmap.width !== width || bitmap.height !== height) {
      bitmap.close();
      testEl.textContent = "test size mismatch";
      return;
    }
    const elapsed = performance.now() - started;
    testEl.textContent = `test ${format} ${bitmap.width}x${bitmap.height} ${elapsed.toFixed(1)} ms`;
    bitmap.close();
  } catch {
    testEl.textContent = "test decode failed";
  }
}

function finishPageBatch(): void {
  const ids = new Set(batchIds ?? []);
  for (const id of [...pages.keys()]) {
    if (!ids.has(id)) pages.delete(id);
  }
  batchIds = null;
  batchLeft = 0;
  if (!pages.has(activeId)) {
    const next = [...pages.keys()].sort((left, right) => left - right)[0];
    if (next !== undefined) selectPage(next);
    else renderTabs();
  } else {
    const page = pages.get(activeId);
    if (page) applyPage(page);
    renderTabs();
  }
  setReady(pages.size > 0);
}

function onServerMessage(message: ServerMessage): void {
  switch (message.kind) {
    case "session":
      sessionId = message.sessionId;
      sessionEl.textContent = message.sessionId.slice(0, 8);
      setStatus("session");
      break;
    case "features":
      multipage = message.features.includes("multipage");
      searchEnabled = message.features.includes("search");
      updatesEnabled = message.features.includes("updates");
      resumeEnabled = message.features.includes("resume");
      if (!resumeEnabled) sessionId = "";
      newPageButton.disabled = !ready || !multipage;
      syncFind();
      syncUpdates();
      renderTabs();
      break;
    case "changed": {
      const page = pages.get(message.pageId);
      if (!page) break;
      page.changed = true;
      if (message.pageId === activeId) changedEl.textContent = "changed";
      break;
    }
    case "match": {
      const page = pages.get(message.pageId);
      if (!page) break;
      page.findLabel = `${message.index}/${message.total}`;
      if (message.pageId === activeId) findCount.textContent = page.findLabel;
      break;
    }
    case "nomatch": {
      const page = pages.get(message.pageId);
      if (!page) break;
      page.findLabel = "no match";
      if (message.pageId === activeId) findCount.textContent = page.findLabel;
      break;
    }
    case "pages":
      batchLeft = message.count;
      batchIds = [];
      if (batchLeft === 0) finishPageBatch();
      break;
    case "page": {
      if (batchIds) {
        const page = ensurePage(message.pageId);
        page.url = message.url;
        batchIds.push(message.pageId);
        batchLeft -= 1;
        if (batchLeft <= 0) finishPageBatch();
        break;
      }
      const created = !pages.has(message.pageId);
      const page = ensurePage(message.pageId);
      page.url = message.url;
      if (created && pages.size > 1) selectPage(page.id);
      else if (page.id === activeId) applyPage(page);
      setReady(true);
      renderTabs();
      break;
    }
    case "status": {
      const page = pages.get(message.pageId);
      if (!page) break;
      if (message.loading === 1) {
        resetScroll(page);
        page.findQuery = null;
        page.findLabel = "";
        page.changed = false;
        if (message.pageId === activeId) {
          showFind(page);
          changedEl.textContent = "";
          clearAuth();
          setStatus("loading");
        }
      } else if (message.pageId === activeId) {
        setStatus("ready");
      }
      page.url = message.url;
      if (message.pageId === activeId) showRemoteUrl(message.url);
      if (!page.title) renderTabs();
      break;
    }
    case "title": {
      const page = pages.get(message.pageId);
      if (!page) break;
      page.title = message.text;
      if (message.pageId === activeId) {
        titleEl.textContent = message.text;
        document.title = message.text || "PRP";
      }
      renderTabs();
      break;
    }
    case "history": {
      const page = pages.get(message.pageId);
      if (!page) break;
      page.canBack = message.canBack === 1;
      page.canForward = message.canForward === 1;
      if (message.pageId === activeId) {
        canBack = page.canBack;
        canForward = page.canForward;
        applyHistory();
      }
      break;
    }
    case "size": {
      const page = pages.get(message.pageId);
      if (!page) break;
      page.contentWidth = message.contentWidth;
      page.contentHeight = message.contentHeight;
      const beforeX = Math.round(page.scrollX);
      const beforeY = Math.round(page.scrollY);
      setScroll(page, page.scrollX, page.scrollY, false);
      if (Math.round(page.scrollX) !== beforeX || Math.round(page.scrollY) !== beforeY) commitScroll(page);
      break;
    }
    case "focus": {
      const page = pages.get(message.pageId);
      if (!page) break;
      page.focusId = message.areaId;
      page.textFocus = message.areaId !== "none";
      if (message.pageId !== activeId) break;
      textFocus = page.textFocus;
      focusEl.textContent = textFocus ? `focus ${message.areaId}` : "focus none";
      if (textFocus) keyCapture.focus({ preventScroll: true });
      else if (document.activeElement === keyCapture) keyCapture.blur();
      break;
    }
    case "ping":
      sendLine("PONG");
      break;
    case "shutdown":
      sawShutdown = true;
      sessionId = "";
      resumeEnabled = false;
      setStatus(`shutdown ${message.reason}`.trim());
      break;
    case "error":
      if (message.text === "resume failed") {
        sessionId = "";
        resumeEnabled = false;
      }
      setStatus(message.pageId === undefined ? message.text : `page ${message.pageId}: ${message.text}`);
      break;
    case "download": {
      setStatus(`download ${message.filename}`);
      const href = sameOriginTransfer(message.url);
      if (href) offerDownload(message.filename, href);
      break;
    }
    case "upload": {
      setStatus("upload");
      offerUpload(message.url);
      break;
    }
    case "authreq": {
      if (!/^[A-Za-z0-9_-]+$/.test(message.scheme)) break;
      authPageId = message.pageId;
      authScheme = message.scheme;
      authRealm.textContent = message.realm;
      authUser.disabled = false;
      authPass.disabled = false;
      authSubmit.disabled = false;
      authCancel.disabled = false;
      authUser.value = "";
      authPass.value = "";
      if (!authDialog.open) authDialog.showModal();
      authUser.focus();
      setStatus("sign in");
      break;
    }
    default:
      break;
  }
}

async function onInbound(event: InboundEvent): Promise<void> {
  if (event.type === "message") {
    onServerMessage(event.message);
    return;
  }
  if (event.type === "frame") {
    if (!imageType(event.format)) {
      setStatus(`unsupported frame format ${event.format}`);
      return;
    }
    const page = pages.get(event.pageId);
    if (!page) return;
    const origin = event.partial ? { x: event.x ?? -1, y: event.y ?? -1 } : null;
    if (origin && (origin.x < 0 || origin.y < 0)) {
      setStatus("partial frame is missing its offset");
      return;
    }
    enqueuePaint(page, () => paintFrame(page, event.bytes, event.width, event.height, event.format, origin));
    return;
  }
  if (event.type === "test") {
    await measureTest(event.bytes, event.format, event.width, event.height);
    return;
  }
  if (event.type === "map") {
    const page = pages.get(event.pageId);
    if (page) {
      page.areas = event.areas;
      page.mapCount = event.areas.length;
    }
    if (event.pageId === activeId) {
      mapEl.textContent = `map ${event.areas.length}`;
      renderMapOverlay(page ?? null);
    }
    return;
  }
  setStatus(event.reason);
}

function connect(): void {
  const resumeToken = clientLevel === 2 && resumeEnabled && sessionId ? sessionId : "";
  if (!resumeToken) rememberedViews.clear();
  if (socket && socket.readyState !== WebSocket.CLOSED) recordNetwork("note", "disconnected");
  expectImage = null;
  socket?.close();
  sawShutdown = false;
  textFocus = false;
  canBack = false;
  canForward = false;
  pages.clear();
  activeId = 0;
  fitDisplay(null);
  renderScrollbars(null);
  renderMapOverlay(null);
  multipage = false;
  searchEnabled = false;
  updatesEnabled = false;
  batchIds = null;
  batchLeft = 0;
  renderTabs();
  setReady(false);
  downloadsEl.replaceChildren();
  uploadsEl.replaceChildren();
  clearAuth();
  findCount.textContent = "";
  changedEl.textContent = "";
  focusEl.textContent = "focus none";
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const next = new WebSocket(`${protocol}//${location.host}/prp`);
  socket = next;
  next.binaryType = "arraybuffer";
  const assembler = new InboundAssembler();
  next.addEventListener("open", () => {
    recordNetwork("note", "connected");
    const format = selectedFormat();
    probeButton.textContent = probeLabel(format);
    const hello = resumeToken
      ? `HELLO 1 ${viewWidth} ${viewHeight} ${viewScaleText} ${resumeToken}`
      : `HELLO 1 ${viewWidth} ${viewHeight} ${viewScaleText}`;
    sendLine(hello);
    sendLine(`FEATURES ${clientLevel === 1 ? "scroll" : LEVEL2_FEATURES}`);
    sendLine("FORMATS png jpeg gif");
    sendLine(`PREFER format ${format}`);
    sendLine(`PREFER quality ${jpegQualityText}`);
    if (colorText) sendLine(`PREFER colors ${colorText}`);
    sendLine(`PREFER dither ${ditherText}`);
    sendLine(`PREFER scale ${viewScaleText}`);
    if (clientLevel === 2) {
      sendLine(`PREFER updates ${updatesText}`);
      sendLine(`PREFER newpage ${popupText}`);
    }
    sendLine("READY");
    setStatus("handshake");
  });
  next.addEventListener("message", (event) => {
    if (socket !== next) return;
    if (typeof event.data === "string") recordInboundText(event.data);
    else recordInboundBinary(new Uint8Array(event.data as ArrayBuffer));
    const inbound =
      typeof event.data === "string"
        ? assembler.pushText(event.data)
        : assembler.pushBinary(new Uint8Array(event.data as ArrayBuffer));
    for (const item of inbound) void onInbound(item);
  });
  next.addEventListener("close", () => {
    if (socket !== next) return;
    recordNetwork("note", "disconnected");
    expectImage = null;
    clearAuth();
    setReady(false);
    if (!sawShutdown) setStatus("disconnected");
  });
}

authForm.addEventListener("submit", (event) => {
  event.preventDefault();
  submitAuth();
});
authDialog.addEventListener("close", () => {
  if (authPageId === null) return;
  const pageId = authPageId;
  const scheme = authScheme;
  clearAuth();
  sendLine(`AUTH ${pageId} ${scheme}`);
});
authCancel.addEventListener("click", () => {
  if (authPageId === null || authCancel.disabled) return;
  authDialog.close();
});

let composing = false;
keyCapture.addEventListener("compositionstart", () => {
  composing = true;
});
keyCapture.addEventListener("compositionend", (event) => {
  composing = false;
  if (!textFocus || !event.data) return;
  sendLine(`TYPE ${activeId} ${event.data}`);
});
keyCapture.addEventListener("keydown", (event) => {
  if (!textFocus) return;
  const named = namedKey(event.key);
  if (clientLevel === 1) {
    if (named === "enter" || named === "backspace") {
      event.preventDefault();
      sendLine(`KEY ${activeId} ${named}`);
    }
    return;
  }
  if (named) {
    event.preventDefault();
    sendLine(`KEY ${activeId} ${named}${modifierSuffix(event)}`);
    return;
  }
  if ((event.ctrlKey || event.altKey || event.metaKey) && /^[a-z0-9]$/i.test(event.key)) {
    event.preventDefault();
    sendLine(`KEY ${activeId} ${event.key.toLowerCase()}${modifierSuffix(event)}`);
  }
});
window.addEventListener("keydown", (event) => {
  if (clientLevel !== 1 || !ready) return;
  if (event.key !== "PageUp" && event.key !== "PageDown") return;
  if (settingsDialog.open || authDialog.open) return;
  const target = event.target;
  if (target instanceof HTMLElement && target !== keyCapture && target.closest("input, textarea, select")) return;
  const page = currentPage();
  if (!page) return;
  event.preventDefault();
  const delta = event.key === "PageDown" ? page.viewHeight : -page.viewHeight;
  setScroll(page, page.scrollX, page.scrollY + delta, true);
});
keyCapture.addEventListener("beforeinput", (event) => {
  if (!textFocus || composing) return;
  if (event.inputType === "insertText" && event.data) sendLine(`TYPE ${activeId} ${event.data}`);
});

settingsOpen.addEventListener("click", () => {
  fillSettingsForm();
  if (!settingsDialog.open) settingsDialog.showModal();
});
settingsCancel.addEventListener("click", () => {
  settingsDialog.close();
});
settingsForm.addEventListener("submit", (event) => {
  event.preventDefault();
  applySettings();
});
colorsSelect.addEventListener("change", () => {
  syncDither();
});
levelSelect.addEventListener("change", () => {
  syncLevelFields(formLevel());
});

testsButton.addEventListener("click", () => {
  if (testsButton.disabled) return;
  const page = currentPage();
  if (page) resetScroll(page);
  urlInput.value = "/tests";
  shownUrl = urlInput.value;
  sendLine(`NAV ${activeId} /tests`);
});
navForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const target = locationTarget(urlInput.value);
  if (!ready || !target) {
    if (urlInput.value.trim().length > 0) setStatus("url is not valid");
    return;
  }
  const page = currentPage();
  if (page) resetScroll(page);
  urlInput.value = target;
  shownUrl = target;
  sendLine(`NAV ${activeId} ${target}`);
});

backButton.addEventListener("click", () => {
  if (!backButton.disabled) sendLine(`BACK ${activeId}`);
});
forwardButton.addEventListener("click", () => {
  if (!forwardButton.disabled) sendLine(`FORWARD ${activeId}`);
});
reloadButton.addEventListener("click", () => {
  if (!reloadButton.disabled) sendLine(`RELOAD ${activeId}`);
});
newPageButton.addEventListener("click", () => {
  if (!newPageButton.disabled) sendLine("NEWPAGE");
});
findForm.addEventListener("submit", (event) => {
  event.preventDefault();
  submitFind("NEXT");
});
findPrev.addEventListener("click", () => {
  submitFind("PREV");
});
findClear.addEventListener("click", () => {
  if (!ready || !searchEnabled) return;
  const page = currentPage();
  if (!page) return;
  page.findQuery = null;
  page.findLabel = "";
  showFind(page);
  sendLine(`CLEAR ${activeId}`);
});
probeButton.addEventListener("click", () => {
  if (ready) sendLine(`TEST ${selectedFormat()}`);
});
refreshButton.addEventListener("click", () => {
  if (!refreshButton.disabled) sendLine(`REFRESH ${activeId}`);
});
reconnectButton.addEventListener("click", () => {
  connect();
});
networkOpen.addEventListener("click", () => {
  const open = networkPanel.hidden;
  networkPanel.hidden = !open;
  networkOpen.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) networkLog.scrollTop = networkLog.scrollHeight;
});
networkClear.addEventListener("click", () => {
  for (const row of [...networkLog.children]) dropNetworkRow(row);
});
for (const box of [networkIn, networkOut, networkImages]) {
  box.addEventListener("change", applyNetworkFilter);
}

screen.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});
screen.addEventListener("pointerdown", (event) => {
  if (!ready || protocolButton(event.button) === null) return;
  try {
    screen.setPointerCapture(event.pointerId);
  } catch {
    // The pointer can end before capture is set.
  }
});
screen.addEventListener("pointermove", (event) => {
  if (clientLevel === 1) {
    screen.style.cursor = "crosshair";
    return;
  }
  const hovering = mapPoint(event);
  const page = currentPage();
  screen.style.cursor = cursorFor(hovering && page ? areaAt(page, hovering.x, hovering.y) : null);
  if (!ready) return;
  const point = buttonCounts.size > 0 ? mapPoint(event, true) : hovering;
  if (!point) return;
  const now = performance.now();
  if (now - lastMove < 50) return;
  lastMove = now;
  sendLine(`MOUSE ${activeId} ${point.x} ${point.y}${modifierSuffix(event)}`);
});
screen.addEventListener("pointerleave", () => {
  screen.style.cursor = "crosshair";
});
// PointerEvent.detail stays 0 in this Chromium. The click count is on mousedown.
screen.addEventListener("mousedown", (event) => {
  if (!ready) return;
  const button = protocolButton(event.button);
  if (button === null) return;
  event.preventDefault();
  const point = mapPoint(event);
  if (!point) return;
  if (clientLevel === 1) {
    level1Armed = button === 1;
    return;
  }
  const count = clickCount(event.detail);
  buttonCounts.set(button, count);
  sendLine(`DOWN ${activeId} ${point.x} ${point.y} ${button} ${count}${modifierSuffix(event)}`);
});
function releaseButton(event: MouseEvent, button: number): void {
  const count = buttonCounts.get(button);
  if (count === undefined) return;
  buttonCounts.delete(button);
  if (!ready) return;
  const point = mapPoint(event, true);
  if (!point) return;
  sendLine(`UP ${activeId} ${point.x} ${point.y} ${button} ${count}${modifierSuffix(event)}`);
}
screen.addEventListener("mouseup", (event) => {
  const button = protocolButton(event.button);
  if (button === null) return;
  if (clientLevel === 1) {
    const armed = level1Armed;
    level1Armed = false;
    if (!armed || button !== 1 || !ready) return;
    const point = mapPoint(event);
    if (!point) return;
    sendLine(`CLICK ${activeId} ${point.x} ${point.y}`);
    return;
  }
  releaseButton(event, button);
});
screen.addEventListener("pointercancel", (event) => {
  level1Armed = false;
  for (const button of [...buttonCounts.keys()]) releaseButton(event, button);
});
bindThumb(thumbY, "y");
bindThumb(thumbX, "x");
bindTrack(scrollY, "y");
bindTrack(scrollX, "x");
for (const target of [screen, scrollY, scrollX]) {
  target.addEventListener("wheel", onWheel, { passive: false });
}

connect();
