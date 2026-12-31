import { MAX_CLIENT_LINE } from "../protocol/line";
import { formatDialogReply } from "../protocol/format";
import { InboundAssembler } from "../protocol/assemble";
import type { Area, InboundEvent, ServerMessage } from "../protocol/messages";
import { PROTOCOL_VERSION } from "../protocol/version";

const DISPLAY_SCALE = 1;
let viewWidth = 1024;
let viewHeight = 768;
let viewScale = 1;
let viewScaleText = "1";
let frameEpoch = 0;
let shownUrl = "";
const FORMATS = ["png", "jpeg", "gif"] as const;
type PictureFormat = (typeof FORMATS)[number];
let pictureFormat: PictureFormat = "png";
const formats = new Set<string>();
const features = new Set<string>();
let jpegQualityText = "90";
let colorText = "full";
let ditherText = "n";
let updatesText = "off";
let popupText = "allow";
let showMap = false;
let updateBoxCount = 0;
let darkMode = false;
let clientLevel: 1 | 2 = 2;
const LEVEL2_FEATURES = "scroll multipage newpage search updates partial upload auth resume darkmode selection";
let pendingView = false;
const rememberedViews = new Map<number, { width: number; height: number }>();

function requiredElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing PRP client element ${selector}`);
  return element;
}

const screen = requiredElement<HTMLCanvasElement>("#screen");
const updateOverlay = requiredElement<HTMLElement>("#update-overlay");
const updateBoxesSelect = requiredElement<HTMLSelectElement>("#update-boxes");
const mapOverlay = requiredElement<HTMLElement>("#map-overlay");
const scrollY = requiredElement<HTMLElement>("#scroll-y");
const scrollX = requiredElement<HTMLElement>("#scroll-x");
const thumbY = requiredElement<HTMLElement>("#thumb-y");
const thumbX = requiredElement<HTMLElement>("#thumb-x");
const urlInput = requiredElement<HTMLInputElement>("#url");
const navForm = requiredElement<HTMLFormElement>("#nav");
const backButton = requiredElement<HTMLButtonElement>("#back");
const forwardButton = requiredElement<HTMLButtonElement>("#forward");
const reloadButton = requiredElement<HTMLButtonElement>("#reload");
const stopButton = requiredElement<HTMLButtonElement>("#stop");
const goButton = requiredElement<HTMLButtonElement>("#go");
const actions = requiredElement<HTMLElement>("#actions");
const selectionActions = requiredElement<HTMLElement>("#selection-actions");
const copyButton = requiredElement<HTMLButtonElement>("#copy");
const clearSelection = requiredElement<HTMLButtonElement>("#clear-selection");
const manualCopy = requiredElement<HTMLDialogElement>("#manual-copy");
const copyText = requiredElement<HTMLTextAreaElement>("#copy-text");
const testsButton = requiredElement<HTMLButtonElement>("#tests");
const configButton = requiredElement<HTMLButtonElement>("#config");
const aboutButton = requiredElement<HTMLButtonElement>("#about");
const probeButton = requiredElement<HTMLButtonElement>("#probe");
const settingsDialog = requiredElement<HTMLDialogElement>("#settings");
const settingsForm = requiredElement<HTMLFormElement>("#settings-form");
const settingsOpen = requiredElement<HTMLButtonElement>("#settings-open");
const settingsApply = requiredElement<HTMLButtonElement>("#settings-apply");
const settingsCancel = requiredElement<HTMLButtonElement>("#settings-cancel");
const formatSelect = requiredElement<HTMLSelectElement>("#format");
const qualityInput = requiredElement<HTMLInputElement>("#quality");
const colorsSelect = requiredElement<HTMLSelectElement>("#colors");
const ditherSelect = requiredElement<HTMLSelectElement>("#dither");
const updatesSelect = requiredElement<HTMLSelectElement>("#updates");
const newpageSelect = requiredElement<HTMLSelectElement>("#newpage");
const refreshButton = requiredElement<HTMLButtonElement>("#refresh");
const viewWidthInput = requiredElement<HTMLInputElement>("#view-width");
const viewHeightInput = requiredElement<HTMLInputElement>("#view-height");
const viewScaleInput = requiredElement<HTMLInputElement>("#view-scale");
const darkModeInput = requiredElement<HTMLInputElement>("#darkmode");
const settingsAppearance = requiredElement<HTMLElement>("#settings-appearance");
const showMapInput = requiredElement<HTMLInputElement>("#show-map");
const levelSelect = requiredElement<HTMLSelectElement>("#level");
const settingsUpdates = requiredElement<HTMLElement>("#settings-updates");
const settingsPopups = requiredElement<HTMLElement>("#settings-popups");
const settingsMap = requiredElement<HTMLElement>("#settings-map");
const settingsNote = requiredElement<HTMLElement>("#settings-note");
const pagesEl = requiredElement<HTMLElement>("#pages");
const findForm = requiredElement<HTMLFormElement>("#find");
const queryInput = requiredElement<HTMLInputElement>("#query");
const findNext = requiredElement<HTMLButtonElement>("#find-next");
const findPrev = requiredElement<HTMLButtonElement>("#find-prev");
const findClear = requiredElement<HTMLButtonElement>("#find-clear");
const findCount = requiredElement<HTMLElement>("#find-count");
const siteDialog = requiredElement<HTMLDialogElement>("#site-dialog");
const siteForm = requiredElement<HTMLFormElement>("#site-form");
const siteTitle = requiredElement<HTMLElement>("#site-title");
const siteMessage = requiredElement<HTMLElement>("#site-message");
const siteValue = requiredElement<HTMLInputElement>("#site-value");
const siteOk = requiredElement<HTMLButtonElement>("#site-ok");
const siteCancel = requiredElement<HTMLButtonElement>("#site-cancel");
const authDialog = requiredElement<HTMLDialogElement>("#auth");
const authForm = requiredElement<HTMLFormElement>("#auth-form");
const authRealm = requiredElement<HTMLElement>("#auth-realm");
const authUser = requiredElement<HTMLInputElement>("#auth-user");
const authPass = requiredElement<HTMLInputElement>("#auth-pass");
const authSubmit = requiredElement<HTMLButtonElement>("#auth-submit");
const authCancel = requiredElement<HTMLButtonElement>("#auth-cancel");
const reconnectButton = requiredElement<HTMLButtonElement>("#reconnect");
const quitButton = requiredElement<HTMLButtonElement>("#quit");
const sessionEl = requiredElement<HTMLElement>("#session");
const statusEl = requiredElement<HTMLElement>("#status");
const titleEl = requiredElement<HTMLElement>("#title");
const focusEl = requiredElement<HTMLElement>("#focus");
const mapEl = requiredElement<HTMLElement>("#map");
const testEl = requiredElement<HTMLElement>("#test");
const changedEl = requiredElement<HTMLElement>("#changed");
const downloadsEl = requiredElement<HTMLElement>("#downloads");
const uploadsEl = requiredElement<HTMLElement>("#uploads");
const networkOpen = requiredElement<HTMLButtonElement>("#network-open");
const networkPanel = requiredElement<HTMLElement>("#network");
const networkClear = requiredElement<HTMLButtonElement>("#network-clear");
const networkIn = requiredElement<HTMLInputElement>("#network-in");
const networkOut = requiredElement<HTMLInputElement>("#network-out");
const networkImages = requiredElement<HTMLInputElement>("#network-images");
const networkAuth = requiredElement<HTMLInputElement>("#network-auth");
const authRows = new Map<Element, { body: HTMLElement; raw: string; masked: string }>();
const networkLog = requiredElement<HTMLOListElement>("#network-log");
const keyCapture = requiredElement<HTMLInputElement>("#key-capture");
const tabsEl = requiredElement<HTMLElement>("#tabs");
const newPageButton = requiredElement<HTMLButtonElement>("#new-page");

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
type SiteDialog = Extract<ServerMessage, { kind: "dialog" }> & { defaultValue?: string };
type Challenge = Extract<ServerMessage, { kind: "authreq" }> | SiteDialog;
let challenges: Challenge[] = [];
const uploads = new Map<number, () => void>();
let sessionId = "";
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
  wheelX: number;
  wheelY: number;
  viewWidth: number;
  viewHeight: number;
  contentWidth: number;
  contentHeight: number;
  textFocus: boolean;
  selectionLength: number;
  focusId: number | "none";
  mapCount: number;
  recentFrames: { x: number; y: number; width: number; height: number }[];
  areas: Area[];
  findQuery: string | null;
  findLabel: string;
  changed: boolean;
  loading: boolean;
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
    wheelX: 0,
    wheelY: 0,
    viewWidth: width,
    viewHeight: height,
    contentWidth: width,
    contentHeight: height,
    textFocus: false,
    selectionLength: 0,
    focusId: "none",
    mapCount: 0,
    recentFrames: [],
    areas: [],
    findQuery: null,
    findLabel: "",
    changed: false,
    loading: false,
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
    if (features.has("multipage") && pages.size > 1) {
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
  renderUpdateOverlay(page);
  renderMapOverlay(page);
  syncViewForm(page, true);
  syncStop();
}

function showFind(page: PageView): void {
  queryInput.value = page.findQuery ?? "";
  findCount.textContent = page.findLabel;
}

function selectPage(id: number): void {
  const page = pages.get(id);
  if (!page) return;
  activeId = id;
  syncSelection();
  applyPage(page);
  showFind(page);
  renderTabs();
}

function setStatus(text: string): void {
  statusEl.textContent = text;
}

function syncStop(): void {
  const page = currentPage();
  stopButton.disabled = !ready || page?.loading !== true;
  if (!ready || !page) return;
  if (page.loading) setStatus("loading");
  else if (statusEl.textContent === "loading") setStatus("ready");
}

function markLoading(): void {
  const page = currentPage();
  if (!page) return;
  page.loading = true;
  syncStop();
}

function sendLoad(line: string): void {
  markLoading();
  sendLine(line);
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

function clearTransfers(): void {
  for (const dismiss of uploads.values()) dismiss();
  downloadsEl.replaceChildren();
}

function offerUpload(pageId: number, rawUrl: string): void {
  uploads.get(pageId)?.();
  const href = sameOriginTransfer(rawUrl);
  if (!href) return;
  const item = document.createElement("li");
  const input = document.createElement("input");
  input.type = "file";
  input.ariaLabel = "Choose upload";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel upload";
  const controller = new AbortController();
  const dismiss = () => {
    if (uploads.get(pageId) !== dismiss) return;
    uploads.delete(pageId);
    controller.abort();
    item.remove();
  };
  uploads.set(pageId, dismiss);
  item.dataset.uploadPage = String(pageId);
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file || input.disabled || controller.signal.aborted) return;
    input.disabled = true;
    void fetch(href, {
      method: "POST",
      redirect: "error",
      body: file,
      signal: controller.signal,
      headers: {
        "content-type": file.type || "application/octet-stream",
        "content-disposition": `attachment; filename="${file.name.replaceAll('"', "")}"`,
      },
    })
      .then((response) => {
        if (!controller.signal.aborted && !response.ok) setStatus(`upload failed ${response.status}`);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setStatus("upload failed");
      })
      .finally(dismiss);
  });
  cancel.addEventListener("click", () => {
    dismiss();
    void fetch(href, { method: "DELETE", redirect: "error" }).catch(() => {});
  });
  item.append(`Page ${pageId} `, input, cancel);
  uploadsEl.append(item);
}

function applyHistory(): void {
  backButton.disabled = !ready || !canBack;
  forwardButton.disabled = !ready || !canForward;
}

let pendingCopy: number | null = null;

function syncSelection(): void {
  selectionActions.hidden = !ready || !features.has("selection");
  const selected = !!currentPage()?.selectionLength;
  copyButton.disabled = !selected || pendingCopy !== null;
  clearSelection.disabled = !selected;
}

function requestCopy(): void {
  // A shortcut can arrive before the snapshot for a drag or Select all.
  if (selectionActions.hidden || pendingCopy !== null || !currentPage()) return;
  pendingCopy = activeId;
  syncSelection();
  sendLine(`GETSELECTION ${activeId}`);
}

async function copySelection(pageId: number, text: string): Promise<void> {
  if (pendingCopy !== pageId) return;
  pendingCopy = null;
  syncSelection();
  if (pageId !== activeId || !ready || !pages.has(pageId)) return;
  if (!text) {
    setStatus("Nothing selected");
    return;
  }
  const source = socket;
  try {
    await navigator.clipboard.writeText(text);
    if (socket === source && ready && pageId === activeId) setStatus("Copied");
  } catch {
    if (socket !== source || !ready || pageId !== activeId) return;
    copyText.value = text;
    manualCopy.showModal();
    copyText.select();
  }
}

function syncFind(): void {
  const on = ready && features.has("search");
  queryInput.disabled = !on;
  findNext.disabled = !on;
  findPrev.disabled = !on;
  findClear.disabled = !on;
}

function showChallenge(): void {
  const current = challenges[0];
  const next = current?.kind === "authreq" ? current : undefined;
  authRealm.textContent = next?.realm ?? "";
  authUser.value = "";
  authPass.value = "";
  for (const control of [authUser, authPass, authSubmit, authCancel]) control.disabled = !next;
  if (siteDialog.open) siteDialog.close();
  siteValue.setCustomValidity("");
  siteValue.value = "";
  siteMessage.textContent = "";
  if (current?.kind === "dialog") {
    if (authDialog.open) authDialog.close();
    const prompt = current.dialogType === "prompt";
    if (prompt && current.defaultValue === undefined) return;
    siteTitle.textContent = "Page " + current.pageId + " · " + current.origin;
    siteMessage.textContent = current.message;
    siteMessage.scrollTop = 0;
    siteValue.hidden = !prompt;
    siteValue.value = current.defaultValue ?? "";
    siteCancel.hidden = current.dialogType === "alert";
    siteDialog.showModal();
    if (prompt) {
      siteValue.focus();
      siteValue.select();
    } else siteOk.focus();
    return;
  }
  if (!next) {
    if (authDialog.open) authDialog.close();
    return;
  }
  if (!authDialog.open) authDialog.showModal();
  authUser.focus();
  setStatus("sign in");
}

function clearChallenges(): void {
  challenges = [];
  showChallenge();
}

function answerChallenge(value = ""): void {
  const current = challenges[0];
  if (current?.kind !== "authreq") return;
  challenges.shift();
  sendLine(`AUTH ${current.pageId} ${current.scheme}${value ? " " + value : ""}`);
  showChallenge();
}

function submitAuth(): void {
  if (authSubmit.disabled) return;
  const user = authUser.value;
  const password = authPass.value;
  if (user.includes("\n") || password.includes("\n") || user.includes(":")) {
    setStatus("sign in failed");
    return;
  }
  answerChallenge(`${user}:${password}`);
}

function setReady(value: boolean): void {
  ready = value;
  if (!ready) {
    pendingCopy = null;
    manualCopy.close();
  }
  syncSelection();
  goButton.disabled = !value;
  testsButton.disabled = !value;
  configButton.disabled = !value;
  aboutButton.disabled = !value;
  reloadButton.disabled = !value;
  quitButton.disabled = !value;
  reconnectButton.disabled = !value && socket !== null && socket.readyState !== WebSocket.CLOSED;
  probeButton.disabled = !value || !formats.has(pictureFormat);
  urlInput.disabled = !value;
  viewWidthInput.disabled = !value;
  viewHeightInput.disabled = !value;
  viewScaleInput.disabled = !value;
  darkModeInput.disabled = !value || !features.has("darkmode");
  updateBoxesSelect.disabled = !value;
  showMapInput.disabled = !value || clientLevel !== 2;
  formatSelect.disabled = !value || !formats.size;
  qualityInput.disabled = !value;
  colorsSelect.disabled = !value;
  updatesSelect.disabled = !value || !features.has("updates");
  newpageSelect.disabled = !value || !features.has("newpage");
  levelSelect.disabled = !value;
  settingsApply.disabled = !value;
  syncDither();
  newPageButton.disabled = !value || !features.has("multipage") || (features.has("newpage") && popupText !== "allow");
  syncFind();
  refreshButton.disabled = !value;
  applyHistory();
  syncStop();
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

function displayNetworkAuth(): void {
  for (const { body, raw, masked } of authRows.values()) {
    body.textContent = networkAuth.checked ? raw : masked;
  }
}

function hideNetworkAuth(): void {
  networkAuth.checked = false;
  displayNetworkAuth();
}

function dropNetworkRow(row: Element): void {
  authRows.delete(row);
  const img = row.querySelector("img");
  if (img?.src.startsWith("blob:")) URL.revokeObjectURL(img.src);
  row.remove();
}

function applyNetworkFilter(): void {
  networkPanel.classList.toggle("hide-in", !networkIn.checked);
  networkPanel.classList.toggle("hide-out", !networkOut.checked);
  networkPanel.classList.toggle("hide-images", !networkImages.checked);
}

function recordNetwork(
  direction: "in" | "out" | "note",
  text: string,
  image?: { bytes: Uint8Array<ArrayBuffer>; mime: string; alt: string },
): void {
  const nearBottom = networkLog.scrollHeight - networkLog.scrollTop - networkLog.clientHeight < 24;
  const item = document.createElement("li");
  item.dataset.dir = direction;
  if (image) item.dataset.image = "";
  const dir = document.createElement("span");
  dir.className = direction === "out" ? "dir-out" : direction === "in" ? "dir-in" : "dir-note";
  dir.textContent = direction === "note" ? "—" : direction;
  const body = document.createElement("span");
  body.className = "body";
  const masked = text.replace(
    /^(AUTH(?:REQ)? \d+ \S+|DIALOG \d+ \d+ \S+ \S+|DIALOGDEFAULT \d+ \d+|DIALOGREPLY \d+ \d+ \S+) [\s\S]+$/,
    "$1 [redacted]",
  );
  if (masked !== text) authRows.set(item, { body, raw: text, masked });
  body.textContent = networkAuth.checked ? text : masked;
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

function recordInboundBinary(bytes: Uint8Array<ArrayBuffer>): void {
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
  if (!ready || !features.has("search") || queryInput.value.includes("\n")) return;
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

function absoluteScrollLine(page: PageView): string {
  return `SCROLL ${page.id} ${Math.round(page.scrollX)} ${Math.round(page.scrollY)} -1 -1`;
}

function commitScroll(page: PageView): void {
  if (!ready || !features.has("scroll") || page.id !== activeId) return;
  const line = absoluteScrollLine(page);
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
  page.wheelX = page.wheelY = 0;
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
  if (!ready || !features.has("scroll")) return;
  const page = currentPage();
  if (!page) return;
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? page.viewHeight : 1;
  if (event.currentTarget !== screen) {
    setScroll(page, page.scrollX + event.deltaX * unit, page.scrollY + event.deltaY * unit, true);
    return;
  }
  const point = mapPoint(event, true);
  if (!point) return;
  // Preserve fractional trackpad movement without clamping to document bounds.
  page.wheelX += event.deltaX * unit;
  page.wheelY += event.deltaY * unit;
  const dx = Math.trunc(page.wheelX);
  const dy = Math.trunc(page.wheelY);
  if (!dx && !dy) return;
  page.wheelX -= dx;
  page.wheelY -= dy;
  sendLine(`SCROLL ${page.id} ${dx} ${dy} ${point.x} ${point.y}`);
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

function renderUpdateOverlay(page: PageView | null): void {
  updateOverlay.replaceChildren();
  updateOverlay.hidden = !page || !updateBoxCount;
  if (!page || !updateBoxCount) return;
  const frames = page.recentFrames.slice(-updateBoxCount);
  for (const [index, frame] of frames.entries()) {
    const box = document.createElement("div");
    box.className = "update-box";
    box.style.left = `${frame.x * DISPLAY_SCALE}px`;
    box.style.top = `${frame.y * DISPLAY_SCALE}px`;
    box.style.width = `${frame.width * DISPLAY_SCALE}px`;
    box.style.height = `${frame.height * DISPLAY_SCALE}px`;
    box.style.opacity = String(1 - (0.7 * (frames.length - 1 - index)) / Math.max(1, updateBoxCount - 1));
    updateOverlay.append(box);
  }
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
  ditherSelect.disabled = !ready || colorsSelect.value === "full";
}

function formLevel(): 1 | 2 {
  return levelSelect.value === "1" ? 1 : 2;
}

function syncLevelFields(level: 1 | 2): void {
  const advanced = level === 2;
  settingsUpdates.hidden = !advanced;
  settingsPopups.hidden = !advanced;
  settingsAppearance.hidden = !advanced;
  settingsMap.hidden = !advanced;
  settingsNote.textContent = advanced
    ? "Picture, updates, and popups apply when the session reconnects. Viewport, dark mode, and both box settings apply immediately."
    : "Picture applies when the session reconnects. Viewport applies immediately.";
}

function applyLevelChrome(): void {
  const advanced = clientLevel === 2;
  findForm.hidden = !advanced;
  pagesEl.hidden = !advanced;
  reconnectButton.hidden = !advanced;
  mapEl.hidden = !advanced;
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
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 1920 ||
    height > 1080
  ) {
    return "viewport is out of range";
  }
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(scaleText)) return "scale is out of range";
  const scale = Number(scaleText);
  if (!(scale > 0) || scale > 4) return "scale is out of range";
  const quality = qualityInput.value.trim();
  if (!/^(?:[1-9]\d?|100)$/.test(quality)) return "quality is out of range";
  const colors = colorsSelect.value;
  if (colors !== "full" && colors !== "2" && colors !== "16" && colors !== "216" && colors !== "256")
    return "colors are out of range";
  const updates = updatesSelect.value;
  if (updates !== "off" && updates !== "on" && !/^(?:[1-9]|[12]\d|30)$/.test(updates))
    return "updates are out of range";
  if (formatSelect.value !== "png" && formatSelect.value !== "jpeg" && formatSelect.value !== "gif")
    return "format is not supported";
  if (ditherSelect.value !== "n" && ditherSelect.value !== "d" && ditherSelect.value !== "p")
    return "dither is not supported";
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
  darkModeInput.checked = darkMode;
  showMapInput.checked = showMap;
  updateBoxesSelect.value = String(updateBoxCount);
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
  const darkModeChanged = level === 2 && darkMode !== darkModeInput.checked;
  darkMode = darkModeInput.checked;
  showMap = maps;
  updateBoxCount = Number(updateBoxesSelect.value);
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
  renderUpdateOverlay(page);
  renderMapOverlay(currentPage());
  if (prefsChanged || levelChanged) {
    pendingView = viewChanged;
    connect();
    return;
  }
  if (darkModeChanged && features.has("darkmode")) sendLine(`PREFER darkmode ${darkMode ? "on" : "off"}`);
  if (!viewChanged) return;
  pendingView = true;
  flushPendingView();
}

function acceptFormats(negotiated: string[]): void {
  formats.clear();
  for (const format of FORMATS) {
    if (negotiated.includes(format)) formats.add(format);
  }
  for (const option of Array.from(formatSelect.options)) option.disabled = !formats.has(option.value);
  const fallback = FORMATS.find((format) => formats.has(format));
  if (fallback && !formats.has(pictureFormat)) pictureFormat = fallback;
  formatSelect.value = pictureFormat;
  probeButton.textContent = fallback ? `Test ${pictureFormat.toUpperCase()}` : "Test image";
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
    if (pages.get(page.id) === page) setStatus("image decode failed");
  });
}

async function paintFrame(
  page: PageView,
  bytes: Uint8Array<ArrayBuffer>,
  width: number,
  height: number,
  format: string,
  origin: { x: number; y: number } | null,
): Promise<void> {
  const seen = frameEpoch;
  const type = imageMime(format);
  if (!type) {
    setStatus(`unsupported frame format ${format}`);
    return;
  }
  const bitmap = await createImageBitmap(new Blob([bytes], { type }));
  try {
    if (frameEpoch !== seen || pages.get(page.id) !== page) return;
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
      if (page.backing.width !== width || page.backing.height !== height) page.recentFrames.length = 0;
      page.backing.width = width;
      page.backing.height = height;
      page.frameSize = { width, height };
      adoptFrameSize(page, width, height);
    }
    const context = page.backing.getContext("2d");
    if (!context) return;
    context.imageSmoothingEnabled = false;
    context.drawImage(bitmap, origin?.x ?? 0, origin?.y ?? 0);
    page.recentFrames.push({ x: origin?.x ?? 0, y: origin?.y ?? 0, width, height });
    if (page.recentFrames.length > 10) page.recentFrames.shift();
    if (page.id === activeId) {
      blit(page.backing);
      if (updateBoxCount) renderUpdateOverlay(page);
    }
  } finally {
    bitmap.close();
  }
}

async function measureTest(
  bytes: Uint8Array<ArrayBuffer>,
  format: string,
  width: number,
  height: number,
): Promise<void> {
  const source = socket;
  const started = performance.now();
  try {
    const type = imageMime(format);
    if (!type) {
      testEl.textContent = "test decode failed";
      return;
    }
    const bitmap = await createImageBitmap(new Blob([bytes], { type }));
    if (socket !== source) {
      bitmap.close();
      return;
    }
    if (bitmap.width !== width || bitmap.height !== height) {
      bitmap.close();
      testEl.textContent = "test size mismatch";
      return;
    }
    const elapsed = performance.now() - started;
    testEl.textContent = `test ${format} ${bitmap.width}x${bitmap.height} ${elapsed.toFixed(1)} ms`;
    bitmap.close();
  } catch {
    if (socket === source) testEl.textContent = "test decode failed";
  }
}

function finishPageBatch(): void {
  const ids = new Set(batchIds ?? []);
  for (const id of [...pages.keys()]) {
    if (!ids.has(id)) {
      uploads.get(id)?.();
      pages.delete(id);
      rememberedViews.delete(id);
    }
  }
  const current = challenges[0];
  challenges = challenges.filter((challenge) => ids.has(challenge.pageId));
  if (current !== challenges[0]) showChallenge();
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
      features.clear();
      for (const feature of offeredFeatures().split(" ")) {
        if (message.features.includes(feature)) features.add(feature);
      }
      if (!features.has("resume")) sessionId = "";
      break;
    case "formats":
      acceptFormats(message.formats);
      break;
    case "changed": {
      if (!features.has("updates")) break;
      const page = pages.get(message.pageId);
      if (!page) break;
      page.changed = true;
      if (message.pageId === activeId) changedEl.textContent = "changed";
      break;
    }
    case "match": {
      if (!features.has("search")) break;
      const page = pages.get(message.pageId);
      if (!page) break;
      page.findLabel = `${message.index}/${message.total}`;
      if (message.pageId === activeId) findCount.textContent = page.findLabel;
      break;
    }
    case "nomatch": {
      if (!features.has("search")) break;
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
      page.loading = message.loading === 1;
      if (message.loading === 1) {
        resetScroll(page);
        page.findQuery = null;
        page.findLabel = "";
        page.changed = false;
        if (message.pageId === activeId) {
          showFind(page);
          changedEl.textContent = "";
          setStatus("loading");
        }
      } else if (message.pageId === activeId) {
        setStatus("ready");
      }
      syncStop();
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
      if (!features.has("scroll")) break;
      const page = pages.get(message.pageId);
      if (!page) break;
      page.contentWidth = message.contentWidth;
      page.contentHeight = message.contentHeight;
      const reportedX = message.scrollX;
      const reportedY = message.scrollY;
      const reported = reportedX !== undefined && reportedY !== undefined;
      if (reported) {
        page.scrollX = reportedX;
        page.scrollY = reportedY;
      }
      const beforeX = Math.round(page.scrollX);
      const beforeY = Math.round(page.scrollY);
      setScroll(page, page.scrollX, page.scrollY, false);
      if (reported) {
        // The picture already shows this position. Echoing SCROLL would move the page again.
        page.sentScroll = absoluteScrollLine(page);
      } else if (Math.round(page.scrollX) !== beforeX || Math.round(page.scrollY) !== beforeY) {
        commitScroll(page);
      }
      break;
    }
    case "selection": {
      const page = pages.get(message.pageId);
      if (page && features.has("selection")) {
        page.selectionLength = message.length;
        if (message.pageId === activeId) syncSelection();
      }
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
      features.delete("resume");
      clearChallenges();
      clearTransfers();
      setReady(false);
      setStatus(`shutdown ${message.reason}`.trim());
      break;
    case "error":
      if (pendingCopy !== null && (message.pageId === undefined || message.pageId === pendingCopy)) {
        pendingCopy = null;
        syncSelection();
      }
      if (message.text === "resume failed") {
        sessionId = "";
        features.delete("resume");
      }
      setStatus(message.pageId === undefined ? message.text : `page ${message.pageId}: ${message.text}`);
      break;
    case "download": {
      setStatus(`download ${message.filename}`);
      const href = sameOriginTransfer(message.url);
      if (href) offerDownload(message.filename, href);
      break;
    }
    case "upload":
      if (features.has("upload") && pages.has(message.pageId)) {
        setStatus("upload");
        offerUpload(message.pageId, message.url);
      }
      break;
    case "dialogdefault":
    case "dialogend": {
      const current = challenges.find(
        (item) => item.kind === "dialog" && item.pageId === message.pageId && item.dialogId === message.dialogId,
      );
      if (current?.kind !== "dialog") break;
      const visible = challenges[0] === current;
      if (message.kind === "dialogend") challenges.splice(challenges.indexOf(current), 1);
      else current.defaultValue = message.value;
      if (visible) showChallenge();
      break;
    }
    case "dialog":
      if (!pages.has(message.pageId)) break;
      challenges.push(message);
      if (challenges.length === 1) showChallenge();
      break;
    case "authreq":
      if (!features.has("auth") || !pages.has(message.pageId) || message.scheme !== "basic") break;
      challenges.push(message);
      if (challenges.length === 1) showChallenge();
      break;
    default:
      break;
  }
}

async function onInbound(event: InboundEvent): Promise<void> {
  if (event.type === "text") return copySelection(event.pageId, event.text);
  if (event.type === "message") {
    onServerMessage(event.message);
    return;
  }
  if ((event.type === "frame" || event.type === "test") && !formats.has(event.format)) {
    setStatus(`unnegotiated image format ${event.format}`);
    return;
  }
  if (event.type === "frame") {
    if (event.partial && !features.has("partial")) return;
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
  pendingCopy = null;
  syncSelection();
  setStatus(event.reason);
}

function offeredFeatures(): string {
  return clientLevel === 1 ? "scroll" : LEVEL2_FEATURES;
}

function resetConnection(): void {
  hideNetworkAuth();
  authRows.clear();
  if (socket && socket.readyState !== WebSocket.CLOSED) recordNetwork("note", "disconnected");
  socket?.close();
  socket = null;
  expectImage = null;
  frameEpoch++;
  buttonCounts.clear();
  level1Armed = false;
  scrollDrag = null;
  textFocus = false;
  canBack = false;
  canForward = false;
  pages.clear();
  activeId = 0;
  fitDisplay(null);
  renderScrollbars(null);
  renderUpdateOverlay(null);
  renderMapOverlay(null);
  features.clear();
  formats.clear();
  batchIds = null;
  batchLeft = 0;
  renderTabs();
  setReady(false);
  clearTransfers();
  clearChallenges();
  findCount.textContent = "";
  changedEl.textContent = "";
  focusEl.textContent = "focus none";
  mapEl.textContent = "map 0";
  testEl.textContent = "";
  sessionEl.textContent = "";
  titleEl.textContent = "";
  document.title = "PRP";
  queryInput.value = "";
  showRemoteUrl("about:blank", true);
  screen.getContext("2d")?.clearRect(0, 0, screen.width, screen.height);
}

function quit(): void {
  if (!ready) return;
  sendLine("QUIT");
  sessionId = "";
  rememberedViews.clear();
  pendingView = false;
  resetConnection();
  reconnectButton.hidden = false;
  reconnectButton.textContent = "Connect";
  setStatus("session ended");
}

function connect(): void {
  const resumeToken = clientLevel === 2 && features.has("resume") ? sessionId : "";
  if (!resumeToken) {
    if (ready) sendLine("QUIT");
    rememberedViews.clear();
    sessionId = "";
  }
  resetConnection();
  sawShutdown = false;
  reconnectButton.hidden = clientLevel === 1;
  reconnectButton.disabled = true;
  reconnectButton.textContent = "Reconnect";
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const next = new WebSocket(`${protocol}//${location.host}/prp`);
  socket = next;
  next.binaryType = "arraybuffer";
  const assembler = new InboundAssembler();
  next.addEventListener("open", () => {
    if (socket !== next) return;
    recordNetwork("note", "connected");
    const hello = resumeToken
      ? `HELLO ${PROTOCOL_VERSION} ${viewWidth} ${viewHeight} ${viewScaleText} ${resumeToken}`
      : `HELLO ${PROTOCOL_VERSION} ${viewWidth} ${viewHeight} ${viewScaleText}`;
    sendLine(hello);
    sendLine(`FEATURES ${offeredFeatures()}`);
    sendLine(`FORMATS ${FORMATS.join(" ")}`);
    sendLine(`PREFER format ${pictureFormat}`);
    sendLine(`PREFER quality ${jpegQualityText}`);
    sendLine(`PREFER colors ${colorText}`);
    sendLine(`PREFER dither ${ditherText}`);
    sendLine(`PREFER scale ${viewScaleText}`);
    if (clientLevel === 2) {
      sendLine(`PREFER darkmode ${darkMode ? "on" : "off"}`);
      sendLine(`PREFER updates ${updatesText}`);
      sendLine(`PREFER newpage ${popupText}`);
    }
    sendLine("READY");
    setStatus("handshake");
  });
  next.addEventListener("message", (event) => {
    if (socket !== next || sawShutdown) return;
    if (typeof event.data === "string") {
      recordInboundText(event.data);
      // Keep raw traffic in Network, but skip assembling hit targets for Level 1.
      if (clientLevel === 1 && /^(MAP|AREA) /.test(event.data)) return;
    } else recordInboundBinary(new Uint8Array(event.data as ArrayBuffer));
    const inbound =
      typeof event.data === "string"
        ? assembler.pushText(event.data)
        : assembler.pushBinary(new Uint8Array(event.data as ArrayBuffer));
    for (const item of inbound) void onInbound(item);
  });
  next.addEventListener("close", () => {
    if (socket !== next) return;
    hideNetworkAuth();
    authRows.clear();
    recordNetwork("note", "disconnected");
    expectImage = null;
    clearChallenges();
    clearTransfers();
    setReady(false);
    reconnectButton.hidden = false;
    if (!sessionId) reconnectButton.textContent = "Connect";
    if (!sawShutdown) setStatus("disconnected");
  });
}

function answerDialog(accept: boolean): void {
  const current = challenges[0];
  if (current?.kind !== "dialog" || !siteDialog.open) return;
  const action = accept || current.dialogType === "alert" ? "ok" : "cancel";
  const value = accept && current.dialogType === "prompt" ? siteValue.value : "";
  const reply = formatDialogReply(current.pageId, current.dialogId, action, value);
  if (reply.length > MAX_CLIENT_LINE) {
    siteValue.setCustomValidity("This response is too long. Shorten it or choose Cancel.");
    siteValue.reportValidity();
    return;
  }
  sendLine(reply);
  challenges.shift();
  showChallenge();
}

siteValue.addEventListener("input", () => siteValue.setCustomValidity(""));
siteForm.addEventListener("submit", (event) => {
  event.preventDefault();
  answerDialog(true);
});
siteDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  answerDialog(false);
});
siteCancel.addEventListener("click", () => answerDialog(false));

authForm.addEventListener("submit", (event) => {
  event.preventDefault();
  submitAuth();
});
authDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  answerChallenge();
});
authCancel.addEventListener("click", () => answerChallenge());

actions.addEventListener("click", (event) => {
  if (!(event.target instanceof HTMLButtonElement)) return;
  actions.hidePopover();
  if (selectionActions.contains(event.target)) (textFocus ? keyCapture : screen).focus({ preventScroll: true });
});
manualCopy.addEventListener("close", () => {
  copyText.value = "";
});
copyButton.addEventListener("click", requestCopy);
clearSelection.addEventListener("click", () => sendLine(`CLEARSELECTION ${activeId}`));
requiredElement("#select-all").addEventListener("click", () => sendLine(`SELECTALL ${activeId}`));
requiredElement("#select-document").addEventListener("click", () => sendLine(`SELECTALL ${activeId} document`));

window.addEventListener(
  "keydown",
  (event) => {
    if (
      selectionActions.hidden ||
      event.isComposing ||
      event.altKey ||
      event.shiftKey ||
      actions.matches(":popover-open") ||
      document.querySelector("dialog[open]")
    )
      return;
    if (event.target !== screen && event.target !== keyCapture && event.target !== document.body) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (key === "a") sendLine(`SELECTALL ${activeId}`);
      else if (key === "c") requestCopy();
      else return;
    } else if (key === "escape" && !clearSelection.disabled) {
      sendLine(`CLEARSELECTION ${activeId}`);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  },
  true,
);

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
  if (clientLevel !== 1 || !ready || !features.has("scroll")) return;
  if (event.key !== "PageUp" && event.key !== "PageDown") return;
  if (settingsDialog.open || authDialog.open || siteDialog.open) return;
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
  sendLoad(`NAV ${activeId} /tests`);
});
configButton.addEventListener("click", () => {
  if (configButton.disabled) return;
  const page = currentPage();
  if (page) resetScroll(page);
  urlInput.value = "/config";
  shownUrl = urlInput.value;
  sendLoad(`NAV ${activeId} /config`);
});
aboutButton.addEventListener("click", () => {
  if (aboutButton.disabled) return;
  const page = currentPage();
  if (page) resetScroll(page);
  urlInput.value = "/about";
  shownUrl = urlInput.value;
  sendLoad(`NAV ${activeId} /about`);
});
navForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const target = urlInput.value.trim();
  if (!ready || !target) return;
  const page = currentPage();
  if (page) resetScroll(page);
  urlInput.value = target;
  shownUrl = target;
  sendLoad(`NAV ${activeId} ${target}`);
});

backButton.addEventListener("click", () => {
  if (!backButton.disabled) sendLoad(`BACK ${activeId}`);
});
forwardButton.addEventListener("click", () => {
  if (!forwardButton.disabled) sendLoad(`FORWARD ${activeId}`);
});
reloadButton.addEventListener("click", () => {
  if (!reloadButton.disabled) sendLoad(`RELOAD ${activeId}`);
});
stopButton.addEventListener("click", () => {
  if (stopButton.disabled) return;
  const page = currentPage();
  if (page) page.loading = false;
  syncStop();
  sendLine(`STOP ${activeId}`);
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
  if (!ready || !features.has("search")) return;
  const page = currentPage();
  if (!page) return;
  page.findQuery = null;
  page.findLabel = "";
  showFind(page);
  sendLine(`CLEAR ${activeId}`);
});
probeButton.addEventListener("click", () => {
  if (probeButton.disabled) return;
  const page = currentPage();
  const width = page?.viewWidth ?? viewWidth;
  const height = page?.viewHeight ?? viewHeight;
  sendLine(`TEST ${pictureFormat} ${width} ${height}`);
});
refreshButton.addEventListener("click", () => {
  if (!refreshButton.disabled) sendLine(`REFRESH ${activeId}`);
});
reconnectButton.addEventListener("click", connect);
quitButton.addEventListener("click", quit);
networkAuth.addEventListener("change", displayNetworkAuth);
networkOpen.addEventListener("click", () => {
  const open = networkPanel.hidden;
  if (!open) hideNetworkAuth();
  networkPanel.hidden = !open;
  networkOpen.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) networkLog.scrollTop = networkLog.scrollHeight;
});
networkClear.addEventListener("click", () => {
  for (const row of Array.from(networkLog.children)) dropNetworkRow(row);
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
  screen.focus({ preventScroll: true });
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
