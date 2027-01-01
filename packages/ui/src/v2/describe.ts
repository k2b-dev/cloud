export type DescribeV2Options = {
  /**
   * The page is laid out (a real browser): parts without a box are reported as hidden at this width instead of being
   * described, and a table names the columns it dropped. Leave it off for markup without layout, such as a DOM built
   * from server-rendered HTML.
   */
  layout?: boolean;
};

/**
 * A short text outline of a v2 screen, read from the `data-k2-part` marks of the primitives: which parts stand where,
 * what they say, how many rows a list or table has, and the problems a person would see (an element no primitive
 * owns, loose text, a group in a group, two primary buttons). It costs a few hundred tokens and needs no picture, so
 * an agent reads it after every change and asks for a screenshot only when the outline leaves a doubt.
 *
 * The function is self-contained (no imports, no outer names), so a test can also run it inside a browser page:
 * `await page.evaluate(\`(${describeV2})(document.body, { layout: true })\`)`.
 */
export function describeV2(root: Element, options: DescribeV2Options = {}): string {
  // Parts that always get their own line; the others are words in the line of the part around them.
  const blocks = new Set([
    "Workspace",
    "Pane",
    "Pane.Split",
    "Back",
    "Bar",
    "StatusRow",
    "FilterBar",
    "Nav",
    "Band",
    "Cells",
    "Tiles",
    "Calendar",
    "Board",
    "Board.Tile",
    "Section",
    "SettingsCategory",
    "Pending",
    "Group",
    "List",
    "Digest",
    "Digest.Entry",
    "Row",
    "Table",
    "Facts",
    "Preview",
    "Notice",
    "Prose",
    "Canvas",
    "Field.Row",
    "Field.Beside",
    "Field.Swap",
    "Field",
    "Setting",
    "Disclosure",
    "Toast",
    "Empty",
    "Done",
    "Loading",
    "Failed",
  ]);
  // Parts that get their own line when they stand in the flow of a column, and are words inside a bar or a row.
  const flowBlocks = new Set(["Text", "Inline", "Tabs", "Check", "Choice", "Progress", "Button", "Steps", "Path"]);
  const flow = new Set(["Pane", "Band", "Section", "SettingsCategory", "Group", "Workspace"]);
  // Containers whose children must be primitives (rule 3: fixed places instead of free children).
  const containers: Record<string, string> = {
    "k2-scroll": "Pane",
    "k2-ws-main": "Workspace",
    "k2-split": "Pane.Split",
    "k2-list": "List",
    "k2-group": "Group",
    "k2-group-body": "Group",
    "k2-disc-body": "Disclosure",
    "k2-sec": "Section",
    "k2-setcat-rows": "SettingsCategory",
    "k2-band": "Band",
    "k2-board-body": "Board.Tile",
  };
  // An island of @k2b/ssr (`<solid-island>`, `<solid-client>`) is a wrapper of `display: contents` with no meaning of
  // its own, and v2.css looks through it: so does the outline. Parents, children and siblings skip it.
  const wrapper = (element: Element | null | undefined) => !!element && /^solid-(?:island|client)$/.test(element.localName);
  const parentOf = (element: Element) => {
    let parent = element.parentElement;
    while (parent && wrapper(parent)) parent = parent.parentElement;
    return parent;
  };
  const kids = (element: Element): Element[] => [...element.children].flatMap((child) => (wrapper(child) ? kids(child) : [child]));
  const kidNodes = (element: Element): ChildNode[] =>
    [...element.childNodes].flatMap((node) => (node.nodeType === 1 && wrapper(node as Element) ? kidNodes(node as Element) : [node]));
  const kidsMatching = (element: Element | null | undefined, selector: string) =>
    element ? kids(element).filter((child) => child.matches(selector)) : [];
  const kid = (element: Element | null | undefined, selector: string) => kidsMatching(element, selector)[0] ?? null;
  const nextOf = (element: Element) => {
    const parent = parentOf(element);
    const siblings = parent ? kids(parent) : [];
    return siblings[siblings.indexOf(element) + 1] ?? null;
  };
  const ownedChild = (child: Element) =>
    child.hasAttribute("data-k2-part") ||
    child.hasAttribute("data-slot") ||
    [...child.classList].some((name) => name.startsWith("k2-")) ||
    /^(?:SCRIPT|TEMPLATE)$/.test(child.tagName);

  const lines: string[] = [];
  const problems: string[] = [];
  const clip = (text: string, max = 60) => {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
  };
  const quote = (text: string | null | undefined, max?: number) => (text && text.trim() ? `"${clip(text, max)}"` : "");
  // The phone's floating main action is the Workspace's `primary`, also when it opens a menu (its button is then a
  // menu's, a `Button`): never a part of its own.
  const part = (element: Element | null) => (element?.classList.contains("k2-fab") ? "" : (element?.getAttribute("data-k2-part") ?? ""));
  const partOf = (element: Element): Element | null => element.parentElement?.closest("[data-k2-part]") ?? null;
  /** Inside a box of no height that clips what overflows it (a head that gave way): drawn, but nobody can see it. */
  // A control in a head that gave way (its bar folded to no height under the shell's search) is gone, though it keeps
  // its own box. Only the head: elsewhere a box of no height that clips is a dialog or a sheet on its way in.
  const clippedAway = (element: Element) => {
    const head = element.closest('[data-slot="head"] > .k2-bar');
    if (!head) return false;
    const style = getComputedStyle(head);
    return /hidden|clip/.test(`${style.overflowX} ${style.overflowY}`) && head.getBoundingClientRect().height === 0;
  };
  const hidden = (element: Element) => options.layout === true && (element.getClientRects().length === 0 || clippedAway(element));
  /** A control's words without what is drawn only (`aria-hidden`) and its keycaps (as `wordsOf` in words.ts). */
  const wordsOf = (element: Element): string => {
    const walk = (node: Node): string =>
      node.nodeType === 3
        ? (node.textContent ?? "")
        : node.nodeType === 1 && (node as Element).matches('[aria-hidden="true"], .k2-kbd')
          ? ""
          : [...node.childNodes].map(walk).join("");
    return walk(element);
  };
  /** Sent with the page but no part of it yet (`hidden`): the bar's own "…" and the tabs' "Mehr" while nothing folds. */
  const absent = (element: Element) => element.closest("[hidden]") !== null;
  /** Stands directly in the flow of a column, not in a head, a bar or a row. */
  const inFlow = (element: Element) => {
    const parent = parentOf(element);
    if (!parent) return false;
    // the places of a column; the FilterBar's statements and end are named for tests, inside the bar, and the
    // ErrorScreen's ways out for an overlay, inside the screen
    const place = parent.hasAttribute("data-slot") && !parent.matches(":is(.k2-fbar, .k2-fbar-line) > [data-slot], .k2-es-actions");
    if (parent.classList.contains("k2-scroll") || parent.classList.contains("k2-ws-main") || place) return true;
    // the content of an open folded group, and of an open disclosure, stands in their flow
    if (parent.classList.contains("k2-group-body") || parent.classList.contains("k2-disc-body")) return true;
    return flow.has(part(parent));
  };
  const isLine = (element: Element) => {
    const name = part(element);
    if (blocks.has(name)) return true;
    return flowBlocks.has(name) && inFlow(element);
  };
  /** The text of an element without the quiet extras inside it (a hint, a count). */
  const mainText = (element: Element | null | undefined, skip = "small, .k2-tab-count, .k2-sec-link-meta") => {
    if (!element) return "";
    let text = "";
    for (const node of element.childNodes) {
      if (node.nodeType === 1 && (node as Element).matches(skip)) continue;
      text += node.textContent ?? "";
    }
    return clip(text);
  };
  const flags = (element: Element, names: readonly string[]) =>
    names.filter((name) => element.hasAttribute(`data-${name}`)).map((name) => name);

  /** The words a part contributes to the line of the part around it. */
  const word = (element: Element): string => {
    const name = part(element);
    if (name === "Button") {
      // The label only: an avatar's initials and its keycaps (`Kbd`, a part of its own) are no part of its name.
      const label = element.getAttribute("aria-label") ?? clip(wordsOf(element.querySelector(".k2-btn-label") ?? element));
      const variant = element.getAttribute("data-variant");
      const busy = element.getAttribute("aria-busy") === "true";
      const disabled = element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true";
      return `[${quote(label, 40)}${variant ? ` ${variant}` : ""}${element.hasAttribute("data-menu") ? " menu" : ""}${element.tagName === "A" ? " link" : ""}${busy ? " busy" : disabled ? " disabled" : ""}${element.getAttribute("aria-pressed") === "true" ? " pressed" : ""}]`;
    }
    if (name === "Chip") {
      const kind = element.getAttribute("data-status") ?? element.getAttribute("data-kind");
      return `(${clip(element.textContent ?? "", 30)}${kind && kind !== "plain" ? ` · ${kind}` : ""}${element.hasAttribute("data-quiet") ? " quiet" : ""})`;
    }
    if (name === "Avatar") return `@${element.getAttribute("aria-label") ?? ""}${element.hasAttribute("data-image") ? " picture" : ""}`;
    if (name === "Avatar.Stack") return `@{${element.getAttribute("aria-label") ?? ""}}`;
    if (name === "Mark") {
      const kind = element.querySelector(".k2-mk-kind")?.textContent;
      return `[${element.querySelector("[data-name]")?.getAttribute("data-name") ?? "mark"}${kind ? ` ${kind}` : ""}${element.hasAttribute("data-image") ? " picture" : ""}]`;
    }
    if (name === "Spark") return `spark ${quote(element.getAttribute("aria-label"))}`;
    if (name === "Preview")
      return `Preview ${quote(element.getAttribute("aria-label"))}${element.hasAttribute("data-image") ? " picture" : ""}`;
    if (name === "Nav.Quota") return `quota ${quote(element.getAttribute("aria-label"))}: ${element.getAttribute("aria-valuetext") ?? ""}`;
    if (name === "Icon") return element.getAttribute("aria-label") ? `icon ${quote(element.getAttribute("aria-label"))}` : "";
    if (name === "Text") {
      const type = element.getAttribute("data-type");
      const tone = element.getAttribute("data-tone");
      return `${quote(element.textContent, 50)}${type && type !== "row" ? ` ${type}` : ""}${tone ? ` ${tone}` : ""}`;
    }
    if (name === "Tabs") {
      const tabs = [...element.querySelectorAll(".k2-tab")]
        .filter((tab) => !absent(tab))
        .map((tab) => {
          const count = tab.querySelector(".k2-tab-count")?.textContent;
          return `${mainText(tab)}${count ? ` (${count})` : ""}${tab.getAttribute("aria-current") ? " ✓" : ""}`;
        });
      return `Tabs ${quote(element.getAttribute("aria-label"))}: ${tabs.join(", ")}`;
    }
    if (name === "RecordHead") {
      // The identifiers stand beside the name, in the same place (its kinds are chips and name themselves).
      const ids = kidsMatching(parentOf(element), ".k2-record-id").map((id) => clip(id.textContent ?? "", 30));
      return `RecordHead ${quote(element.textContent)}${ids.length ? ` ids: ${ids.join(" · ")}` : ""}`;
    }
    if (name === "Path")
      return `Path: ${[...element.querySelectorAll("a, b")].map((step) => clip(step.textContent ?? "", 24)).join(" › ")}`;
    if (name === "Steps")
      return `Steps ${quote(element.getAttribute("aria-label"))}: ${[...element.querySelectorAll(".k2-step")]
        .map((step) => `${clip(step.querySelector(".k2-step-label")?.textContent ?? "", 20)} ${step.getAttribute("data-state")}`)
        .join(" → ")}`;
    if (name === "Toast") return `Toast ${quote(element.textContent)}`;
    if (name === "Input" || name === "Select" || name === "DateInput" || name === "TimeInput") {
      const control = element.querySelector("input, textarea, select");
      // A searching select holds its value in its text input, or in its chips.
      const search = name === "Select" && element.hasAttribute("data-search-select");
      const chips = search ? [...element.querySelectorAll(":scope > .k2-chip")].map((chip) => clip(chip.textContent ?? "", 24)) : [];
      // A select without a choice shows its placeholder in the value's place, marked `data-placeholder`.
      const shownValue = name === "Select" && !search ? element.querySelector(".k2-input-value") : null;
      const value = shownValue
        ? shownValue.hasAttribute("data-placeholder")
          ? ""
          : shownValue.textContent
        : chips.length
          ? chips.join(", ")
          : ((control as HTMLInputElement | null)?.value ?? control?.getAttribute("value"));
      const placeholder = shownValue ? shownValue.textContent : control?.getAttribute("placeholder");
      return `${name}${value ? ` ${quote(value, 40)}` : placeholder ? ` placeholder ${quote(placeholder, 40)}` : " empty"}${element.hasAttribute("data-invalid") ? " invalid" : ""}${element.hasAttribute("data-disabled") ? " disabled" : ""}`;
    }
    if (name === "Kbd") {
      // the keyboard the page names (`<html data-k2-keyboard>`): a shortcut whose caps differ holds both
      const shown = element.closest('[data-k2-keyboard="apple"]') ? "[data-k2-kbd-apple]" : "[data-k2-kbd-other]";
      const keys = element.querySelector(shown) ?? element;
      return `[${clip(keys.querySelector(".k2-kbd-name")?.textContent ?? "", 30)}]`;
    }
    if (name === "CodeInput") {
      const control = element.querySelector("input") as HTMLInputElement | null;
      const value = control?.value ?? control?.getAttribute("value") ?? "";
      return `CodeInput ${value.length}/${control?.getAttribute("maxlength") ?? "?"}${element.hasAttribute("data-invalid") ? " invalid" : ""}${element.hasAttribute("data-disabled") ? " disabled" : ""}`;
    }
    if (name === "TagsInput") {
      const tags = [...element.querySelectorAll(":scope > .k2-chip")].map((chip) => clip(chip.textContent ?? "", 24));
      const placeholder = element.querySelector("input")?.getAttribute("placeholder");
      return `TagsInput${tags.length ? `: ${tags.join(", ")}` : placeholder ? ` placeholder ${quote(placeholder, 40)}` : " empty"}${element.hasAttribute("data-invalid") ? " invalid" : ""}${element.hasAttribute("data-disabled") ? " disabled" : ""}`;
    }
    if (name === "Slider") {
      const value =
        element.querySelector(".k2-slider-value")?.textContent ||
        (element.querySelector("input[type=range]") as HTMLInputElement | null)?.value;
      return `Slider ${quote(value ?? "", 20)}${element.hasAttribute("data-disabled") ? " disabled" : ""}`;
    }
    if (name === "ColorInput") {
      // the value as a form sends it: without a code beside it a row shows no text
      const input = element.querySelector(":scope > input[type=hidden]");
      const code = element.hasAttribute("data-none") ? "" : (input?.getAttribute("value") ?? "");
      const swatches = element.querySelectorAll(".k2-color-preset").length;
      return `ColorInput ${quote(code, 20)}${swatches ? ` · ${swatches} swatches` : ""}${element.hasAttribute("data-disabled") ? " disabled" : ""}`;
    }
    if (name === "ImageInput") {
      const button = element.querySelector(".k2-image-end > .k2-btn .k2-btn-label");
      return `ImageInput ${element.querySelector(".k2-image-preview > img") ? "picture" : "empty"} [${clip(button?.textContent ?? "", 30)}]`;
    }
    if (name === "Progress")
      return `Progress ${element.getAttribute("aria-valuenow")}/${element.getAttribute("aria-valuemax")}${element.getAttribute("aria-label") ? ` ${quote(element.getAttribute("aria-label"))}` : ""}`;
    if (name === "Check") {
      const input = element.querySelector("input");
      // Mixed is the input's `indeterminate` in a browser; in server markup only the mark's minus says so.
      const mixed =
        input?.getAttribute("aria-checked") === "mixed" ||
        (input as HTMLInputElement | null)?.indeterminate === true ||
        !!element.querySelector("[data-k2-mark] [data-name='minus']");
      const state = mixed ? "mixed" : (input as HTMLInputElement | null)?.checked || input?.hasAttribute("checked") ? "on" : "off";
      return `${element.hasAttribute("data-switch") ? "Switch" : "Check"} ${quote(element.textContent)} ${state}${element.hasAttribute("data-disabled") ? " disabled" : ""}`;
    }
    if (name === "Choice") {
      const options = [...element.querySelectorAll("label")].map((label) => {
        const input = label.querySelector("input") as HTMLInputElement | null;
        // a chip of an inline choice shows its short form and names the option in hidden text
        const words = label.querySelector(".k2-hidden-text")?.textContent ?? label.textContent ?? "";
        return `${clip(words, 20)}${input?.checked || input?.hasAttribute("checked") ? " ✓" : ""}`;
      });
      const inline = element.hasAttribute("data-inline") ? " inline" : "";
      // A choice in a field is named by the field's label; alone it names itself.
      const label = element.getAttribute("aria-label");
      const disabled = element.getAttribute("aria-disabled") === "true" ? " disabled" : "";
      return `Choice${inline}${label ? ` ${quote(label)}` : ""}${disabled}: ${options.join(", ")}`;
    }
    if (name === "Inline") return words(element).join(" ");
    if (name === "Nav.Item" || name === "Digest.Entry" || name === "Cells.Cell") return quote(element.textContent);
    return name;
  };

  /** The words of the parts inside `element` that have no line of their own. */
  const words = (element: Element): string[] => {
    const found: string[] = [];
    const walk = (node: Element) => {
      for (const child of node.children) {
        if (absent(child)) continue;
        if (child.hasAttribute("data-k2-part")) {
          if (isLine(child) || hidden(child)) continue;
          const text = word(child);
          if (text) found.push(text);
          // A word sums up its own content.
          continue;
        }
        walk(child);
      }
    };
    walk(element);
    return found;
  };

  /** The one line of a block part. */
  const describe = (element: Element): string => {
    const name = part(element);
    const label = element.getAttribute("aria-label");
    const rest = () => words(element);
    switch (name) {
      case "Workspace": {
        const slots = [
          kid(element, ".k2-ws-side") ? "sidebar" : "",
          kid(kid(element, ".k2-ws-main"), "[data-slot=head]") ? "head" : "",
        ].filter(Boolean);
        const fab = kid(element, ".k2-fab");
        return `Workspace${slots.length ? ` (${slots.join(", ")})` : ""}${fab ? ` primary ${quote(fab.textContent)}` : ""}`;
      }
      case "Pane": {
        const width = (element as HTMLElement).style?.getPropertyValue?.("--k2-pane-w");
        const min = (element as HTMLElement).style?.getPropertyValue?.("--k2-pane-min");
        return `Pane${label ? ` ${quote(label)}` : ""}${flags(element, ["detail", "side"])
          .map((flag) => ` ${flag}`)
          .join("")}${width ? ` width ${min || "?"}–${width}` : ""}`;
      }
      case "Back": {
        // the way back of a detail on the phone: its words, and whether it leads by its address
        const button = element.querySelector("[data-k2-part='Button']");
        const name = element.querySelector(":scope > .k2-pane-back-name")?.textContent;
        return `Back ${quote(button?.getAttribute("aria-label") ?? button?.textContent)}${button?.tagName === "A" ? " link" : ""}${
          name ? ` · names ${quote(name)}` : ""
        }`;
      }
      case "FilterBar": {
        // the statements as they read, whether the state differs from its view, and whether views can be saved
        const statements = [...element.querySelectorAll(".k2-fbar-flow [data-k2-part='Statement'] > .k2-stmt-b")].map((words) =>
          quote(words.textContent, 50),
        );
        const reset = element.querySelector(".k2-fbar-reset") ? " · reset" : "";
        const views = element.querySelector(".k2-fbar-end") ? " | view menu" : "";
        return `FilterBar: ${statements.join(" and ") || "no filters"}${reset}${views}`;
      }
      case "Bar":
      case "StatusRow": {
        const start = kid(element, ".k2-bar-start");
        const end = kid(element, ".k2-bar-end");
        if (name === "StatusRow") {
          const lead = element.querySelector(".k2-status-lead")?.textContent;
          const facts = [...element.querySelectorAll(".k2-fact")].map((fact) => clip(fact.textContent ?? "", 30));
          // chips of the statement, such as an exception: [bad "1 ohne Zugriff"]; with layout only the ones in sight
          // (a chip that gave way wraps out of its one line)
          const group = element.querySelector(".k2-status-marks")?.getBoundingClientRect();
          const inSight = (chip: Element) => {
            if (!options.layout || !group) return true;
            const box = chip.getBoundingClientRect();
            return (
              box.width > 0 &&
              box.top >= group.top - 0.5 &&
              box.bottom <= group.bottom + 0.5 &&
              box.left >= group.left - 0.5 &&
              box.right <= group.right + 0.5
            );
          };
          const marks = [...element.querySelectorAll(".k2-status-marks .k2-chip")]
            .filter(inSight)
            .map((chip) => `[${chip.getAttribute("data-status") ? `${chip.getAttribute("data-status")} ` : ""}${quote(chip.textContent)}]`);
          const select = element.querySelector(".k2-mark, [data-k2-mark]") ? " select-all" : "";
          // the deeds of its shortcuts, without the keycaps: StatusRow "15 Kategorien" · keys "Wählen", "Übernehmen"
          const keys = [...element.querySelectorAll(".k2-status-key")].map((key) =>
            quote(
              [...key.childNodes]
                .filter((node) => node.nodeType === 3)
                .map((node) => node.textContent)
                .join(""),
            ),
          );
          if (element.hasAttribute("data-selecting")) return `StatusRow selecting ${quote(lead)}: ${end ? words(end).join(" ") : ""}`;
          // the state the statement's sign shows: StatusRow warn "2 Quellen brauchen dich"
          const sign = element.querySelector(".k2-status-sign")?.getAttribute("data-status");
          return `StatusRow ${sign ? `${sign} ` : ""}${quote(lead)}${marks.length ? ` ${marks.join(" ")}` : ""}${facts.length ? ` · ${facts.join(" · ")}` : ""}${keys.length ? ` · keys ${keys.join(", ")}` : ""}${select}${end ? ` | ${words(end).join(" ")}` : ""}`;
        }
        const startWords = start ? words(start) : [];
        const endWords = end ? words(end) : [];
        return `Bar: ${startWords.join(" ") || "–"}${endWords.length ? ` | ${endWords.join(" ")}` : ""}`;
      }
      case "Nav": {
        const items = [...element.querySelectorAll("[data-k2-part='Nav.Item']")];
        // a tree marks its open place on the tree item around the row
        const current =
          items.find((item) => item.getAttribute("aria-current")) ??
          element.querySelector("[role='treeitem'][aria-current] > [data-k2-part='Nav.Item']");
        const trees = [...element.querySelectorAll("[data-k2-part='Nav.Tree']")].map((tree) => {
          const open = tree.querySelectorAll("[role='treeitem'][aria-expanded='true']").length;
          return `tree ${quote(tree.getAttribute("aria-label"))} (${tree.querySelectorAll("[role='treeitem']").length} shown, ${open} open)`;
        });
        return `Nav ${quote(label)}: ${items.length} entries${trees.length ? `, ${trees.join(", ")}` : ""}${current ? `, current ${quote(current.querySelector(".k2-ni-name")?.textContent)}` : ""}`;
      }
      case "Band": {
        const tone = element.getAttribute("data-tone");
        const print = element.hasAttribute("data-print-region") ? " print" : "";
        return `Band${tone ? ` ${tone}` : ""}${print}${label ? ` ${quote(label)}` : ""}${rest().length ? `: ${rest().join(" ")}` : ""}`;
      }
      case "Cells": {
        const cells = [...element.querySelectorAll("[data-k2-part='Cells.Cell']")].map(
          (cell) =>
            `${clip(cell.querySelector(".k2-cell-label")?.textContent ?? "", 24)} = ${clip(cell.querySelector(".k2-cell-value")?.textContent ?? "", 24)}`,
        );
        return `Cells: ${cells.join(" · ")}`;
      }
      case "Tiles": {
        const tiles = [...element.querySelectorAll(".k2-tile-title")].map((tile) => clip(tile.textContent ?? "", 30));
        const variant = element.getAttribute("data-variant");
        return `Tiles${variant ? ` ${variant}` : ""} ${tiles.length}: ${tiles.join(", ")}${rest().length ? ` ${rest().join(" ")}` : ""}`;
      }
      case "Calendar": {
        const grid = element.querySelector(".k2-calendar-grid");
        const view = grid && hidden(grid) ? "agenda" : "month";
        return `Calendar ${quote(grid?.getAttribute("aria-label"))} ${view} ${rest().join(" ")}`;
      }
      case "Board": {
        const tiles = element.querySelectorAll("[data-k2-part='Board.Tile']").length;
        const empty = element.querySelector(".k2-board-empty .k2-state-title")?.textContent;
        return `Board ${quote(label)}${element.hasAttribute("data-arranged") ? " arranged" : ""}: ${tiles ? `${tiles} tiles` : `empty ${quote(empty)}`}`;
      }
      case "Board.Tile": {
        const title = element.querySelector(".k2-board-title")?.textContent;
        const source = element.querySelector(".k2-board-source")?.textContent;
        const link = element.querySelector(".k2-board-go")?.getAttribute("href");
        return `Board.Tile ${quote(title)} ${element.getAttribute("data-size")}${source ? ` · ${clip(source, 30)}` : ""}${link ? ` → ${link}` : ""}`;
      }
      case "Section":
      case "Group": {
        const head = kid(element, name === "Section" ? ".k2-sh" : ".k2-gh");
        const title = head?.querySelector(name === "Section" ? ":scope > :is(h2, h3)" : ".k2-gh-title")?.childNodes[0]?.textContent;
        const count = head?.querySelector(".k2-sh-count, .k2-gh-count")?.textContent;
        const meta = head?.querySelector(".k2-sh-meta, .k2-gh-meta")?.textContent;
        const summary = kid(element, ".k2-sec-summary")?.textContent;
        const more = mainText(kid(element, ".k2-sec-link"));
        const headWords = head ? words(head) : [];
        return `${name} ${quote(title)}${count ? ` (${count})` : ""}${element.hasAttribute("data-folded") ? " folded" : ""}${meta ? ` · ${clip(meta, 40)}` : ""}${headWords.length ? ` ${headWords.join(" ")}` : ""}${summary ? ` — ${quote(summary)}` : ""}${more ? ` → ${quote(more, 40)}` : ""}`;
      }
      case "Pending": {
        const tiles = [...element.querySelectorAll(".k2-pending-tile")]
          .filter((tile) => !hidden(tile))
          .map((tile) => {
            const text = (selector: string) => mainText(tile.querySelector(selector));
            const end = tile.querySelector(".k2-pending-end");
            const details = [".k2-pending-amount", ".k2-pending-due"].map(text).filter(Boolean);
            const tail = end ? words(end) : [];
            return `${[text(".k2-pending-label"), ...details].join(" · ")}${tile.hasAttribute("data-set") ? " ✓" : ""}${tail.length ? ` ${tail.join(" ")}` : ""}`;
          });
        return `Pending ${quote(label)}${element.hasAttribute("aria-busy") ? " loading" : `: ${tiles.join(", ")}`}`;
      }
      case "List":
      case "Digest":
        return `${name}${label ? ` ${quote(label)}` : ""}: ${kidsMatching(element, name === "List" ? "[data-k2-part='Row']" : "[data-k2-part]").length} entries`;
      case "Row": {
        const lineTexts = [".k2-row-title", ".k2-row-l2", ".k2-row-l3"]
          .map((selector) => (kid(kid(element, ".k2-row-l1"), selector) ?? kid(element, selector))?.textContent)
          .filter((text): text is string => !!text?.trim())
          .map((text) => quote(text, 44));
        const time = kid(element, ".k2-row-time")?.textContent;
        const meta = element.querySelector(".k2-row-meta")?.textContent;
        const lead = kid(element, ".k2-row-lead")?.querySelector("[data-k2-part]");
        const leadWord =
          lead && part(lead) === "Avatar"
            ? ` @${lead.getAttribute("aria-label")}`
            : lead && part(lead) === "Mark"
              ? ` [${lead.querySelector("[data-name]")?.getAttribute("data-name") ?? "mark"}${lead.hasAttribute("data-image") ? " picture" : ""}]`
              : "";
        const state = flags(element, ["unread", "current", "selected", "yours", "strong"]);
        const opens = element.tagName === "A" ? " opens link" : element.tagName === "BUTTON" ? " opens" : "";
        const tail = kidsMatching(element, ".k2-row-end, .k2-row-marks, .k2-row-states").flatMap(words);
        const level = element.getAttribute("data-level");
        return `Row${level ? ` L${level}` : ""}${leadWord} ${lineTexts.join(" / ")}${meta ? ` (${clip(meta, 20)})` : ""}${time ? ` · ${clip(time, 20)}` : ""}${state.length ? ` [${state.join(", ")}]` : ""}${opens}${tail.length ? ` ${tail.join(" ")}` : ""}`;
      }
      case "Table": {
        const table = element.querySelector("table");
        const heads = [...element.querySelectorAll("thead th:not([data-select])")];
        const groups = element.querySelectorAll("tbody > tr[data-group]").length;
        const extras = [
          element.querySelector("thead th[data-select]") ? "select" : "",
          groups ? `${groups} groups` : "",
          element.querySelector("[data-sticky]") ? "sticky" : "",
          table?.getAttribute("role") === "treegrid"
            ? `tree, ${element.querySelectorAll("tbody > tr[aria-expanded='true']").length} open`
            : "",
          nextOf(element)?.classList.contains("k2-table-phone") ? "phone rows" : "",
        ].filter(Boolean);
        const columns = heads.map((th) => {
          const sorted = th.getAttribute("aria-sort");
          const notes = [
            th.getAttribute("data-align") === "end" ? "end" : "",
            th.hasAttribute("data-drop") ? "drops on phone" : "",
            sorted ? `sorted ${sorted}` : th.querySelector(".k2-th-sort") ? "sorts" : "",
          ].filter(Boolean);
          return `${clip(th.textContent ?? "", 20)}${notes.length ? ` (${notes.join(", ")})` : ""}`;
        });
        const dropped =
          options.layout && !(table && hidden(table)) ? heads.filter((th) => hidden(th)).map((th) => clip(th.textContent ?? "", 20)) : [];
        // While it loads, placeholder rows hold the place of the rows: they are counted apart.
        const rows = element.querySelectorAll("tbody > tr:not([data-group]):not([data-loading])").length;
        const placeholders = element.querySelectorAll("tbody > tr[data-loading]").length;
        const loading = table?.getAttribute("aria-busy") === "true" ? ` loading (${placeholders} placeholder rows)` : "";
        const wrap = element.querySelector("[data-wrap]") ? " wrap" : "";
        return `Table ${quote(table?.getAttribute("aria-label"))} ${heads.length} columns × ${rows} rows${loading}${wrap}${extras.length ? ` (${extras.join(", ")})` : ""}: ${columns.join(", ")}${dropped.length ? ` — hidden at this width: ${dropped.join(", ")}` : ""}`;
      }
      case "Facts": {
        const labels = [...element.querySelectorAll("dt")].map(
          (dt) => `${clip(dt.textContent ?? "", 20)}: ${clip(mainText(dt.nextElementSibling), 28)}`,
        );
        const end = kid(element, ".k2-facts-end");
        return `Facts${element.hasAttribute("data-inline") ? " inline" : ""}: ${labels.join(" · ")}${kid(element, ".k2-btn") ? " (copy)" : ""}${end ? ` ${words(end).join(" ")}` : ""}`;
      }
      case "Notice": {
        const title = element.querySelector(".k2-notice-title")?.textContent;
        const text = element.querySelector(".k2-notice-text")?.textContent;
        const end = element.querySelector(".k2-notice-end");
        return `Notice ${element.getAttribute("data-tone")}${title ? ` ${quote(title, 40)}` : ""}: ${quote(text)}${end ? ` ${words(end).join(" ")}` : ""}`;
      }
      case "SettingsCategory": {
        const head = kid(element, ".k2-setcat-head");
        const summary = head?.querySelector("p")?.textContent;
        return `${name} ${quote(head?.firstElementChild?.textContent)}${summary ? ` — ${quote(summary)}` : ""}`;
      }
      case "Prose": {
        const paragraphs = [...element.querySelectorAll("p, li, h1, h2, h3, h4")];
        const text = paragraphs.length ? paragraphs.map((paragraph) => paragraph.textContent ?? "").join(" ") : element.textContent;
        return `Prose ${quote(text, 50)}${paragraphs.length > 1 ? ` (${paragraphs.length} blocks)` : ""}`;
      }
      case "Canvas": {
        const height = element.hasAttribute("data-fill")
          ? "fills its pane"
          : (element as HTMLElement).style?.getPropertyValue?.("--k2-canvas-h");
        return `Canvas ${quote(label)}${height ? ` ${height}` : ""} (free drawing, not measured)`;
      }
      case "Field":
      case "Setting": {
        const fieldLabel = kid(element, ".k2-field-label")?.childNodes[0]?.textContent;
        const message = kid(element, ".k2-field-message");
        const was = kid(element, ".k2-field-was")?.textContent;
        const control = words(element).join(" ");
        return `${name} ${quote(fieldLabel)}: ${control || "no control"}${message ? ` — ${message.hasAttribute("data-error") ? "error" : "hint"} ${quote(message.textContent)}` : ""}${was ? ` (${was})` : ""}`;
      }
      case "Field.Row":
        return "Field.Row";
      case "Field.Beside":
        return "Field.Beside";
      case "Field.Swap":
        return "Field.Swap";
      case "Disclosure": {
        const head = element.querySelector(":scope > .k2-disc-head");
        return `Disclosure ${quote(head?.textContent)} ${head?.getAttribute("aria-expanded") === "true" ? "open" : "closed"}`;
      }
      // The three states of a place that shows data, where the data will stand.
      case "Empty":
      case "Failed": {
        const text = element.querySelector(".k2-state-text")?.textContent;
        const button = element.querySelector("[data-k2-part='Button']");
        return `${name} ${quote(text)}${button ? ` ${word(button)}` : ""}`;
      }
      case "Done":
        return `Done ${quote(element.querySelector(".k2-hidden-text")?.textContent)}`;
      case "Loading": {
        const rows = kidsMatching(element, ".k2-row");
        return `Loading ${rows.length} placeholder rows of ${rows[0]?.getAttribute("data-lines") ?? "1"} lines`;
      }
      case "Digest.Entry": {
        const text = (selector: string) => clip(element.querySelector(selector)?.textContent ?? "", 50);
        const activity = kid(element, "[data-activity]");
        if (activity) {
          const face = kid(kid(activity, ".k2-row-lead"), '.k2-av:not([aria-hidden="true"])');
          const title = mainText(kid(activity, ".k2-row-l1"), ".k2-event-description");
          const description = text(".k2-event-description");
          return `Entry${face ? ` ${word(face)}` : ""} ${quote(title, 50)}${description ? ` — ${quote(description)}` : ""} · ${text(".k2-event-time")}`;
        }
        return `Entry ${text(".k2-digest-date")} ${quote(text(".k2-row-l1"))} (${text(".k2-digest-state")}): ${quote(text(".k2-digest-text"))}${element.tagName === "A" ? " opens link" : ""}`;
      }
      default:
        return word(element);
    }
  };

  const checkChildren = (element: Element) => {
    // A digest is drawn as a list; name it as what it is.
    const owner = element.classList.contains("k2-digest") ? "Digest" : [...element.classList].map((name) => containers[name]).find(Boolean);
    if (!owner) return;
    const where =
      owner === "Pane" ? `Pane ${quote(element.closest("[data-k2-part='Pane']")?.getAttribute("aria-label")) || ""}`.trim() : owner;
    for (const node of kidNodes(element)) {
      if (node.nodeType === 3 && node.textContent?.trim() && owner !== "Band")
        problems.push(`loose text ${quote(node.textContent, 30)} in ${where}: put it in <Text> or <Notice>`);
      if (node.nodeType === 3 && node.textContent?.trim() && owner === "Band")
        problems.push(`loose text ${quote(node.textContent, 30)} in Band: put it in <Text>`);
      if (node.nodeType !== 1) continue;
      checkChild(node as Element, where);
    }
  };
  // On a laid-out page, an element that draws nothing at this width is no part of it (a form whose fields name it), and
  // one without a box of its own (`display: contents`, such as the wrapper of an island) is looked through: its
  // children stand in the container.
  const checkChild = (child: Element, where: string) => {
    // the rule a primitive makes for itself (a split's context column): part of that primitive, not the screen's
    if (ownedChild(child) || child.matches("style[data-k2-rule]")) return;
    if (options.layout && child.getClientRects().length === 0) {
      if (getComputedStyle(child).display === "contents") for (const inner of child.children) checkChild(inner, where);
      return;
    }
    problems.push(
      `plain <${child.tagName.toLowerCase()}> in ${where} ${quote(child.textContent, 30)}: no primitive owns it; use Band, Section, Group, List, Table, Notice or Text`,
    );
  };

  const visit = (element: Element, depth: number) => {
    // A table's phone form and the table never show together; the one out of sight is no part of this width.
    // Without layout the phone form is only named in the table's line.
    if (element.classList.contains("k2-table-phone") && (!options.layout || hidden(element))) return;
    if (options.layout && part(element) === "Table" && hidden(element)) return;
    if (absent(element)) return;
    checkChildren(element);
    let next = depth;
    if (element.hasAttribute("data-k2-part") && isLine(element)) {
      const name = part(element);
      const slot = parentOf(element)?.getAttribute("data-slot");
      if (hidden(element)) {
        lines.push(`${"  ".repeat(depth)}${slot ? `${slot}: ` : ""}${name} (hidden at this width)`);
        return;
      }
      lines.push(`${"  ".repeat(depth)}${slot ? `${slot}: ` : ""}${describe(element)}`);
      next = depth + 1;
      if (name === "Group" && element.parentElement?.closest("[data-k2-part='Group']"))
        problems.push(`Group ${quote(element.getAttribute("aria-label"))} stands in another Group: groups are never nested`);
      else if (name === "Group" && part(partOf(element)) === "Band")
        problems.push(
          `Group ${quote(element.getAttribute("aria-label"))} stands in a Band: put groups in a Section or directly in the Pane`,
        );
      // A table that is wider than its column cuts columns off at the edge; only a large table scrolls sideways.
      if (name === "Table" && options.layout && !element.hasAttribute("data-grid")) {
        const cut = element.scrollWidth - element.clientWidth;
        if (cut > 1)
          problems.push(
            `Table ${quote(element.querySelector("table")?.getAttribute("aria-label"))} is ${Math.round(cut)} px wider than its column at this width, so its last columns are cut off: give it \`phone(row)\`, \`drop\` more columns, or narrow the widths`,
          );
      }
      if (name === "Button")
        problems.push(
          `Button ${quote(element.getAttribute("aria-label") ?? element.textContent, 30)} stands alone in ${part(partOf(element))} and takes its full width: put actions in a Bar end, a Row action, Section/Group actions or Notice actions`,
        );
      // Rows of a long list: the first three, then a count.
      if (name === "List" || name === "Digest") {
        const entries = kids(element).filter((child) => child.hasAttribute("data-k2-part"));
        entries.slice(0, 3).forEach((entry) => visit(entry, next));
        if (entries.length > 3) lines.push(`${"  ".repeat(next)}… ${entries.length - 3} more`);
        for (const child of kids(element)) if (!child.hasAttribute("data-k2-part")) visit(child, next);
        return;
      }
      // "Erneut versuchen" stands only in place of data that failed to load once; a connection that retries on its
      // own says so in the status row without a button, and what a person must fix is a Notice that names the deed.
      if (name === "Failed" && element.closest("[data-k2-part='StatusRow'], [data-k2-part='Bar']"))
        problems.push(
          `Failed ${quote(element.querySelector(".k2-state-text")?.textContent, 30)} stands in a bar: Failed replaces the data that did not load; a connection that retries on its own says so in the StatusRow without a button`,
        );
      if (
        name === "Canvas" ||
        name === "Table" ||
        name === "Prose" ||
        name === "Nav" ||
        name === "Facts" ||
        name === "Tiles" ||
        name === "Pending" ||
        name === "Empty" ||
        name === "Done" ||
        name === "Failed" ||
        name === "Loading"
      )
        return;
    }
    for (const child of element.children) visit(child, next);
  };

  for (const child of root.matches("[data-k2-part]") ? [root] : [...root.children]) visit(child, 0);

  // One primary action per surface: the page, and each open dialog or sheet above it, which has its own (such as
  // "Erstellen" in a dialog over a page whose head creates the thing).
  const surfaces = "dialog, [role='dialog'], [role='alertdialog'], [data-k2-part='Dialog']";
  const surfaceOf = (element: Element) => {
    const surface = element.closest(surfaces);
    return surface && root.contains(surface) ? surface : root;
  };
  const surfaceName = (surface: Element) => {
    const labelledBy = surface.getAttribute("aria-labelledby");
    const title =
      surface.getAttribute("aria-label") ??
      (labelledBy ? surface.ownerDocument.getElementById(labelledBy)?.textContent : undefined) ??
      surface.querySelector(".k2-dialog-title")?.textContent;
    return `dialog${title ? ` ${quote(title, 30)}` : ""}`;
  };
  // The filled action of a floating bar (SelectionBar, UnsavedBar) acts on what is chosen or changed, not on the page: it
  // stands beside the page's own main action on purpose.
  const floating = ".k2-selbar, .k2-unsaved";
  // A SplitButton is one action: the button of its menu takes the main way's look, so only the main way counts.
  const menuOfSplit = (button: Element) => {
    const split = button.closest("[data-k2-part='SplitButton']");
    return !!split && split.querySelector("[data-k2-part='Button']") !== button;
  };
  // The line a scrolled-away head leaves (`Pane headScrolls`) repeats the head's deeds: its copy is no action of its own.
  const headLine = (button: Element) => !!button.closest(".k2-ohead-line");
  // A head's `Button wideOnly` and its twin in a `Pane footPhoneOnly` are one action, each at its own width (Pane): the
  // foot's counts only where the head's has left. Each head button has at most one twin: the first foot primary of the
  // same surface and pane with the same whole label.
  const wholeLabel = (button: Element) => (button.textContent ?? "").replace(/\s+/g, " ").trim();
  const paneOf = (button: Element) => button.closest(".k2-pane");
  const footPrimaries = [...root.querySelectorAll('[data-slot="foot"][data-phone-only] [data-k2-part="Button"][data-variant="primary"]')];
  const phoneTwins = new Set<Element>();
  for (const head of root.querySelectorAll("[data-k2-part='Button'][data-variant='primary'][data-wide-only]")) {
    if (headLine(head) || head.closest('[data-slot="foot"]')) continue;
    const twin = footPrimaries.find(
      (foot) =>
        !phoneTwins.has(foot) &&
        surfaceOf(foot) === surfaceOf(head) &&
        paneOf(foot) === paneOf(head) &&
        wholeLabel(foot) === wholeLabel(head),
    );
    if (twin) phoneTwins.add(twin);
  }
  const allPrimaries = [...root.querySelectorAll("[data-k2-part='Button'][data-variant='primary'], .k2-fab")].filter(
    (button) => !button.closest(floating) && !menuOfSplit(button) && !headLine(button) && (options.layout || !phoneTwins.has(button)),
  );
  const shownPrimaries = allPrimaries.filter((button) => (options.layout ? !hidden(button) : !button.classList.contains("k2-fab")));
  const bySurface = new Map<Element, Element[]>([[root, []]]);
  for (const button of shownPrimaries) {
    const surface = surfaceOf(button);
    bySurface.set(surface, [...(bySurface.get(surface) ?? []), button]);
  }
  // On the phone an open detail is a page of its own, and the list's main action does not float over it on purpose.
  // (its way back shows only then: beside the list on a wide screen the detail is no page, and the check stays)
  const detailIsPage = [...root.querySelectorAll('.k2-pane[data-detail] > [data-k2-part="Back"]')].some((back) => !hidden(back));
  // While entries are chosen the floating main action gives way to the SelectionBar on the phone, on purpose.
  const choosing = [...root.querySelectorAll(".k2-selbar[data-on]")].some((bar) => !hidden(bar));
  // A pane for a wide screen only (`Pane wideOnly`) says its note on the phone in place of its content: a main action
  // inside it stays on the wide screen on purpose, as the pane's whole work does.
  const wideOnlyPane = (button: Element) => !!button.closest(".k2-pane[data-wide-only]");
  if (
    options.layout &&
    !detailIsPage &&
    !choosing &&
    !bySurface.get(root)!.length &&
    allPrimaries.some((button) => surfaceOf(button) === root && !button.classList.contains("k2-fab") && !wideOnlyPane(button))
  )
    problems.push("the primary action is hidden at this width: give Workspace a `primary` action so the phone shows it");
  // Gustav's own deed (a filled button inside a `data-k2b-primary="ai"` scope of the page) is plum and its own role: it
  // stands beside the page's main action, as in every app. Only a second deed of the same role is a finding; a page
  // that is AI as a whole (its scope is the root or above it) keeps one primary.
  const aiDeed = (button: Element) => {
    const scope = button.closest("[data-k2b-primary]");
    return !!scope && scope !== root && root.contains(scope) && scope.getAttribute("data-k2b-primary") === "ai";
  };
  for (const [surface, all] of bySurface)
    for (const primaries of [all.filter((b) => !aiDeed(b)), all.filter(aiDeed)]) {
      // The head's twin of the floating button left without `floats`: on the phone both stand, so name the fix.
      const fab = primaries.find((button) => button.classList.contains("k2-fab"));
      const twin =
        fab &&
        primaries.find(
          (button) =>
            button !== fab && button.closest('[data-slot="head"]') && quote(button.textContent, 24) === quote(fab.textContent, 24),
        );
      if (twin && primaries.length === 2)
        problems.push(
          `the head's ${quote(twin.textContent, 24)} repeats the floating button: mark it \`floats\` so the phone shows the main action once`,
        );
      else if (primaries.length > 1)
        problems.push(
          `${primaries.length} primary buttons ${surface === root ? "" : `in ${surfaceName(surface)} `}(${primaries.map((button) => quote(button.textContent, 24)).join(", ")}): one primary action per ${surface === root ? "page" : "dialog"}; make the others secondary`,
        );
    }
  // Cut text a person sees: a control's label that does not fit its control, a line of a three-line row that wraps.
  if (options.layout) {
    for (const control of root.querySelectorAll(".k2-btn, .k2-chip, .k2-tab")) {
      if (hidden(control)) continue;
      const box = control.getBoundingClientRect();
      const label = control.querySelector(".k2-btn-label") ?? control;
      // words kept only as the name of a control that gave way to its symbol are not cut: they are not in sight at all.
      // Only a label hidden that way counts (at most 1 px, taken out of the flow and clipped away, as sr-only text);
      // a label squeezed to 1 px in a broken layout is still cut.
      const shown = label.getBoundingClientRect();
      const labelStyle = getComputedStyle(label);
      const visuallyHidden =
        label !== control &&
        (shown.width <= 1 || shown.height <= 1) &&
        labelStyle.position === "absolute" &&
        (labelStyle.clipPath !== "none" || labelStyle.clip !== "auto");
      if (visuallyHidden) continue;
      // A label is cut where it clips its words (its scroll width only counts then: an empty hit area around a small
      // button on a touch screen widens it without cutting anything) or where its words run past the control's edge.
      // Words a part inside shortens on purpose (its own clip, such as a name that ends in "…") are that part's.
      const clips = labelStyle.overflowX !== "visible" && label.scrollWidth > label.clientWidth + 1;
      // Every Pane back link may shorten its list name, including when the page has its own heading.
      if (
        clips &&
        control.matches(".k2-pane-back > .k2-btn") &&
        control.getAttribute("data-k2-tip") === label.textContent &&
        labelStyle.textOverflow === "ellipsis" &&
        labelStyle.whiteSpace.startsWith("nowrap") &&
        // Only a compact record head deliberately leaves the arrow alone.
        (shown.width > 1 || labelStyle.getPropertyValue("--k2-back-label-width").trim() === "0px") &&
        shown.left >= box.left - 0.5 &&
        shown.right <= box.right + 0.5
      )
        continue;
      const clippedInside = (node: Node) => {
        for (let up = node.parentElement; up && up !== label; up = up.parentElement)
          if (getComputedStyle(up).overflowX !== "visible") return true;
        return false;
      };
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      let spills = false;
      for (let text = walker.nextNode(); text && !spills; text = walker.nextNode()) {
        if (!text.textContent?.trim() || clippedInside(text)) continue;
        const words = document.createRange();
        words.selectNodeContents(text);
        spills = Array.from(words.getClientRects()).some((r) => r.width > 0 && (r.left < box.left - 0.5 || r.right > box.right + 0.5));
      }
      if (clips || spills || shown.right > box.right + 0.5)
        problems.push(
          `${part(control) || "control"} ${quote(control.getAttribute("aria-label") ?? control.textContent, 30)} cuts its label: give it the room of its whole label`,
        );
    }
    // A toolbar or status row in a row of its own under a pane's head draws no line: the head's line parts the head, the
    // rows and column heads after it draw theirs; so does a bar first in the column right under the head. Only a bar of
    // tabs keeps the line under its tabs.
    for (const place of root.querySelectorAll('[data-slot="status"], .k2-scroll')) {
      const siblings = parentOf(place) ? kids(parentOf(place)!) : [];
      if (!siblings[siblings.indexOf(place) - 1]?.matches('[data-slot="head"]')) continue;
      const bars = place.matches(".k2-scroll")
        ? kids(place)
            .slice(0, 1)
            .filter((first) => first.matches(".k2-bar"))
        : kidsMatching(place, ".k2-bar, .k2-fbar");
      for (const bar of bars) {
        if (hidden(bar) || bar.querySelector(".k2-tabs")) continue;
        if (Number.parseFloat(getComputedStyle(bar).borderBottomWidth) > 0)
          problems.push(
            `${part(bar) || "Bar"} ${quote(bar.textContent, 30)} under the head draws a line under it: a toolbar or status row draws no line of its own; lines part rows and stand under tabs and column heads`,
          );
      }
    }
    for (const line of root.querySelectorAll(".k2-row[data-lines='3'] > :is(.k2-row-l1, .k2-row-l2, .k2-row-l3)")) {
      if (hidden(line)) continue;
      const height = Number.parseFloat(getComputedStyle(line).lineHeight);
      if (height > 0 && line.getBoundingClientRect().height > height * 1.5)
        problems.push(`a line of a three-line Row wraps: ${quote(line.textContent, 30)}; each line stays on one line and ends with "…"`);
    }
  }
  // The floating main action of the phone must not cover a control at the end of the page.
  const fab = options.layout ? [...root.querySelectorAll(".k2-fab")].find((button) => !hidden(button)) : undefined;
  if (fab) {
    const box = fab.getBoundingClientRect();
    // Fields and the buttons of a bar in the content (a form's footer): rows and their buttons slide under it while the
    // list scrolls, which is fine.
    const covered = [...root.querySelectorAll(".k2-btn, input:not(.k2-mark-input), select, textarea")].filter((control) => {
      if (control === fab || fab.contains(control) || hidden(control)) return false;
      const bar = control.closest("[data-k2-part='Bar'], [data-k2-part='Field']");
      if (control.classList.contains("k2-btn") && (part(bar) !== "Bar" || (bar && parentOf(bar)?.hasAttribute("data-slot")))) return false;
      const other = control.getBoundingClientRect();
      return other.right > box.left && other.left < box.right && other.bottom > box.top && other.top < box.bottom;
    });
    if (covered.length)
      problems.push(
        `the floating main action ${quote(fab.textContent, 24)} covers ${covered.map((control) => quote(control.getAttribute("aria-label") ?? control.textContent, 24) || `<${control.tagName.toLowerCase()}>`).join(", ")} at this width: a form or dialog belongs on its own page (route) on the phone`,
      );
  }
  // Forms never nest: markup drops an inner form, and the search in it with it. A search sends itself (`Input send`)
  // and stands in no form of the page.
  for (const inner of root.querySelectorAll("form form"))
    problems.push(
      `a <form> ${quote(inner.getAttribute("aria-label"), 24)} stands inside another <form>: forms never nest, and the browser drops the inner one`,
    );
  for (const search of root.querySelectorAll("form .k2-input[data-search]:not(form)"))
    problems.push(
      `a search ${quote(search.querySelector("input")?.getAttribute("aria-label"), 24)} stands inside a <form>: give its Input \`send\` instead of a form around it`,
    );
  if (!lines.length) problems.push("no v2 part found: render the screen inside an element with the class k2-ui");
  if (problems.length) lines.push("", `Problems (${problems.length}):`, ...problems.map((problem) => `- ${problem}`));
  return lines.join("\n");
}
