// Runs in the remote page. Only a bounded, explicit read returns text to Bun.
export function readSelection(limit: number): { length: number; text?: string } {
  const active = document.activeElement;
  if (active instanceof HTMLInputElement && active.type === "password") return { length: 0 };
  const selection = window.getSelection();
  let text = selection?.toString() ?? "";
  if (
    (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
    active.selectionStart !== null &&
    active.selectionEnd !== null &&
    active.selectionStart !== active.selectionEnd
  ) {
    text = active.value.slice(active.selectionStart, active.selectionEnd);
  }
  const length = new TextEncoder().encode(text).length;
  return length > limit ? { length } : { length, text };
}

export function changeSelection(action: "all" | "document" | "clear"): void {
  const active = document.activeElement;
  const selection = window.getSelection();
  if (!selection) return;
  const field =
    active instanceof HTMLTextAreaElement ||
    (active instanceof HTMLInputElement && /^(text|search|url|password|tel|email|number)$/.test(active.type));
  if (action === "clear") {
    // Email and number inputs expose a native selection without DOM range offsets.
    if (field && active.selectionEnd === null && selection.toString()) {
      selection.modify("move", "forward", "character");
      return;
    }
    if (field && active.selectionEnd !== null) active.setSelectionRange(active.selectionEnd, active.selectionEnd);
    if (!selection.isCollapsed) selection.collapseToEnd();
    return;
  }
  if (action === "all" && field) {
    active.select();
    return;
  }
  let root = document.body ?? document.documentElement;
  if (active instanceof HTMLElement && active.isContentEditable && action === "all") {
    root = active;
    while (root.parentElement?.isContentEditable) root = root.parentElement;
  } else if (active instanceof HTMLElement && (field || active.isContentEditable)) {
    active.blur();
  }
  selection.selectAllChildren(root);
}
