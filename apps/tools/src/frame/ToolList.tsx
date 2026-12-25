import { List, Row, Section } from "@k2b/ui/v2";
import { For } from "solid-js";
import { pageHref, type Site, type SiteTool } from "../site";
import { categories } from "./categories";
import { siteMessages } from "./messages";

/** The given tools by category, each category with its colour and count. */
export const ToolList = (props: { site: Site; tools: readonly SiteTool[] }) => {
  const t = () => siteMessages.resolve([props.site.locale]).t;
  const groups = () =>
    categories
      .map((category) => ({ ...category, tools: props.tools.filter((tool) => tool.category === category.id) }))
      .filter((category) => category.tools.length > 0);
  return (
    <For each={groups()}>
      {(category) => (
        <Section icon={category.icon} color={category.color} title={t()[category.id]} count={category.tools.length}>
          <List label={t()[category.id]}>
            <For each={category.tools}>
              {(tool) => (
                <Row
                  mark={{ icon: tool.icon, color: category.color }}
                  lines={[tool.name, tool.description]}
                  href={pageHref(props.site.locale, tool.id)}
                />
              )}
            </For>
          </List>
        </Section>
      )}
    </For>
  );
};
