import { createMemo, createSignal, onCleanup } from "solid-js";
import { isServer } from "solid-js/web";

/**
 * The sign before a cell's word (`Column icon`) goes by what the cell shows: without a word there is no sign, the sign
 * takes the first word's tone, and only a link or text button that is all the cell shows takes the sign into its area.
 * CSS sees neither words nor which of them comes first, so they are read here, the same from a value on the server
 * (markup) and in the browser (nodes).
 */
type Shown = {
  /** The first word, with the colour token of its tone (without `--k2-`); no tone for an ordinary word. */
  word?: { tone?: string };
  /** What stands directly in the cell's line, in order. */
  standing: ("words" | "control" | "element")[];
};

type Attributes = (name: string) => string | null;

const has = (attributes: Attributes, name: string) => (attributes("class") ?? "").split(/\s+/).includes(name);

/**
 * The colour of a chip's words, where it is not the ordinary ink. A quiet chip colours them only for a warning and a
 * failure; its other states have the colour in the dot alone.
 */
const chipTone = (attributes: Attributes) => {
  const status = attributes("data-status");
  if (attributes("data-quiet") !== null) return status === "warn" ? "warn-ink" : status === "bad" ? "bad" : undefined;
  if (status === "ok" || status === "warn" || status === "bad") return status;
  const kind = attributes("data-kind");
  return status === "running" || kind === "yours" ? "blue-ink" : kind === "ai" ? "ai" : undefined;
};

/** The tone an element gives its words: a `Text tone`, a `Chip` with coloured words, a `Button danger`. */
const toneOf = (attributes: Attributes): string | undefined => {
  if (has(attributes, "k2-text")) {
    const tone = attributes("data-tone");
    return tone === "warn" ? "warn-ink" : tone === "app" ? "app-text" : (tone ?? undefined);
  }
  if (has(attributes, "k2-chip")) return chipTone(attributes);
  const danger = has(attributes, "k2-btn") && attributes("data-danger") !== null;
  return danger && attributes("disabled") === null && attributes("aria-disabled") !== "true" ? "button-danger" : undefined;
};

/** A link or text button, whose area may reach over the sign before it. */
const kindOf = (tag: string, attributes: Attributes) => {
  const button = has(attributes, "k2-btn");
  if (button) return attributes("data-variant") === "text" ? "control" : "element";
  return tag === "a" && !has(attributes, "k2-chip") ? "control" : "element";
};

/** Words no one sees in the cell: a closed popover, hidden content, words for screen readers only. */
const unseen = (attributes: Attributes) =>
  attributes("popover") !== null || attributes("hidden") !== null || has(attributes, "k2-sr") || has(attributes, "k2-cell-sign");

const MARKUP = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g;
const ATTRIBUTE = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g;
const EMPTY_ELEMENTS = new Set(["area", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** Reads the server's markup of a value's element into `into`. */
const readMarkup = (html: string, into: Shown) => {
  const open: { tone?: string; unseen: boolean }[] = [];
  for (const [, closing, name, written = "", text] of html.matchAll(MARKUP)) {
    const inside = open.at(-1);
    if (text !== undefined) {
      if (inside?.unseen || !text.trim()) continue;
      if (!inside) into.standing.push("words");
      into.word ??= { tone: inside?.tone };
    } else if (name === undefined) continue;
    else if (closing) open.pop();
    else {
      const values = new Map(Array.from(written.matchAll(ATTRIBUTE), ([, key, a, b, c]) => [key, a ?? b ?? c ?? ""]));
      const attributes: Attributes = (key) => values.get(key) ?? null;
      const hidden = !!inside?.unseen || unseen(attributes);
      if (!inside && !hidden) into.standing.push(kindOf(name.toLowerCase(), attributes));
      if (!written.endsWith("/") && !EMPTY_ELEMENTS.has(name.toLowerCase()))
        open.push({ tone: toneOf(attributes) ?? inside?.tone, unseen: hidden });
    }
  }
};

/** Reads `shown` (a cell's value, or a line's nodes): `tone` and `inside` are those of the element around it. */
const read = (shown: unknown, into: Shown, tone?: string, inside = false) => {
  if (typeof shown === "string" || typeof shown === "number") {
    if (!String(shown).trim()) return;
    if (!inside) into.standing.push("words");
    into.word ??= { tone };
  }
  // the dynamic parts of a value, such as `<Show>` or an expression in a fragment
  else if (typeof shown === "function") {
    if (!shown.length) read(shown(), into, tone, inside);
  } else if (Array.isArray(shown)) for (const part of shown) read(part, into, tone, inside);
  else if (typeof shown !== "object" || shown === null) return;
  else if (typeof Node !== "undefined" && shown instanceof Node) {
    if (shown.nodeType === Node.TEXT_NODE) read(shown.textContent, into, tone, inside);
    else if (shown instanceof Element) {
      const attributes: Attributes = (name) => shown.getAttribute(name);
      if (unseen(attributes)) return;
      if (!inside) into.standing.push(kindOf(shown.tagName.toLowerCase(), attributes));
      read([...shown.childNodes], into, toneOf(attributes) ?? tone, true);
    } else if (shown.nodeType === Node.DOCUMENT_FRAGMENT_NODE) read([...shown.childNodes], into, tone, inside);
  } else if ("t" in shown && typeof shown.t === "string") readMarkup(shown.t, into);
};

/** What a cell's value or a line's nodes show. */
export const readShown = (shown: unknown): Shown => {
  const into: Shown = { standing: [] };
  read(shown, into);
  return into;
};

/** Whether two readings say the same. */
const same = (a: Shown | undefined, b: Shown | undefined) =>
  a?.word?.tone === b?.word?.tone && !a?.word === !b?.word && a?.standing.join() === b?.standing.join();

/**
 * The sign of one cell: read from the value, and in the browser from the line itself once its words or tones change
 * in place (`watch`).
 */
export const createCellSign = (value: () => unknown, name: () => string | undefined) => {
  const said = createMemo(() => readShown(value()));
  // the sign's own attributes follow the reading and are mutations of the line too: only another reading counts
  const [seen, setSeen] = createSignal<Shown | undefined>(undefined, { equals: same });
  const shown = () => seen() ?? said();
  const icon = createMemo(() => (shown().word ? name() : undefined));
  const watch = (line: HTMLElement) => {
    if (isServer || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => setSeen(readShown([...line.childNodes])));
    observer.observe(line, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        "class",
        "hidden",
        "disabled",
        "aria-disabled",
        "data-tone",
        "data-status",
        "data-kind",
        "data-quiet",
        "data-danger",
      ],
    });
    onCleanup(() => observer.disconnect());
  };
  return {
    icon,
    tone: () => shown().word?.tone,
    /** The cell's line starts with an element, not with bare words. */
    leads: () => shown().standing.length > 0 && shown().standing[0] !== "words",
    /** A link or text button is all the cell shows. */
    alone: () => shown().standing.length === 1 && shown().standing[0] === "control",
    watch,
  };
};
