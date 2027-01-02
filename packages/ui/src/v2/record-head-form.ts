import { measureRecordHead } from "./fold-measure";

/**
 * Keeps a record's head (`RecordHead`) in its form while the page is open: where its facts, its name and its quiet line
 * stand (`measureRecordHead`).
 *
 * The form is decided when the page opens, when the head's width changes, and when another record comes: its name, its
 * quiet line or which facts there are. A name that follows what a person types is no other record. Once a person was in
 * a field of the record, no value or control that changes moves anything under the head: a value without room is cut.
 * Before that, such as for a value that loads late, its words come first.
 */

/** What measuring wrote on a head, in the order of `partsOf`, for the head that takes its place. */
type Form = { width: number; facts: string; parts: { style: string | null; marks: string[]; words?: string }[] };

const marks = ["data-k2-beside", "data-k2-long", "data-k2-whole"];

/** The elements that carry a form. */
const partsOf = (head: HTMLElement, more: Element) => [
  head,
  more,
  ...head.querySelectorAll(":scope > .k2-ohead-top > .k2-ohead-name > .k2-record-title"),
  ...more.querySelectorAll(":scope > .k2-ohead-whole > *, :scope > .k2-ohead-line, :scope > .k2-ohead-line > .k2-ohead-facts"),
];

/**
 * The form of a head that left while a person was in a field under it. A page read again after a save draws the record
 * anew in one task and puts the focus back into the same field (`refreshCurrentPath`): the new head takes the form.
 */
let left: Form | undefined;

/** Measures the head now and whenever something changes. `name` and `facts` say whose head it is. Returns the end of it. */
export const keepRecordHead = (head: HTMLElement, name: () => string, facts: () => string): (() => void) => {
  const more = head.nextElementSibling;
  if (!more) return () => {};
  const column = head.closest('[data-slot="head"]')?.parentElement;
  const inContent = (target: EventTarget | null): target is Element =>
    target instanceof Element && column?.contains(target) === true && !head.contains(target) && !more.contains(target);
  const width = () => head.getBoundingClientRect().width;
  const whose = () => [name(), head.querySelector(".k2-ohead-meta")?.textContent, facts()].join("\n");

  let edited = false;
  const onFocus = ({ target }: Event) => {
    edited ||= inContent(target) && target.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
  };
  column?.addEventListener("focusin", onFocus);

  let decided: { width: number; of: string } | undefined;
  const before = left;
  const parts = partsOf(head, more);
  if (before && before.width === width() && before.facts === facts() && before.parts.length === parts.length) {
    parts.forEach((part, index) => {
      const { style, marks: marked, words } = before.parts[index]!;
      if (style) part.setAttribute("style", style);
      for (const mark of marks) part.toggleAttribute(mark, marked.includes(mark));
      if (words !== undefined) part.textContent = words;
    });
    edited = true;
    decided = { width: before.width, of: whose() };
  }
  left = undefined;

  const measure = () => {
    const last = decided;
    decided = { width: width(), of: whose() };
    const same = last?.of === decided.of || inContent(document.activeElement);
    if (!same) edited = false;
    if (last?.width !== decided.width || !same || (measureRecordHead(head, true) && !edited)) measureRecordHead(head, false);
  };
  // after the fold of its deeds (mounted before this), in the same task
  measure();
  let frame = 0;
  // in the next frame, as the fold does: a change inside an observer's delivery can leave others undelivered
  const later = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      measure();
    });
  };
  // Every size the measuring reads, and every word: a part of an app inside a fact or the quiet line changes on its
  // own, without a new prop, and a cut line that gets other words keeps its size.
  const sizes = typeof ResizeObserver === "function" ? new ResizeObserver(later) : undefined;
  const sized = new WeakSet<Element>();
  const watch = () => {
    const found = [head, more].flatMap((part) => [
      ...part.querySelectorAll(
        ":scope > .k2-ohead-top, :scope > .k2-ohead-top > :is(.k2-ohead-end, .k2-chip), :scope .k2-ohead-meta, :scope > .k2-ohead-line .k2-ohead-fact > *",
      ),
    ]);
    for (const part of found) {
      if (sized.has(part)) continue;
      sized.add(part);
      sizes?.observe(part);
    }
  };
  watch();
  const words = new MutationObserver(() => {
    watch();
    // Under a person who types, no frame may show the longer word before it gave way: right after the change, before
    // anything can paint. Else once in the next frame, however many words come.
    if (edited) measure();
    else later();
  });
  for (const part of [head, more]) words.observe(part, { childList: true, characterData: true, subtree: true });
  // a font that arrives late decides anew
  const fonts = () => {
    decided = undefined;
    later();
  };
  document.fonts?.addEventListener("loadingdone", fonts);

  return () => {
    cancelAnimationFrame(frame);
    sizes?.disconnect();
    words.disconnect();
    document.fonts?.removeEventListener("loadingdone", fonts);
    column?.removeEventListener("focusin", onFocus);
    if (!edited || !decided || !inContent(document.activeElement)) return;
    const form: Form = {
      width: decided.width,
      facts: facts(),
      parts: partsOf(head, more).map((part) => ({
        style: part.getAttribute("style"),
        marks: marks.filter((mark) => part.hasAttribute(mark)),
        words: part.parentElement?.matches(".k2-ohead-whole") ? (part.textContent ?? "") : undefined,
      })),
    };
    left = form;
    // for a head that comes in the same task alone
    queueMicrotask(() => {
      if (left === form) left = undefined;
    });
  };
};
