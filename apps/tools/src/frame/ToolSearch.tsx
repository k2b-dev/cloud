import { isComposingKey } from "@k2b/stdlib/browser";
import { Bar, Button, Empty, Illustration, Input, List, Pane, Row, SearchDialog } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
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

const SearchContent = (props: { site: Site; onClose: () => void }) => {
  const t = () => siteMessages.resolve([props.site.locale]).t;
  const [search, setSearch] = createSignal("");
  const found = createMemo(() => findTools(search(), props.site.tools, (tool) => tool.words));
  let results: HTMLDivElement | undefined;
  let field: HTMLInputElement | HTMLTextAreaElement | undefined;
  const move = (event: KeyboardEvent) => {
    if (isComposingKey(event)) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      results?.querySelector<HTMLElement>('[data-k2-part="Row"]')?.focus();
    }
    const first = found()[0];
    if (event.key === "Enter" && search().trim() && first) void leavePage(pageHref(props.site.locale, first.id));
  };
  return (
    <Pane
      label={t().searchLabel}
      head={
        <Bar
          start={
            <Input
              type="search"
              icon="search"
              label={t().searchLabel}
              placeholder={t().searchPlaceholder}
              value={search()}
              ref={(element) => {
                field = element;
              }}
              onInput={setSearch}
              onKeyDown={move}
            />
          }
          end={<Button variant="ghost" icon="x" label={t().close} onClick={props.onClose} />}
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
                setSearch("");
                field?.focus();
              },
            }}
          />
        }
      >
        <div ref={results}>
          <List label={t().searchLabel} keys={{}}>
            <For each={found()}>
              {(tool) => (
                <Row
                  value={tool.id}
                  mark={{ icon: tool.icon, color: categories.find((category) => category.id === tool.category)?.color }}
                  lines={[tool.name, tool.description]}
                  href={pageHref(props.site.locale, tool.id)}
                />
              )}
            </For>
          </List>
        </div>
      </Show>
    </Pane>
  );
};
