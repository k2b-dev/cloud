import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, List, Pane, Row, Tabs, Workspace } from "../src/v2";
import { Case } from "./v2-space-head.fixture";

/**
 * A page of the probe: `space` is the Space head beside its item (test/v2-space-head.fixture.tsx), whose tabs fold into
 * "Mehr"; `views` is a head of six views and the views' own menu tab "Weitere +8", whose count grows by the tabs that
 * hide, and buttons in the end without a menu, which fold into the bar's own "…". One box of `width` px each.
 */
export type Scene = { scene: "space" | "views"; widths: readonly number[] };

const views = ["Übersicht", "Liste", "Tafel", "Kalender", "Zeitachse", "Galerie"];

const ViewsHead = () => (
  <Workspace>
    <Pane
      label="Aufgaben"
      head={
        <Bar
          start={
            <Tabs
              label="Ansichten"
              items={[
                ...views.map((label, index) => ({ label, href: `#view-${index}`, current: index === 0 })),
                { label: "Weitere", count: "+8", menu: [{ label: "Archiv", href: "#archive" }] },
              ]}
            />
          }
          end={
            <>
              <Button variant="ghost" icon="share" label="Teilen" />
              <Button variant="ghost" icon="download" label="Exportieren" />
              <Button variant="primary" icon="plus">
                Neue Aufgabe
              </Button>
            </>
          }
        />
      }
    >
      <List label="Aufgaben">
        <Row icon="circle" lines={["Hof fegen", "Fällig Montag"]} href="#a" />
      </List>
    </Pane>
  </Workspace>
);

export function Fixture(props: Scene) {
  return (
    <LocaleProvider locale="de">
      {props.widths.map((width) => (
        <div class="case" data-case={String(width)} style={{ width: `${width}px` }}>
          {props.scene === "space" ? <Case item open="Tabelle" /> : <ViewsHead />}
        </div>
      ))}
    </LocaleProvider>
  );
}
