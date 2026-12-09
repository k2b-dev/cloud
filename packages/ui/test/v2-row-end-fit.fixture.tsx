import { Button, Chip, List, Menu, Pane, Row, Workspace } from "../src/v2";

export type RowEndFitProps = {
  /** The width of the column the list stands in, in px; without it the pane's whole width. */
  column?: number;
};

const dots = () => <Menu label="Mehr" icon="dots" items={[{ label: "Löschen", icon: "trash", onClick: () => {} }]} />;

// Rows of a list with ends of every kind (src/v2/row-end-fit.browser.test.ts): two deeds with their words and a "…" (a
// stack of the photo hall, the case of the gap), a lone "…", a chip with a "…" and an amount. An end stands beside the
// words where it leaves them room and under them where it does not. Drawn in the browser, or on the server and hydrated.
export const RowEndFitFixture = (props: RowEndFitProps) => (
  <Workspace>
    <Pane label="Stapel">
      <div id="column" style={props.column === undefined ? undefined : { width: `${props.column}px` }}>
        <List label="Stapel">
          <Row
            lines={["Stapel 1", "3 Listen offen · G41a, G41b, G41c"]}
            meta={<a href="#studio">Fotohalle › Studio 3</a>}
            mark={{ icon: "stack-2" }}
            end={
              <>
                <Button variant="ghost">Keine weitere Liste</Button>
                <Button variant="ghost">Laufzettel</Button>
                {dots()}
              </>
            }
          />
          <Row lines={["Stapel 2", "1 Liste offen · G42a"]} mark={{ icon: "stack-2" }} end={dots()} />
          <Row
            lines={["Schlüssel für die Buchhaltung", "Zuletzt benutzt vor 3 Tagen"]}
            end={
              <>
                <Chip>Aktiv</Chip>
                {dots()}
              </>
            }
          />
          <Row lines={["Versand an Lindqvist"]} end={<span>12,40 €</span>} />
        </List>
      </div>
    </Pane>
  </Workspace>
);
