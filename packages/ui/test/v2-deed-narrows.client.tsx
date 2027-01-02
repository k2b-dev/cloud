import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import {
  Button,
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
     * `split`: a record beside its list, with deeds for a wide screen only; `controlled`: a panel whose caller keeps its
     * open state; `article`: a record whose content is a split with a picture, its button and free content.
     */
    __narrowScene?: "split" | "controlled" | "article";
    /** `controlled`: opens or closes the panel from outside, as its caller does from its own "…". */
    __openPanel?: (open: boolean) => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("deed-narrows: #root is missing");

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

if (window.__narrowScene === "article") {
  const [picked, setPicked] = createSignal(false);
  render(
    () => (
      <Workspace>
        <Pane
          label="Artikel"
          head={
            <RecordHead
              // leaves the facts no room beside it at any width, so the record scrolls in one piece with its white row
              name={"Tisch ".repeat(60)}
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
} else if (window.__narrowScene === "controlled") {
  render(() => <Controlled />, root);
} else {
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
}
window.__k2Live = true;
