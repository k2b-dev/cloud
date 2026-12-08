import { createSignal } from "solid-js";
import { Bar, Inline, Nav, navRail, Pane, Tabs, Text, Workspace } from "../src/v2";

/** `rail`: a sidebar that narrows to its rail, which has no place for a search field. */
export function Demo(props: { rail?: boolean; collapsed?: boolean }) {
  const [query, setQuery] = createSignal("");
  return (
    <Workspace
      detail
      collapsible={props.rail && navRail}
      sidebarCollapsed={props.collapsed}
      sidebar={
        <Nav
          title="Anfragen"
          icon="inbox"
          search={props.rail ? undefined : { label: "In Anfragen suchen", value: query(), onInput: setQuery }}
          groups={[
            {
              items: [
                { label: "Posteingang", icon: "inbox", href: "#inbox", current: true },
                { label: "Archiv", icon: "archive", href: "#archive" },
              ],
            },
          ]}
        />
      }
      head={
        <Bar
          start={
            <Inline>
              <Text weight="strong">Anfragen</Text>
              <Tabs
                label="Ansichten"
                items={[
                  { label: "Offen", href: "#open", current: true },
                  { label: "Erledigt", href: "#done" },
                ]}
              />
            </Inline>
          }
        />
      }
    >
      <Pane label="Anfragen" width={{ min: 400, default: 500 }}>
        <Text>Zwölf offene Anfragen.</Text>
      </Pane>
    </Workspace>
  );
}
