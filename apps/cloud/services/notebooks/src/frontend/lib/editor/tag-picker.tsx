import { isolateHistory } from "@codemirror/commands";
import { StateEffect, StateField } from "@codemirror/state";
import { type EditorView, showTooltip, type Tooltip } from "@codemirror/view";
import { TAG_REGEX } from "@k2b/editor/markdown";
import { isComposingKey } from "@k2b/stdlib/browser";
import { LocaleProvider } from "@k2b/ui";
import { Button, Input, List, Row, Text } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { notebookWorkspaceMessages } from "../../[id]/messages";
import { extractTags } from "../tag-extract";
import { reportUnsent } from "../unsent-words";
import { notebookTagNames } from "./tag-autocomplete";

// Match the number of suggestions in the shared Combobox. Refine the query to reach any tag.
const SUGGESTIONS = 8;
const picker = StateEffect.define<Tooltip | null>();

// A picker never owns a draft or an unconfirmed '#' in the shared document.
// Even an edit from another client invalidates its captured source position.
export const tagPicker = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    if (tr.docChanged || tr.state.readOnly) return null;
    for (const effect of tr.effects) if (effect.is(picker)) return effect.value;
    return value;
  },
  provide: (field) => showTooltip.from(field),
});

export const pickTag = (view: EditorView, anchor: HTMLElement, pos: number, names: readonly string[], notebookId: string) => {
  const { doc } = view.state;
  const locale = anchor.ownerDocument.documentElement.lang || "en";
  const { t } = notebookWorkspaceMessages.resolve([locale]);
  const active = () => view.state.field(tagPicker, false) === tip;
  const close = () => {
    if (active()) view.dispatch({ effects: picker.of(null) });
  };
  const tip: Tooltip = {
    pos,
    create() {
      const dom = document.createElement("div");
      dom.className = "k2-ui nb-tag-picker";
      dom.setAttribute("role", "dialog");
      dom.setAttribute("aria-label", t.addInlineTag);
      const local = extractTags(doc.toString());
      const used = new Set(names);
      const [known, setKnown] = createSignal(new Set(local));
      const [failed, setFailed] = createSignal(false);
      const load = async () => {
        setFailed(false);
        const tags = await notebookTagNames(notebookId);
        if (!active()) return;
        if (tags) setKnown(new Set([...local, ...tags]));
        else setFailed(true);
      };
      void load();
      const choose = (tag: string) => {
        if (!active() || view.state.readOnly || view.state.doc !== doc || !anchor.isConnected) return;
        view.dispatch({ changes: { from: pos, insert: " #" + tag }, annotations: isolateHistory.of("full"), userEvent: "input.complete" });
        view.focus();
      };
      const dispose = render(() => {
        const [value, setValue] = createSignal("");
        reportUnsent(() => !!value().trim());
        const query = () => value().trim().replace(/^#/, "").toLowerCase();
        const choices = createMemo(() => {
          const q = query();
          const matches: string[] = [];
          if (q && !used.has(q) && ("#" + q).match(TAG_REGEX)?.[0] === "#" + q) matches.push(q);
          for (const tag of known()) {
            if (tag !== q && tag.includes(q) && !used.has(tag)) matches.push(tag);
            if (matches.length === SUGGESTIONS) break;
          }
          return matches;
        });
        return (
          <LocaleProvider locale={locale}>
            <Input label={t.findInlineTag} placeholder={t.findInlineTag} value={value()} onInput={setValue} />
            <Show when={failed()}>
              <div role="status">
                {t.tagSuggestionsFailed}{" "}
                <Button variant="ghost" onClick={() => void load()}>
                  {t.retry}
                </Button>
              </div>
            </Show>
            <Show
              when={choices().length}
              fallback={
                <span role="status">
                  <Text type="meta">{used.has(query()) ? t.duplicateInlineTag : t.invalidInlineTag}</Text>
                </span>
              }
            >
              <List label={t.findInlineTag} flush cut>
                <For each={choices()}>
                  {(tag) => (
                    <Row
                      icon={known().has(tag) ? "hash" : "plus"}
                      lines={[known().has(tag) ? tag : t.createInlineTag({ tag })]}
                      onOpen={() => choose(tag)}
                    />
                  )}
                </For>
              </List>
            </Show>
          </LocaleProvider>
        );
      }, dom);
      const outside = (event: Event) => {
        if (event.target instanceof Node && !dom.contains(event.target)) close();
      };
      dom.onkeydown = (event) => {
        if (isComposingKey(event)) return;
        const items = Array.from(dom.querySelectorAll<HTMLElement>("input,button"));
        const index = items.findIndex((item) => item === event.target);
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
          anchor.focus({ preventScroll: true });
        } else if (event.key === "Enter" && index === 0) {
          event.preventDefault();
          dom.querySelector<HTMLButtonElement>('[role="list"] button')?.click();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
        }
      };
      return {
        dom,
        offset: { x: 0, y: 5 },
        getCoords: () => anchor.getBoundingClientRect(),
        mount() {
          document.addEventListener("pointerdown", outside, true);
          document.addEventListener("focusin", outside, true);
          queueMicrotask(() => {
            if (active()) dom.querySelector("input")?.focus({ preventScroll: true });
          });
        },
        destroy() {
          document.removeEventListener("pointerdown", outside, true);
          document.removeEventListener("focusin", outside, true);
          dispose();
        },
      };
    },
  };
  view.dispatch({ effects: picker.of(tip) });
};
