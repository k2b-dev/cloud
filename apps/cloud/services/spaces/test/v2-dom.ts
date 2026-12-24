import type { DomTestHarness } from "../../../../../packages/ui/test/dom";

/**
 * What the v2 dialogs, menus, fields and toasts read from the window that the shared happy-dom harness leaves out: the
 * element classes the focus code of ui-sdk checks, `NodeFilter` for the words a toast announces, and a media query (never
 * the phone) for the dialog's sheet.
 */
export const installV2Globals = (dom: DomTestHarness) => {
  const window = dom.window as unknown as Record<string, unknown>;
  Object.assign(globalThis, {
    HTMLInputElement: window.HTMLInputElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    HTMLSelectElement: window.HTMLSelectElement,
    HTMLButtonElement: window.HTMLButtonElement,
    HTMLSlotElement: window.HTMLSlotElement,
    HTMLFieldSetElement: window.HTMLFieldSetElement,
    HTMLFormElement: window.HTMLFormElement,
    HTMLLabelElement: window.HTMLLabelElement,
    NodeFilter: window.NodeFilter,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
};

/** A button of the page or of an open dialog by its words or its name. */
export const buttonNamed = (dom: DomTestHarness, label: string) =>
  [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === label || button.getAttribute("aria-label") === label,
  );

/** The control of a v2 field by its label's words. */
export const fieldControl = <T extends Element = HTMLInputElement>(dom: DomTestHarness, label: string) => {
  const field = [...dom.document.querySelectorAll('[data-k2-part="Field"]')].find(
    (candidate) => candidate.querySelector("label")?.textContent?.trim().startsWith(label) ?? false,
  );
  return field?.querySelector<T & Element>("input, textarea, button, select") ?? null;
};

/** Sends the open dialog with its main button, the last one of its foot. */
export const sendDialog = (dom: DomTestHarness) => {
  const dialogs = [...dom.document.querySelectorAll<HTMLElement>('[role="dialog"]')];
  const buttons = [...(dialogs.at(-1)?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
  buttons.at(-1)?.click();
};

/**
 * Opens the v2 menu with this name and returns its entry with these words (`aria-disabled="true"` when it cannot be
 * chosen now); a click on it chooses it and closes the menu.
 */
export const menuEntry = async (dom: DomTestHarness, menu: string, entry: string) => {
  dom.document.querySelector<HTMLButtonElement>(`button[aria-label="${menu}"]`)?.click();
  await Bun.sleep(10);
  const open = [...dom.document.querySelectorAll<HTMLElement>('[role="menu"][data-open]')].at(-1);
  return [...(open?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].find((item) => item.textContent?.trim() === entry);
};

/** Picks an option of a v2 `Choice` by its words. */
export const choose = (dom: DomTestHarness, label: string) => {
  const option = [...dom.document.querySelectorAll<HTMLElement>("label")].find((entry) => entry.textContent?.trim() === label);
  (option?.querySelector<HTMLInputElement>("input") ?? option)?.click();
};

/** A value of a v2 `SegmentedControl` by its words. */
export const segment = (dom: DomTestHarness, label: string) =>
  [...dom.document.querySelectorAll<HTMLElement>('[data-k2-part="SegmentedControl"] [role="radio"]')].find(
    (value) => value.textContent?.trim() === label,
  )!;

/**
 * Writes one line into the `MarkdownField` (`@k2b/editor/field`) with this label, as typing would: the focus on its text
 * starts it, the editor arrives (the field loads its code with the first edit, once per file) and stands once it holds
 * the field's text, and the line goes into the editor, which reports it to the host. Returns the editor's text element,
 * where its keys go. happy-dom does not show a value the host sets afterwards, so read the host's state (a button it
 * enables) instead of the editor's text.
 */
export const writeMarkdownField = async (dom: DomTestHarness, label: string, line: string) => {
  const text = dom.document.querySelector<HTMLElement>(`.k2-mdfield-read[role="textbox"][aria-label="${label}"]`);
  const field = text?.closest<HTMLElement>(".k2-mdfield");
  if (!text || !field) throw new Error(`No Markdown field named ${label}`);
  text.focus();
  return writeInEditor(field, line);
};

/** Writes one line into a Markdown field that already has the focus, such as a text edited where it is read. */
export const writeInEditor = async (field: HTMLElement, line: string) => {
  // The editor's code loads once per file; the editor is no longer busy once it stands, and it places its selection
  // (and the focus, if the field had it) right after. Not the focus is the signal: a form may move it on, as the item
  // form puts it on the title a frame after it mounts. The test's timeout bounds the wait.
  while (field.querySelector(".k2b-text-editor")?.getAttribute("aria-busy") !== "false") await Bun.sleep(10);
  await Bun.sleep(0);
  const content = field.querySelector<HTMLElement>(".cm-content");
  const first = content?.querySelector<HTMLElement>(".cm-line");
  if (!content || !first) throw new Error("The editor has no line to write in");
  first.textContent = line;
  content.dispatchEvent(new Event("input", { bubbles: true }));
  // the editor reads the changed line a moment after the input, as from typing
  await Bun.sleep(20);
  return content;
};
