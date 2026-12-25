import { hotkeys } from "@k2b/stdlib/solid";
import { type Action, Bar, Button, Nav, type NavGroup, Pane, Path, Workspace } from "@k2b/ui/v2";
import { createSignal, type JSX } from "solid-js";
import { type Locale, pageHref, type Site } from "../site";
import { categories } from "./categories";
import { siteMessages } from "./messages";
import { ToolSearch } from "./ToolSearch";

const otherLanguage: Record<Locale, { locale: Locale; name: string }> = {
  de: { locale: "en", name: "English" },
  en: { locale: "de", name: "Deutsch" },
};

/**
 * The frame of every page: the tools by category in the sidebar with the search and the way to the source, and a head
 * with the place and the other language. Below 1024 px the sidebar opens from the button at the start of the head.
 */
export default function ToolScreen(props: {
  site: Site;
  /** The head's end: the tool's own actions, or the search of the overview. */
  end?: JSX.Element;
  /** The page's main action, which floats on the phone. */
  primary?: Action;
  children: JSX.Element;
}) {
  const t = () => siteMessages.resolve([props.site.locale]).t;
  const [searching, setSearching] = createSignal(false);
  hotkeys.create({ "mod+k": { label: t().searchLabel, run: () => void setSearching(true), inInput: true } });
  const open = () => props.site.tools.find((tool) => tool.id === props.site.open);
  const other = () => otherLanguage[props.site.locale];
  const groups = (): NavGroup[] => [
    { items: [{ label: t().overview, icon: "layout-grid", href: pageHref(props.site.locale), current: !open() }] },
    ...categories
      .map((category) => ({
        label: t()[category.id],
        items: props.site.tools
          .filter((tool) => tool.category === category.id)
          .map((tool) => ({
            label: tool.name,
            icon: tool.icon,
            href: pageHref(props.site.locale, tool.id),
            current: tool.id === props.site.open,
          })),
      }))
      .filter((group) => group.items.length > 0),
  ];
  return (
    <>
      <Workspace
        sidebar={
          <Nav
            title={t().siteName}
            icon="tools"
            actions={[{ label: t().searchLabel, icon: "search", onClick: () => setSearching(true) }]}
            groups={groups()}
            foot={[
              { label: t().source, icon: "code", href: "https://github.com/k2b-dev/cloud/tree/main/apps/tools" },
              { label: t().licenses, icon: "license", href: "/licenses.txt" },
            ]}
          />
        }
        head={
          <Bar
            start={
              <Path
                label={t().siteName}
                items={
                  open() ? [{ label: t().siteName, href: pageHref(props.site.locale) }, { label: open()!.name }] : [{ label: t().siteName }]
                }
              />
            }
            end={
              <>
                {props.end}
                <Button variant="ghost" icon="language" href={pageHref(other().locale, props.site.open)}>
                  {other().name}
                </Button>
              </>
            }
          />
        }
        primary={props.primary}
      >
        {props.children}
      </Workspace>
      <ToolSearch site={props.site} open={searching()} onOpenChange={setSearching} />
    </>
  );
}

/**
 * A tool page as one block from the top: the result and what goes in stand one under the other in one pane, and the
 * page ends after them. A colour leads with its result, a converter with its input. The phone keeps the same order.
 * What goes in and the result bring their own `Section`s, both with `measure`, so a value and its copy stay together.
 */
export const ToolPane = (props: {
  /** What stands first. */
  lead: "result" | "input";
  /** The name of the page's scroll position. */
  scrollKey: string;
  /** The name of the pane. */
  label: string;
  /** Kinds of the tool as tabs. */
  head?: JSX.Element;
  input: JSX.Element;
  result: JSX.Element;
}) => (
  <Pane label={props.label} head={props.head} scrollKey={props.scrollKey}>
    {props.lead === "result" ? (
      <>
        {props.result}
        {props.input}
      </>
    ) : (
      <>
        {props.input}
        {props.result}
      </>
    )}
  </Pane>
);
