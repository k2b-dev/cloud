import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Board, type BoardSize, type BoardTile, Button, Facts, Inline, List, Loading, Pane, Row, Text, Workspace } from "../src/v2";

// A start page: the widgets of the person's apps on one board (w8-rest). The test reads the grid at 1440 and 390, the
// arranged board (grip, sizes, ← → ×), the order after a drag and after the keyboard, a removed tile, a long press,
// and the empty board.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Start with the board arranged. */
    __k2Arrange?: boolean;
    /** Start without tiles. */
    __k2Empty?: boolean;
    /** What the board reported, newest last. */
    __k2Said?: string[];
    /** The order of the tiles now. */
    __k2Order?: string[];
  }
}

type Tile = BoardTile & { body: "today" | "shifts" | "weather" | "health" | "recent" | "requests" };

const start: Tile[] = [
  { id: "today", title: "Heute", source: "Spaces", icon: "calendar", color: "#2563eb", size: "large", href: "/spaces", body: "today" },
  { id: "shifts", title: "Schichten heute", source: "Venue", icon: "users", color: "#b45309", size: "medium", body: "shifts" },
  {
    id: "weather",
    title: "Wetter",
    source: "Weather",
    icon: "cloud",
    color: "#0369a1",
    size: "small",
    href: "/weather",
    body: "weather",
    onSettings: () => window.__k2Said?.push("settings weather"),
  },
  {
    id: "health",
    title: "Plattform-Zustand",
    source: "Gateway",
    icon: "heart-rate-monitor",
    color: "#15803d",
    size: "small",
    body: "health",
  },
  {
    id: "recent",
    title: "Zuletzt bearbeitet",
    source: "Notebooks",
    icon: "notebook",
    color: "#7c3aed",
    size: "medium",
    sizes: ["medium", "large"],
    body: "recent",
  },
  { id: "requests", title: "Anfragen", source: "Konten", icon: "user-check", color: "#4f46e5", size: "medium", body: "requests" },
];

const Body = (props: { tile: Tile }) => {
  switch (props.tile.body) {
    case "today":
      return (
        <List>
          <Row lines={["Teamrunde Werkstatt", "08:30 · Besprechungsraum 2"]} />
          <Row lines={["Kundentermin Bäckerei Roth", "10:00 · läuft bis 11:30"]} current />
          <Row lines={["Lieferung Ersatzteile", "14:00 · Lager"]} />
          <Row lines={["Rückblick Q4", "16:30 · Video"]} />
        </List>
      );
    case "shifts":
      return (
        <List>
          <Row lines={["Frühdienst"]} meta="07–15 · 4/4" />
          <Row lines={["Spätdienst"]} meta="15–23 · 3/4" />
        </List>
      );
    case "weather":
      return <Text type="lead">8,4° bewölkt</Text>;
    case "health":
      return <Facts items={[{ label: "Dienste", value: "14 antworten" }]} />;
    case "recent":
      return <Loading rows={2} />;
    case "requests":
      return (
        <List>
          <Row
            lines={["Lena Brandt"]}
            meta="möchte ein Konto"
            avatar={{ name: "Lena Brandt" }}
            action={{ label: "Prüfen", href: "#lena" }}
          />
          <Row
            lines={["Paul Ostermann"]}
            meta="möchte ein Konto"
            avatar={{ name: "Paul Ostermann" }}
            action={{ label: "Prüfen", href: "#paul" }}
          />
          <Row lines={["Werkstatt"]} meta="Gruppe wartet" mark={{ icon: "users" }} action={{ label: "Prüfen", href: "#werkstatt" }} />
        </List>
      );
  }
};

const root = document.getElementById("root");
if (!root) throw new Error("board: #root is missing");
window.__k2Said = [];
const [tiles, setTiles] = createSignal<Tile[]>(window.__k2Empty ? [] : start);
const [arranged, setArranged] = createSignal(window.__k2Arrange === true);
const order = () => (window.__k2Order = tiles().map((tile) => tile.id));
order();

render(
  () => (
    <Workspace
      head={
        <Bar
          start={<Text type="lead">Guten Morgen, Ada</Text>}
          end={
            <Button variant={arranged() ? "primary" : "secondary"} onClick={() => setArranged(!arranged())}>
              {arranged() ? "Fertig" : "Anpassen"}
            </Button>
          }
        />
      }
    >
      <Pane label="Start">
        <Board
          label="Widgets"
          tiles={tiles()}
          onArrange={() => {
            window.__k2Said?.push("arrange");
            setArranged(true);
          }}
          arrange={
            arranged()
              ? {
                  onOrder: (ids) => {
                    window.__k2Said?.push(`order ${ids.join(" ")}`);
                    setTiles(ids.map((id) => tiles().find((tile) => tile.id === id)!));
                    order();
                  },
                  onSize: (id: string, size: BoardSize) => {
                    window.__k2Said?.push(`size ${id} ${size}`);
                    setTiles(tiles().map((tile) => (tile.id === id ? { ...tile, size } : tile)));
                  },
                  onRemove: (id) => {
                    window.__k2Said?.push(`remove ${id}`);
                    setTiles(tiles().filter((tile) => tile.id !== id));
                    order();
                  },
                }
              : undefined
          }
          empty={{
            icon: "layout-dashboard",
            title: "Dein Start ist noch leer",
            text: "Leg dir Widgets aus deinen Apps hierher: deine Termine, deine Schichten, das Wetter.",
            action: { label: "Widget hinzufügen", icon: "plus", onClick: () => window.__k2Said?.push("add") },
          }}
          foot={
            <Inline>
              <a href="/legal/imprint">Impressum</a>
              <span aria-hidden="true">·</span>
              <a href="/legal/privacy">Datenschutz</a>
              <span aria-hidden="true">·</span>
              <a href="/legal/terms">Nutzungsbedingungen</a>
              <span aria-hidden="true">·</span>
              <Button variant="text" onClick={() => window.__k2Said?.push("foot")}>
                Dashboard anpassen
              </Button>
            </Inline>
          }
        >
          {(tile) => <Body tile={tile} />}
        </Board>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
