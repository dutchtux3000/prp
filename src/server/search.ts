// Runs inside the remote document via page.evaluate, without server-side closures.
export function findRendered({ query, index }: { query: string; index: number }): { total: number; index: number } {
  type Field = HTMLInputElement | HTMLTextAreaElement;
  type Point = { node: Text; offset: number };
  type Hit = { start: Point; end: Point } | { field: Field; offset: number; occurrence: number };
  const selection = window.getSelection();
  const active = document.activeElement;
  if ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && active.selectionStart !== null) {
    active.setSelectionRange(active.selectionStart, active.selectionStart);
  }
  selection?.removeAllRanges();
  if (!query || !document.body) return { total: 0, index: 0 };

  // Match literal text without lowercasing the document, which can change DOM offsets.
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  const fields = new Set(["text", "search", "url", "password", "email", "number", "tel"]);
  const hits: Hit[] = [];
  let text = "";
  let space: Point | null = null;
  const runs: { node: Text; offset: number; at: number }[] = [];

  // Map each contiguous piece of rendered text back to the original DOM.
  function append(node: Text, offset: number, value: string): void {
    // Defer collapsible spaces so trailing whitespace at a block edge disappears.
    if (space) {
      runs.push({ ...space, at: text.length });
      text += " ";
      space = null;
    }
    runs.push({ node, offset, at: text.length });
    text += value;
  }

  function flush(): void {
    space = null;
    if (!text) return;
    let run = 0;
    function point(at: number): Point {
      while (run + 1 < runs.length && runs[run + 1].at <= at) run++;
      const part = runs[run];
      return { node: part.node, offset: part.offset + at - part.at };
    }
    for (const match of text.matchAll(pattern)) {
      const start = point(match.index);
      const end = point(match.index + match[0].length - 1);
      end.offset++;
      hits.push({ start, end });
    }
    text = "";
    runs.length = 0;
  }

  const probe = document.createRange();
  function visit(element: Element): void {
    if (element.matches("script, style, noscript, template")) return;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.getPropertyValue("content-visibility") === "hidden") return;
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      if (style.visibility !== "visible" || !element.getClientRects().length) return;
      flush();
      if (element instanceof HTMLInputElement && !fields.has(element.type)) return;
      let occurrence = 0;
      for (const match of element.value.matchAll(pattern)) {
        hits.push({ field: element, offset: match.index, occurrence: ++occurrence });
      }
      return;
    }
    const boundary = element.tagName === "BR" || (style.display !== "inline" && style.display !== "contents");
    if (boundary) flush();
    for (const child of Array.from(element.childNodes)) {
      if (child instanceof Element) {
        visit(child);
      } else if (child instanceof Text && style.visibility === "visible") {
        probe.selectNodeContents(child);
        if (!probe.getClientRects().length) continue;
        if (style.whiteSpace === "normal" || style.whiteSpace === "nowrap" || style.whiteSpace === "pre-line") {
          for (const part of child.data.matchAll(/[ \t\r\n\f]+|[^ \t\r\n\f]+/g)) {
            if (!/^[ \t\r\n\f]/.test(part[0])) append(child, part.index, part[0]);
            else if (style.whiteSpace === "pre-line" && part[0].includes("\n")) flush();
            else if (text && !space) space = { node: child, offset: part.index };
          }
        } else {
          append(child, 0, child.data);
        }
      }
    }
    if (boundary) flush();
  }

  visit(document.body);
  flush();
  if (!hits.length) return { total: 0, index: 0 };
  const chosen = index > hits.length ? 1 : index < 1 ? hits.length : index;
  const hit = hits[chosen - 1];
  const x = window.scrollX;
  const y = window.scrollY;
  const range = document.createRange();
  let rect: DOMRect;
  if ("field" in hit) {
    const field = hit.field;
    rect = field.getBoundingClientRect();
    if (field.selectionStart !== null) {
      field.focus({ preventScroll: true });
      field.setSelectionRange(hit.offset, hit.offset + query.length);
    } else {
      // Chromium can select a substring in email and number controls through
      // native find, even though these types reject setSelectionRange.
      range.setStartBefore(field);
      range.collapse(true);
      selection?.addRange(range);
      const browser = window as unknown as { find(text: string): boolean };
      for (let i = 0; i < hit.occurrence; i++) {
        if (!browser.find(query) || document.activeElement !== field) {
          selection?.removeAllRanges();
          break;
        }
      }
    }
  } else {
    range.setStart(hit.start.node, hit.start.offset);
    range.setEnd(hit.end.node, hit.end.offset);
    rect = range.getBoundingClientRect();
    selection?.addRange(range);
  }

  // Include all wrapped lines, and undo any automatic scrolling by native find.
  function delta(start: number, size: number, viewport: number): number {
    if (size >= viewport || start < 0) return Math.floor(start);
    return Math.max(0, Math.ceil(start + size - viewport));
  }
  window.scrollTo({
    left: x + delta(rect.left, rect.width, window.innerWidth),
    top: y + delta(rect.top, rect.height, window.innerHeight),
    behavior: "instant",
  });
  return { total: hits.length, index: chosen };
}
