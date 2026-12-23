import { createSignal } from "solid-js";
import { hydrate, render } from "solid-js/web";
import DeliveryRecord from "../skills/k2b-ui/recipes/record-scroll";
import {
  attachWorkspaces,
  Button,
  Dialog,
  FactGrid,
  ImageButton,
  Inline,
  List,
  MediaSplit,
  Menu,
  Pane,
  Popover,
  Preview,
  Prose,
  RecordHead,
  Row,
  SectionBody,
  Text,
  Workspace,
} from "../src/v2";

declare global {
  interface Window {
    __k2Live?: boolean;
    /**
     * `render`: an island that Solid makes in the browser; `attach`: a server page that only attaches its workspace;
     * `sheet`: a phone's sheet that asks for a head that scrolls away, which it does not take; `dialog`: a record whose
     * deed opens a dialog; `split`: a record beside its list, with its way back, as a list and its detail stand;
     * `hydrate`: the server's page hydrated; `room` and `crowded`: a long way back with two deeds with words and "…",
     * or one more than its room.
     */
    __headLive: "render" | "attach" | "sheet" | "dialog" | "split" | "hydrate" | "room" | "crowded" | "article" | "controlled";
    /** `controlled`: opens or closes the panel from outside, as its caller does from its own "…". */
    __openPanel?: (open: boolean) => void;
  }
}

// The recipe of src/v2/head-scrolls.browser.test.ts made live: made anew by Solid in the browser, or the server's page attached.
const root = document.getElementById("root");
if (!root) throw new Error("head-scrolls: #root is missing");
/** A record with a long way back and deeds with words: two and "…", or `crowded` one more. */
const Crowded = (props: { crowded: boolean }) => (
  <Workspace>
    <Pane
      detail
      headScrolls
      label="Einlieferung EL-2611-00038"
      back={{ label: "Einlieferungen der Kundin Erika Brandl aus dem Lager Nord", href: "#einlieferungen" }}
      head={
        <RecordHead
          name="Einlieferung EL-2611-00038"
          facts={[{ label: "Stand", value: "Teilweise im Verkauf" }]}
          actions={
            <>
              <Button icon="printer">Laufzettel</Button>
              <Button icon="tag">Etiketten</Button>
              {props.crowded && <Button icon="mail">Kundin schreiben</Button>}
              <Menu label="Weitere Aktionen" items={[{ label: "Stornieren", icon: "x" }]} />
            </>
          }
        />
      }
    >
      <List label="Listen">
        {Array.from({ length: 30 }, (_, index) => (
          <Row lines={[`BR4${index}`, "Fertig"]} />
        ))}
      </List>
    </Pane>
  </Workspace>
);

/** A panel that drops away on the phone, whose caller keeps its open state. */
const Controlled = () => {
  const [open, setOpen] = createSignal(false);
  window.__openPanel = setOpen;
  return (
    <Workspace>
      <Pane label="Einlieferung">
        <Popover
          icon="info-circle"
          label="Hinweis"
          title="Hinweis"
          wideOnly
          open={open()}
          onOpenChange={setOpen}
          content={<Text>Abholung bis Freitag</Text>}
        />
      </Pane>
    </Workspace>
  );
};

if (window.__headLive === "hydrate") hydrate(() => <DeliveryRecord />, root);
else if (window.__headLive === "article") {
  root.replaceChildren();
  const [picked, setPicked] = createSignal(false);
  render(
    () => (
      <Workspace>
        <Pane
          label="Artikel"
          headScrolls
          head={
            <RecordHead
              name={"Tisch ".repeat(20)}
              facts={[
                { label: "Beobachter", value: 23 },
                { label: "Preis", value: "120 €", lead: true },
              ]}
            />
          }
        >
          <Pane.Split>
            <Pane label="Merkmale">
              <FactGrid
                groups={[
                  {
                    title: "Zustand",
                    items: [
                      { label: "Farbe", value: "Blau" },
                      { label: "Material", required: "Pflicht", value: "Fehlt", missing: true },
                    ],
                  },
                ]}
              />
              <MediaSplit media={<Preview label="Stück" icon="camera" emptyText="Ohne Bild" />}>
                <Prose>Beschreibung</Prose>
              </MediaSplit>
              <SectionBody separate>
                <Inline flow="between">
                  <Text>Gebote</Text>
                  <Text>Verlauf</Text>
                </Inline>
                <Inline flow="facts">
                  <Text>Preis</Text>
                  <Text>120 €</Text>
                </Inline>
              </SectionBody>
              <div style={{ width: "120px" }}>
                <Preview label="Fotos" icon="camera" emptyText="Noch keine Fotos" />
                <ImageButton
                  src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8'/%3E"
                  label="Foto wählen"
                  ratio="4/3"
                  fit="contain"
                  remaining={3}
                  pressed={picked()}
                  onClick={() => setPicked(!picked())}
                />
              </div>
            </Pane>
            <Pane label="Verlauf">
              <div style={{ height: "1600px" }} />
            </Pane>
          </Pane.Split>
        </Pane>
      </Workspace>
    ),
    root,
  );
} else if (window.__headLive === "controlled") {
  root.replaceChildren();
  render(() => <Controlled />, root);
} else if (window.__headLive === "room" || window.__headLive === "crowded") {
  root.replaceChildren();
  render(() => <Crowded crowded={window.__headLive === "crowded"} />, root);
} else if (window.__headLive === "render") {
  root.replaceChildren();
  render(() => <DeliveryRecord />, root);
} else if (window.__headLive === "dialog") {
  root.replaceChildren();
  render(
    () => (
      <Workspace>
        <Pane
          headScrolls
          label="Einlieferung EL-2611-00038"
          head={
            <RecordHead
              name="Einlieferung EL-2611-00038"
              facts={[
                { label: "Stand", value: "Teilweise im Verkauf" },
                { label: "Listen", value: "2 von 3 fertig" },
              ]}
              actions={
                <Button onClick={() => void Dialog.confirm({ title: "Einlieferung stornieren?", confirm: "Stornieren" })}>
                  Stornieren
                </Button>
              }
            />
          }
        >
          <List label="Listen">
            {Array.from({ length: 30 }, (_, index) => (
              <Row lines={[`BR4${index}`, "Fertig"]} />
            ))}
          </List>
        </Pane>
      </Workspace>
    ),
    root,
  );
} else if (window.__headLive === "split") {
  root.replaceChildren();
  render(
    () => (
      <Workspace>
        <Pane.Split>
          <Pane label="Einlieferungen">
            <List label="Einlieferungen">
              <Row lines={["EL-2611-00038", "Teilweise im Verkauf"]} />
            </List>
          </Pane>
          <Pane
            detail
            headScrolls
            label="Einlieferung EL-2611-00038"
            back={{ label: "Einlieferungen", href: "#einlieferungen" }}
            head={
              <RecordHead
                name="Einlieferung EL-2611-00038"
                facts={[{ label: "Stand", value: "Teilweise im Verkauf" }]}
                actions={
                  <>
                    <Button icon="archive" wideOnly>
                      Archivieren
                    </Button>
                    <Menu icon="clock" label="Später" wideOnly items={[{ label: "Morgen", icon: "sun" }]} />
                    <Menu icon="flag" label="Markieren" wideOnly keepFocus items={[{ label: "Wichtig", icon: "star" }]} />
                    <Popover icon="info-circle" label="Hinweis" title="Hinweis" wideOnly content={<Text>Abholung bis Freitag</Text>} />
                    <Button icon="printer">Laufzettel</Button>
                    <Menu label="Weitere Aktionen" items={[{ label: "Stornieren", icon: "x" }]} />
                  </>
                }
              />
            }
          >
            <List label="Listen">
              {Array.from({ length: 40 }, (_, index) => (
                <Row lines={[`BR4${index}`, "Fertig"]} />
              ))}
            </List>
          </Pane>
        </Pane.Split>
      </Workspace>
    ),
    root,
  );
} else if (window.__headLive === "sheet") {
  root.replaceChildren();
  render(
    () => (
      <Workspace>
        <Pane
          detail
          phone="sheet"
          headScrolls
          label="Einlieferung EL-2611-00038"
          back={{ label: "Einlieferungen", href: "#einlieferungen" }}
          head={<RecordHead name="Einlieferung EL-2611-00038" facts={[{ label: "Stand", value: "Teilweise im Verkauf" }]} />}
        >
          <List label="Listen">
            {Array.from({ length: 30 }, (_, index) => (
              <Row lines={[`BR4${index}`, "Fertig"]} />
            ))}
          </List>
        </Pane>
      </Workspace>
    ),
    root,
  );
} else attachWorkspaces();
window.__k2Live = true;
