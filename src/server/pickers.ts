// Chromium paints the select, color, and date popups into the screenshot, but
// CDP mouse events hit only the page. Clicks pass through the popup. These
// controls get an in-page popup instead, so the picture and the hit target match.

export const pickerMetrics = {
  minMenuWidth: 160,
  optionHeight: 24,
  maxMenuHeight: 240,
  pad: 8,
  sv: 160,
  gap: 8,
  hue: 14,
  readout: 24,
  datePad: 8,
  dateHeader: 32,
  dateWeek: 22,
  dateCell: 28,
  dateFooter: 32,
  dateRows: 6,
  dateIcon: 22,
  selected: "#1a73e8",
};

export type Box = { x: number; y: number; w: number; h: number };
export type Size = { w: number; h: number };
export type Point = { x: number; y: number };

export function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export function hsvToHex(h: number, s: number, v: number): string {
  const hue = ((h % 360) + 360) % 360;
  const chroma = v * s;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = v - chroma;
  let red = 0;
  let green = 0;
  let blue = 0;
  if (hue < 60) {
    red = chroma;
    green = x;
  } else if (hue < 120) {
    red = x;
    green = chroma;
  } else if (hue < 180) {
    green = chroma;
    blue = x;
  } else if (hue < 240) {
    green = x;
    blue = chroma;
  } else if (hue < 300) {
    red = x;
    blue = chroma;
  } else {
    red = chroma;
    blue = x;
  }
  const byte = (channel: number) => Math.round((channel + m) * 255);
  const hex = (channel: number) => byte(channel).toString(16).padStart(2, "0");
  return `#${hex(red)}${hex(green)}${hex(blue)}`;
}

export function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const raw = match?.[1] ?? "000000";
  const red = parseInt(raw.slice(0, 2), 16) / 255;
  const green = parseInt(raw.slice(2, 4), 16) / 255;
  const blue = parseInt(raw.slice(4, 6), 16) / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;
  let hue = 0;
  if (delta !== 0) {
    if (max === red) hue = ((green - blue) / delta) % 6;
    else if (max === green) hue = (blue - red) / delta + 2;
    else hue = (red - green) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  return { h: hue, s: max === 0 ? 0 : delta / max, v: max };
}

export function squareColor(hex: string, localX: number, localY: number): string {
  const { h } = hexToHsv(hex);
  const s = clamp01(localX / pickerMetrics.sv);
  const v = clamp01(1 - localY / pickerMetrics.sv);
  return hsvToHex(h, s, v);
}

export function panelOrigin(anchor: Box, size: Size, viewport: Size): Point {
  let x = anchor.x;
  let y = anchor.y + anchor.h;
  if (y + size.h > viewport.h && anchor.y - size.h >= 0) y = anchor.y - size.h;
  if (x + size.w > viewport.w) x = Math.max(0, viewport.w - size.w);
  if (x < 0) x = 0;
  if (y < 0) y = 0;
  return { x, y };
}

export function colorPanelSize(): Size {
  const metrics = pickerMetrics;
  return {
    w: metrics.pad * 2 + metrics.sv,
    h: metrics.pad * 2 + metrics.sv + metrics.gap + metrics.hue + metrics.gap + metrics.readout,
  };
}

export function datePanelSize(): Size {
  const metrics = pickerMetrics;
  return {
    w: metrics.datePad * 2 + metrics.dateCell * 7,
    h:
      metrics.datePad * 2 +
      metrics.dateHeader +
      metrics.dateWeek +
      metrics.dateCell * metrics.dateRows +
      metrics.dateFooter,
  };
}

export function menuBox(anchor: Box, rows: number, viewport: Size): Box {
  const height = Math.min(
    pickerMetrics.maxMenuHeight,
    Math.max(pickerMetrics.optionHeight, rows * pickerMetrics.optionHeight),
  );
  const size = { w: Math.max(anchor.w, pickerMetrics.minMenuWidth), h: height };
  const origin = panelOrigin(anchor, size, viewport);
  return { x: origin.x, y: origin.y, w: size.w, h: size.h };
}

export function optionPoint(menu: Box, index: number): Point {
  return {
    x: menu.x + menu.w / 2,
    y: menu.y + index * pickerMetrics.optionHeight + pickerMetrics.optionHeight / 2,
  };
}

export function squarePoint(panel: Point, localX: number, localY: number): Point {
  return { x: panel.x + pickerMetrics.pad + localX, y: panel.y + pickerMetrics.pad + localY };
}

export function eventHitsDateIcon(anchor: Box, clientX: number, rtl: boolean): boolean {
  const zone = Math.min(pickerMetrics.dateIcon, anchor.w);
  const local = clientX - anchor.x;
  return rtl ? local <= zone : local >= anchor.w - zone;
}

export function dateIconPoint(anchor: Box): Point {
  const zone = Math.min(pickerMetrics.dateIcon, anchor.w);
  return { x: anchor.x + anchor.w - zone / 2, y: anchor.y + anchor.h / 2 };
}

export function isoDate(year: number, monthIndex: number, day: number): string {
  const date = new Date(year, monthIndex, day);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const dayText = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${dayText}`;
}

export function dateCellPoint(panel: Point, year: number, monthIndex: number, day: number): Point {
  const leading = new Date(year, monthIndex, 1).getDay();
  const index = leading + day - 1;
  const col = index % 7;
  const row = Math.floor(index / 7);
  const metrics = pickerMetrics;
  return {
    x: panel.x + metrics.datePad + col * metrics.dateCell + metrics.dateCell / 2,
    y: panel.y + metrics.datePad + metrics.dateHeader + metrics.dateWeek + row * metrics.dateCell + metrics.dateCell / 2,
  };
}

function installPickers(): void {
  const mark = window as Window & { __prpPickers?: boolean };
  if (mark.__prpPickers) return;
  mark.__prpPickers = true;

  type Arm =
    | { type: "option"; index: number }
    | { type: "day"; iso: string }
    | { type: "sv" }
    | { type: "hue" }
    | { type: "action"; name: "today" | "clear" };

  let host: HTMLElement | null = null;
  let shadow: ShadowRoot | null = null;
  let selectEl: HTMLSelectElement | null = null;
  let colorEl: HTMLInputElement | null = null;
  let dateEl: HTMLInputElement | null = null;
  let hue = 0;
  let sat = 0;
  let val = 0;
  let colorDirty = false;
  let viewYear = 1970;
  let viewMonth = 0;
  let arm: Arm | null = null;
  let place: (() => void) | null = null;

  const sheet = new CSSStyleSheet();
  const metrics = pickerMetrics;
  sheet.replaceSync(`
    :host { all: initial; }
    .panel {
      box-sizing: border-box;
      width: 100%;
      height: 100%;
      margin: 0;
      background: #fff;
      color: #202124;
      font: 14px Arial, sans-serif;
      outline: 1px solid #767676;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.28);
      user-select: none;
      overflow: hidden;
    }
    .menu { padding: 0; overflow: auto; }
    .option, .group {
      box-sizing: border-box;
      height: ${metrics.optionHeight}px;
      line-height: ${metrics.optionHeight}px;
      padding: 0 8px;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .option[aria-selected="true"] { background: ${metrics.selected}; color: #fff; }
    .option[aria-disabled="true"] { color: #9aa0a6; }
    .group { color: #5f6368; font-weight: 700; }
    .color, .date { padding: ${metrics.pad}px; }
    .sv { position: relative; width: ${metrics.sv}px; height: ${metrics.sv}px; }
    .knob {
      position: absolute;
      width: 12px;
      height: 12px;
      margin: -6px 0 0 -6px;
      border: 2px solid #fff;
      border-radius: 50%;
      box-shadow: 0 0 0 1px #202124;
      pointer-events: none;
    }
    .hue {
      position: relative;
      height: ${metrics.hue}px;
      margin-top: ${metrics.gap}px;
      background: linear-gradient(in srgb to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00);
    }
    .readout {
      height: ${metrics.readout}px;
      margin-top: ${metrics.gap}px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .swatch { width: 20px; height: 20px; outline: 1px solid #767676; }
    .hex { font: 13px ui-monospace, monospace; }
    .bar, .week, .foot { display: flex; align-items: center; }
    .bar { height: ${metrics.dateHeader}px; justify-content: space-between; }
    .week { height: ${metrics.dateWeek}px; }
    .days {
      display: grid;
      grid-template-columns: repeat(7, ${metrics.dateCell}px);
      grid-auto-rows: ${metrics.dateCell}px;
    }
    .dow, .day { width: ${metrics.dateCell}px; text-align: center; }
    .dow { height: ${metrics.dateWeek}px; line-height: ${metrics.dateWeek}px; color: #5f6368; font-size: 12px; }
    .day { height: ${metrics.dateCell}px; line-height: ${metrics.dateCell}px; }
    .day[aria-selected="true"] { background: ${metrics.selected}; color: #fff; border-radius: 50%; }
    .day[data-outside="1"] { color: #80868b; }
    .day[aria-disabled="true"] { color: #dadce0; }
    button.nav, .foot button {
      border: 0;
      background: transparent;
      color: #1a73e8;
      font: inherit;
      height: 24px;
      padding: 0 6px;
    }
    button.nav[disabled], .foot button[disabled] { color: #dadce0; }
    .foot { height: ${metrics.dateFooter}px; justify-content: space-between; }
    .title { font-weight: 700; }
  `);

  function pin(element: HTMLElement, property: string, value: string): void {
    element.style.setProperty(property, value, "important");
  }

  function boxOf(element: Element): Box {
    const rect = element.getBoundingClientRect();
    return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
  }

  function viewport(): Size {
    return { w: window.innerWidth, h: window.innerHeight };
  }

  function emitInput(element: HTMLElement): void {
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function emitChange(element: HTMLElement): void {
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function close(): void {
    arm = null;
    place = null;
    selectEl = null;
    colorEl = null;
    dateEl = null;
    host?.remove();
    host = null;
    shadow = null;
  }

  function mount(box: Box): ShadowRoot {
    close();
    const next = document.createElement("prp-picker");
    pin(next, "position", "fixed");
    pin(next, "z-index", "2147483646");
    pin(next, "margin", "0");
    pin(next, "padding", "0");
    pin(next, "border", "0");
    pin(next, "background", "transparent");
    pin(next, "pointer-events", "auto");
    pin(next, "left", `${box.x}px`);
    pin(next, "top", `${box.y}px`);
    pin(next, "width", `${box.w}px`);
    pin(next, "height", `${box.h}px`);
    const root = next.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [sheet];
    document.documentElement?.append(next);
    host = next;
    shadow = root;
    return root;
  }

  function moveHost(box: Box): void {
    if (!host) return;
    pin(host, "left", `${box.x}px`);
    pin(host, "top", `${box.y}px`);
    pin(host, "width", `${box.w}px`);
    pin(host, "height", `${box.h}px`);
  }

  function partOf(event: Event): HTMLElement | null {
    for (const node of event.composedPath()) {
      if (node instanceof HTMLElement && node.dataset.prpPart) return node;
    }
    return null;
  }

  function controlFrom(event: Event): HTMLSelectElement | HTMLInputElement | null {
    for (const node of event.composedPath()) {
      if (node instanceof HTMLSelectElement || node instanceof HTMLInputElement) return node;
      if (node instanceof HTMLLabelElement) {
        const labeled = node.control;
        if (labeled instanceof HTMLSelectElement || labeled instanceof HTMLInputElement) return labeled;
      }
    }
    return null;
  }

  function isDropdown(select: HTMLSelectElement): boolean {
    return !select.disabled && !select.multiple && select.size <= 1;
  }

  function wantsDate(input: HTMLInputElement, event: MouseEvent): boolean {
    if (input.disabled || input.readOnly) return false;
    const direct = event.composedPath().includes(input);
    if (!direct) return true;
    const rtl = getComputedStyle(input).direction === "rtl";
    return eventHitsDateIcon(boxOf(input), event.clientX, rtl);
  }

  function blocksNative(event: MouseEvent): boolean {
    if (event.button !== 0) return false;
    const control = controlFrom(event);
    if (control instanceof HTMLSelectElement) return isDropdown(control);
    if (!(control instanceof HTMLInputElement) || control.disabled) return false;
    if (control.type === "color") return true;
    if (control.type === "date") return wantsDate(control, event);
    return false;
  }

  function menuRows(select: HTMLSelectElement): number {
    let rows = 0;
    let group: Element | null = null;
    for (const option of select.options) {
      if (option.hidden) continue;
      const parent = option.parentElement;
      if (parent instanceof HTMLOptGroupElement && parent !== group) {
        group = parent;
        rows += 1;
      }
      if (!(parent instanceof HTMLOptGroupElement)) group = null;
      rows += 1;
    }
    return Math.max(1, rows);
  }

  function openSelect(select: HTMLSelectElement): void {
    const anchor = boxOf(select);
    const box = menuBox(anchor, menuRows(select), viewport());
    const root = mount(box);
    selectEl = select;
    select.focus({ preventScroll: true });
    const panel = document.createElement("div");
    panel.className = "panel menu";
    panel.dataset.prpPart = "panel";
    let group: Element | null = null;
    for (const option of select.options) {
      if (option.hidden) continue;
      const parent = option.parentElement;
      if (parent instanceof HTMLOptGroupElement && parent !== group) {
        group = parent;
        const label = document.createElement("div");
        label.className = "group";
        label.dataset.prpPart = "group";
        label.textContent = parent.label;
        panel.append(label);
      }
      if (!(parent instanceof HTMLOptGroupElement)) group = null;
      const row = document.createElement("div");
      row.className = "option";
      row.dataset.prpPart = "option";
      row.dataset.index = String(option.index);
      row.textContent = option.label || option.text;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", option.selected ? "true" : "false");
      if (option.disabled || (parent instanceof HTMLOptGroupElement && parent.disabled)) {
        row.setAttribute("aria-disabled", "true");
      }
      panel.append(row);
    }
    root.append(panel);
    const selected = panel.querySelector('[aria-selected="true"]');
    if (selected instanceof HTMLElement && panel.scrollHeight > panel.clientHeight) {
      let top = 0;
      for (const child of panel.children) {
        if (child === selected) {
          panel.scrollTop = top;
          break;
        }
        if (child instanceof HTMLElement) top += child.offsetHeight;
      }
    }
    place = () => {
      if (!selectEl || !host) return;
      if (!selectEl.isConnected) {
        close();
        return;
      }
      moveHost(menuBox(boxOf(selectEl), menuRows(selectEl), viewport()));
    };
  }

  function paintColor(): void {
    if (!shadow || !colorEl) return;
    const square = shadow.querySelector(".sv");
    const knob = shadow.querySelector(".sv .knob");
    const hueKnob = shadow.querySelector(".hue .knob");
    const swatch = shadow.querySelector(".swatch");
    const hex = shadow.querySelector(".hex");
    const pure = hsvToHex(hue, 1, 1);
    if (square instanceof HTMLElement) {
      square.style.backgroundImage = `linear-gradient(in srgb to top, #000, transparent), linear-gradient(in srgb to right, #fff, ${pure})`;
    }
    if (knob instanceof HTMLElement) {
      knob.style.left = `${sat * metrics.sv}px`;
      knob.style.top = `${(1 - val) * metrics.sv}px`;
    }
    if (hueKnob instanceof HTMLElement) hueKnob.style.left = `${(hue / 360) * metrics.sv}px`;
    const next = hsvToHex(hue, sat, val);
    if (swatch instanceof HTMLElement) swatch.style.background = next;
    if (hex) hex.textContent = next;
  }

  function setColor(nextHue: number, nextSat: number, nextVal: number): void {
    hue = ((nextHue % 360) + 360) % 360;
    sat = clamp01(nextSat);
    val = clamp01(nextVal);
    if (!colorEl) return;
    const next = hsvToHex(hue, sat, val);
    if (colorEl.value.toLowerCase() !== next) {
      colorEl.value = next;
      colorDirty = true;
      emitInput(colorEl);
    }
    paintColor();
  }

  function colorFromEvent(event: PointerEvent, kind: "sv" | "hue"): void {
    if (!shadow) return;
    const target = shadow.querySelector(kind === "sv" ? ".sv" : ".hue");
    if (!(target instanceof HTMLElement)) return;
    const rect = target.getBoundingClientRect();
    const localX = rect.width <= 0 ? 0 : (event.clientX - rect.left) / rect.width;
    if (kind === "hue") {
      setColor(clamp01(localX) * 360, sat, val);
      return;
    }
    const localY = rect.height <= 0 ? 0 : (event.clientY - rect.top) / rect.height;
    setColor(hue, localX, 1 - localY);
  }

  function openColor(input: HTMLInputElement): void {
    const anchor = boxOf(input);
    const size = colorPanelSize();
    const origin = panelOrigin(anchor, size, viewport());
    const root = mount({ ...origin, ...size });
    colorEl = input;
    colorDirty = false;
    const current = hexToHsv(input.value);
    hue = current.h;
    sat = current.s;
    val = current.v;
    input.focus({ preventScroll: true });
    const panel = document.createElement("div");
    panel.className = "panel color";
    panel.dataset.prpPart = "panel";
    const square = document.createElement("div");
    square.className = "sv";
    square.dataset.prpPart = "sv";
    const knob = document.createElement("div");
    knob.className = "knob";
    square.append(knob);
    const hueBar = document.createElement("div");
    hueBar.className = "hue";
    hueBar.dataset.prpPart = "hue";
    const hueKnob = document.createElement("div");
    hueKnob.className = "knob";
    hueBar.append(hueKnob);
    const readout = document.createElement("div");
    readout.className = "readout";
    readout.dataset.prpPart = "panel";
    const swatch = document.createElement("div");
    swatch.className = "swatch";
    const hex = document.createElement("span");
    hex.className = "hex";
    readout.append(swatch, hex);
    panel.append(square, hueBar, readout);
    root.append(panel);
    paintColor();
    place = () => {
      if (!colorEl || !host) return;
      if (!colorEl.isConnected) {
        close();
        return;
      }
      const next = panelOrigin(boxOf(colorEl), colorPanelSize(), viewport());
      moveHost({ ...next, ...colorPanelSize() });
    };
  }

  function dateAllowed(input: HTMLInputElement, iso: string): boolean {
    if (!iso) return !input.required;
    if (input.min && iso < input.min) return false;
    if (input.max && iso > input.max) return false;
    return true;
  }

  function renderDate(): void {
    if (!shadow || !dateEl) return;
    const grid = shadow.querySelector(".days");
    const title = shadow.querySelector(".title");
    if (!(grid instanceof HTMLElement) || !title) return;
    title.textContent = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(
      new Date(viewYear, viewMonth, 1),
    );
    grid.replaceChildren();
    const leading = new Date(viewYear, viewMonth, 1).getDay();
    const selected = dateEl.value;
    for (let index = 0; index < metrics.dateRows * 7; index += 1) {
      const date = new Date(viewYear, viewMonth, 1 - leading + index);
      const iso = isoDate(date.getFullYear(), date.getMonth(), date.getDate());
      const cell = document.createElement("div");
      cell.className = "day";
      cell.dataset.prpPart = "day";
      cell.dataset.iso = iso;
      cell.textContent = String(date.getDate());
      cell.setAttribute("role", "gridcell");
      if (date.getMonth() !== viewMonth) cell.dataset.outside = "1";
      if (iso === selected) cell.setAttribute("aria-selected", "true");
      if (!dateAllowed(dateEl, iso)) cell.setAttribute("aria-disabled", "true");
      grid.append(cell);
    }
    const today = shadow.querySelector('[data-prp-part="today"]');
    const clear = shadow.querySelector('[data-prp-part="clear"]');
    const todayIso = isoDate(new Date().getFullYear(), new Date().getMonth(), new Date().getDate());
    if (today instanceof HTMLButtonElement) today.disabled = !dateAllowed(dateEl, todayIso);
    if (clear instanceof HTMLButtonElement) clear.disabled = !dateAllowed(dateEl, "");
  }

  function shiftMonth(delta: number): void {
    const next = new Date(viewYear, viewMonth + delta, 1);
    viewYear = next.getFullYear();
    viewMonth = next.getMonth();
    renderDate();
  }

  function openDate(input: HTMLInputElement): void {
    const anchor = boxOf(input);
    const size = datePanelSize();
    const origin = panelOrigin(anchor, size, viewport());
    const root = mount({ ...origin, ...size });
    dateEl = input;
    const parsed = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.value);
    const shown = parsed
      ? new Date(Number(parsed[1]), Number(parsed[2]) - 1, Number(parsed[3]))
      : new Date();
    viewYear = shown.getFullYear();
    viewMonth = shown.getMonth();
    input.focus({ preventScroll: true });
    const panel = document.createElement("div");
    panel.className = "panel date";
    panel.dataset.prpPart = "panel";
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.dataset.prpPart = "panel";
    const prev = document.createElement("button");
    prev.type = "button";
    prev.className = "nav";
    prev.dataset.prpPart = "prev";
    prev.textContent = "‹";
    prev.setAttribute("aria-label", "Previous month");
    const title = document.createElement("div");
    title.className = "title";
    const next = document.createElement("button");
    next.type = "button";
    next.className = "nav";
    next.dataset.prpPart = "next";
    next.textContent = "›";
    next.setAttribute("aria-label", "Next month");
    bar.append(prev, title, next);
    const week = document.createElement("div");
    week.className = "week";
    week.dataset.prpPart = "panel";
    for (const label of ["S", "M", "T", "W", "T", "F", "S"]) {
      const dow = document.createElement("div");
      dow.className = "dow";
      dow.textContent = label;
      week.append(dow);
    }
    const grid = document.createElement("div");
    grid.className = "days";
    grid.setAttribute("role", "grid");
    const foot = document.createElement("div");
    foot.className = "foot";
    foot.dataset.prpPart = "panel";
    const clear = document.createElement("button");
    clear.type = "button";
    clear.dataset.prpPart = "clear";
    clear.textContent = "Clear";
    const today = document.createElement("button");
    today.type = "button";
    today.dataset.prpPart = "today";
    today.textContent = "Today";
    foot.append(clear, today);
    panel.append(bar, week, grid, foot);
    root.append(panel);
    renderDate();
    place = () => {
      if (!dateEl || !host) return;
      if (!dateEl.isConnected) {
        close();
        return;
      }
      const next = panelOrigin(boxOf(dateEl), datePanelSize(), viewport());
      moveHost({ ...next, ...datePanelSize() });
    };
  }

  function commitOption(index: number): void {
    const select = selectEl;
    const option = select?.options[index];
    if (!select || !option || option.disabled) return;
    const parent = option.parentElement;
    if (parent instanceof HTMLOptGroupElement && parent.disabled) return;
    const changed = select.selectedIndex !== index;
    close();
    if (!changed) return;
    select.selectedIndex = index;
    emitInput(select);
    emitChange(select);
  }

  function commitDate(iso: string): void {
    const input = dateEl;
    if (!input || !dateAllowed(input, iso)) return;
    const changed = input.value !== iso;
    close();
    if (!changed) return;
    input.value = iso;
    emitInput(input);
    emitChange(input);
  }

  function commitColor(): void {
    const input = colorEl;
    if (!input || !colorDirty) return;
    colorDirty = false;
    emitChange(input);
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    const piece = partOf(event);
    if (piece) {
      event.preventDefault();
      const kind = piece.dataset.prpPart;
      if (kind === "option" && piece.getAttribute("aria-disabled") !== "true") {
        arm = { type: "option", index: Number(piece.dataset.index) };
        return;
      }
      if (kind === "day" && piece.getAttribute("aria-disabled") !== "true" && piece.dataset.iso) {
        arm = { type: "day", iso: piece.dataset.iso };
        return;
      }
      if (kind === "sv") {
        arm = { type: "sv" };
        colorFromEvent(event, "sv");
        return;
      }
      if (kind === "hue") {
        arm = { type: "hue" };
        colorFromEvent(event, "hue");
        return;
      }
      if (kind === "prev" || kind === "next") {
        arm = null;
        shiftMonth(kind === "prev" ? -1 : 1);
        return;
      }
      if (kind === "today" || kind === "clear") {
        arm = { type: "action", name: kind };
        return;
      }
      arm = null;
      return;
    }
    if (!blocksNative(event)) {
      if (host) close();
      return;
    }
    event.preventDefault();
    const control = controlFrom(event);
    if (control instanceof HTMLSelectElement) {
      if (selectEl === control) close();
      else openSelect(control);
      return;
    }
    if (control instanceof HTMLInputElement && control.type === "color") {
      if (colorEl === control) close();
      else openColor(control);
      return;
    }
    if (control instanceof HTMLInputElement && control.type === "date") {
      if (dateEl === control) close();
      else openDate(control);
    }
  }

  function onPointerMove(event: PointerEvent): void {
    if (arm?.type === "sv") colorFromEvent(event, "sv");
    else if (arm?.type === "hue") colorFromEvent(event, "hue");
  }

  function onPointerUp(event: PointerEvent): void {
    const pending = arm;
    arm = null;
    if (!pending || event.button !== 0) return;
    const piece = partOf(event);
    if (pending.type === "option") {
      if (piece?.dataset.prpPart === "option" && Number(piece.dataset.index) === pending.index) commitOption(pending.index);
      return;
    }
    if (pending.type === "day") {
      if (piece?.dataset.prpPart === "day" && piece.dataset.iso === pending.iso) commitDate(pending.iso);
      return;
    }
    if (pending.type === "sv" || pending.type === "hue") {
      commitColor();
      return;
    }
    if (piece?.dataset.prpPart !== pending.name) return;
    if (pending.name === "clear") {
      commitDate("");
      return;
    }
    const now = new Date();
    commitDate(isoDate(now.getFullYear(), now.getMonth(), now.getDate()));
  }

  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointermove", onPointerMove, true);
  document.addEventListener("pointerup", onPointerUp, true);
  document.addEventListener("pointercancel", () => {
    arm = null;
  }, true);
  document.addEventListener(
    "mousedown",
    (event) => {
      if (event.button !== 0) return;
      if (partOf(event) || blocksNative(event)) event.preventDefault();
    },
    true,
  );
  // The color chooser opens from the click, after pointerup. Cancel that too.
  document.addEventListener(
    "click",
    (event) => {
      if (event.button !== 0) return;
      if (partOf(event) || blocksNative(event)) event.preventDefault();
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !host) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    },
    true,
  );
  document.addEventListener("scroll", () => place?.(), true);
  window.addEventListener("resize", () => place?.());

  const inputPicker = HTMLInputElement.prototype.showPicker;
  if (typeof inputPicker === "function") {
    HTMLInputElement.prototype.showPicker = function showPicker(this: HTMLInputElement): void {
      if (this.type === "color" && !this.disabled) {
        openColor(this);
        return;
      }
      if (this.type === "date" && !this.disabled && !this.readOnly) {
        openDate(this);
        return;
      }
      inputPicker.call(this);
    };
  }
  const selectProto = HTMLSelectElement.prototype as HTMLSelectElement & { showPicker?: () => void };
  const selectPicker = selectProto.showPicker;
  if (typeof selectPicker === "function") {
    selectProto.showPicker = function showPicker(this: HTMLSelectElement): void {
      if (isDropdown(this)) {
        openSelect(this);
        return;
      }
      selectPicker.call(this);
    };
  }
}

export function pickerScript(): string {
  return `"use strict";const pickerMetrics=${JSON.stringify(pickerMetrics)};\n${clamp01}\n${hsvToHex}\n${hexToHsv}\n${panelOrigin}\n${colorPanelSize}\n${datePanelSize}\n${menuBox}\n${eventHitsDateIcon}\n${isoDate}\n${installPickers}\ninstallPickers();\n`;
}
