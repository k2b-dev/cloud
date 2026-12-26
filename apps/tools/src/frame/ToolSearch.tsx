import { isComposingKey } from "@k2b/stdlib/browser";
import { Empty, Hit, Illustration, List, Pane, Row, SearchDialog, SearchHead } from "@k2b/ui/v2";
import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { pageHref, type Site } from "../site";
import { categories } from "./categories";
import { findTools } from "./find-tools";
import { leavePage } from "./leave-page";
import { siteMessages } from "./messages";

/** The search over all tools, open to every page. What a person types stays in this dialog and is gone when it closes. */
export const ToolSearch = (props: { site: Site; open: boolean; onOpenChange: (open: boolean) => void }) => (
  <SearchDialog label={siteMessages.resolve([props.site.locale]).t.searchLabel} open={props.open} onOpenChange={props.onOpenChange}>
    <Show when={props.open}>
      <SearchContent site={props.site} onClose={() => props.onOpenChange(false)} />
    </Show>
  </SearchDialog>
);

/** `text` with the searched words marked, wherever they stand in it. */
const marked = (text: string, search: string) => {
  const words = search.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return text;
  const any = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.split(new RegExp(`(${any})`, "gi")).map((part, index) => (index % 2 === 1 ? <Hit>{part}</Hit> : part));
};

const SearchContent = (props: { site: Site; onClose: () => void }) => {
  const t = () => siteMessages.resolve([props.site.locale]).t;
  const id = createUniqueId();
  const [search, setSearch] = createSignal("");
  const [position, setPosition] = createSignal(0);
  const found = createMemo(() => findTools(search(), props.site.tools));
  const current = () => found()[position()];
  let field: HTMLInputElement | undefined;
  const type = (value: string) => {
    setPosition(0);
    setSearch(value);
  };
  const keyDown = (event: KeyboardEvent) => {
    if (isComposingKey(event)) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      event.preventDefault();
      if (found().length > 0) setPosition((position() + step + found().length) % found().length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const tool = current();
      // holding the key that opened the search must not also open its first result
      if (tool && !event.repeat) void leavePage(pageHref(props.site.locale, tool.id));
    }
  };
  return (
    <Pane
      label={t().searchLabel}
      head={
        <SearchHead
          ref={(element) => {
            field = element;
          }}
          label={t().searchLabel}
          placeholder={t().searchPlaceholder}
          value={search()}
          onInput={type}
          onKeyDown={keyDown}
          results={{
            controls: found().length > 0 ? id : undefined,
            expanded: found().length > 0,
            active: current() && `${id}-${current()!.id}`,
          }}
          onCancel={props.onClose}
        />
      }
    >
      <Show
        when={found().length > 0}
        fallback={
          <Empty
            illustration={<Illustration name="search" />}
            text={t().emptyTitle}
            inlineAction={{
              label: t().clearSearch,
              onClick: () => {
                type("");
                field?.focus();
              },
            }}
          />
        }
      >
        <List label={t().searchLabel} results={{ id, marked: current()?.id }}>
          <For each={found()}>
            {(tool) => (
              <Row
                value={tool.id}
                mark={{ icon: tool.icon, color: categories.find((category) => category.id === tool.category)?.color }}
                lines={[marked(tool.name, search()), marked(tool.description, search())]}
                href={pageHref(props.site.locale, tool.id)}
              />
            )}
          </For>
        </List>
      </Show>
    </Pane>
  );
};
