import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { useLocale } from "@k2b/ui";
import { Band, Button, Inline, type NavProps, Pane, type PaneProps, Text } from "@k2b/ui/v2";
import { children, type JSX, Show } from "solid-js";
import { settingsMessages } from "../settings/_components/messages";

export type AreaFrameProps = {
  /** The admin bar with the area's sections, from the server. */
  nav: NavProps;
  /** The area and its start, such as "Grundeinstellungen" at /admin/base. */
  area: { label: string; href: string };
  /** The open section's name and its one sentence. */
  title: string;
  description?: string;
  /** The documentation article of the section, when the Cloud names a documentation website. */
  documentationHref?: string;
  /** More deeds of the section, after its purpose, such as "Test renderer". */
  actions?: JSX.Element;
  /** What stays under the head while the column scrolls, such as a list's status row. */
  status?: PaneProps["status"];
  /** For a section with a list: what stands above its filters, such as the settings that belong to it. */
  above?: PaneProps["above"];
  /** The search and the filters of the section's list: a section that hands it over begins its `children` with the list. */
  controls?: PaneProps["controls"];
  /** A column beside the settings with what belongs to them, such as the latest changes; only when it has some. */
  side?: { label: string; content: JSX.Element };
  children: JSX.Element;
};

/**
 * The frame of one section of an administration area on v2: no head (head rule, 29.11.: the admin bar's current entry
 * names the place), the section's one-line purpose with the guide and the section's deeds after it, then its settings,
 * and a column beside them when the section has one. A settings form brings its own footer with Discard and Save.
 */
export default function AreaFrame(props: AreaFrameProps) {
  const locale = useLocale();
  const s = () => settingsMessages.resolve([locale()]).t;
  // resolved once: the deeds are elements, and asking `props.actions` twice would make them twice
  const actions = children(() => props.actions);
  // the purpose stands in a band of its own, with the room and line the settings recipe gives what leads a page; the
  // guide and the section's deeds follow it there, the first line of the content, instead of in a head
  const purpose = () => (
    <Show when={props.description || props.documentationHref || actions()}>
      <Band>
        <Show when={props.description}>{(description) => <Text muted>{description()}</Text>}</Show>
        <Show when={props.documentationHref || actions()}>
          <Inline>
            <Show when={props.documentationHref}>
              {(href) => (
                <Button variant="text" icon="book" href={href()}>
                  {s().documentation}
                </Button>
              )}
            </Show>
            {actions()}
          </Inline>
        </Show>
      </Band>
    </Show>
  );
  // above a list the purpose scrolls away with what else stands over its filters; in a form it leads the settings
  const listed = "controls" in props;
  const main = () => (
    <Pane
      label={props.title}
      scrollKey={`admin-${props.area.href}-${props.title}`}
      status={props.status}
      above={
        listed ? (
          <>
            {purpose()}
            {props.above}
          </>
        ) : undefined
      }
      controls={props.controls}
    >
      {!listed && purpose()}
      {props.children}
    </Pane>
  );
  return (
    <AdminWorkspace nav={props.nav}>
      <Show when={props.side} fallback={main()}>
        {(side) => (
          <Pane.Split>
            {main()}
            <Pane side label={side().label} width={{ min: 280, default: 340 }} scrollKey={`admin-${props.area.href}-side`}>
              {side().content}
            </Pane>
          </Pane.Split>
        )}
      </Show>
    </AdminWorkspace>
  );
}
