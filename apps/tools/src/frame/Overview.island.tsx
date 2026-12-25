import { isComposingKey } from "@k2b/stdlib/browser";
import { Empty, Illustration, Input, Pane, Section, StatusRow, Tiles } from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { pageHref, type Site } from "../site";
import { findTools } from "./find-tools";
import { siteMessages } from "./messages";
import { ToolList } from "./ToolList";
import ToolScreen from "./ToolScreen";

/**
 * The start page: the tools used often, then every tool by category. The search in the head narrows them. Unlike the
 * Tools app, its words never go into the address, because nothing a person types here may leave the page.
 */
export default function Overview(props: { site: Site }) {
  const t = () => siteMessages.resolve([props.site.locale]).t;
  const [search, setSearch] = createSignal("");
  let field: HTMLInputElement | HTMLTextAreaElement | undefined;
  const searching = () => search().trim() !== "";
  const matches = createMemo(() => findTools(search(), props.site.tools, (tool) => tool.words));
  return (
    <ToolScreen
      site={props.site}
      end={
        <Input
          type="search"
          icon="search"
          label={t().searchLabel}
          placeholder={t().searchLabel}
          value={search()}
          ref={(element) => {
            field = element;
          }}
          onInput={setSearch}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !isComposingKey(event)) setSearch("");
          }}
        />
      }
    >
      <Pane
        label={t().overview}
        scrollKey="tools-overview"
        status={searching() && matches().length > 0 ? <StatusRow lead={t().matchingTools({ count: matches().length })} /> : undefined}
      >
        <Show when={!searching()}>
          <Section icon="star" title={t().quickTools}>
            <Tiles
              label={t().quickTools}
              items={props.site.tools
                .filter((tool) => tool.featured)
                .map((tool) => ({
                  icon: tool.icon,
                  title: tool.name,
                  meta: t()[tool.category],
                  href: pageHref(props.site.locale, tool.id),
                }))}
            />
          </Section>
        </Show>
        <Show
          when={matches().length > 0}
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
          <ToolList site={props.site} tools={matches()} />
        </Show>
      </Pane>
    </ToolScreen>
  );
}
