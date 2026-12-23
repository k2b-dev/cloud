import { Board, type BoardTile, Button, Facts, List, Loading, Row, Text } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const widgets: BoardTile[] = [
  { id: "today", title: "Today", source: "Calendar", icon: "calendar", color: "#2563eb", size: "medium", href: "#calendar" },
  { id: "storage", title: "Storage", source: "Files", icon: "database", color: "#c2410c", size: "small", href: "#files" },
  { id: "invoices", title: "Invoices", icon: "receipt", color: "#7c3aed", size: "small", href: "#invoices" },
  { id: "mail", title: "Unread", source: "Mail", icon: "mail", color: "#be185d", size: "medium", href: "#mail" },
  { id: "tasks", title: "My tasks", source: "Projects", icon: "checkbox", color: "#15803d", size: "medium", href: "#tasks" },
];

const content = (id: string) => {
  switch (id) {
    case "today":
      return (
        <List label="Today">
          <Row lines={["Weekly planning"]} time="09:30" />
          <Row lines={["Call with Galerie Spree"]} time="11:00" />
          <Row lines={["Site visit, Haus am Park"]} time="14:15" />
        </List>
      );
    case "storage":
      return <Text>38 of 100 GB used</Text>;
    case "invoices":
      return (
        <Facts
          items={[
            { label: "Open", value: "5" },
            { label: "Overdue", value: "1" },
          ]}
        />
      );
    case "mail":
      return (
        <List label="Unread mail">
          <Row lines={["Lena Weber: Dates for January"]} time="10:12" />
          <Row lines={["Henrik Vogel: Quote accepted"]} time="08:47" />
        </List>
      );
    default:
      return (
        <List label="My tasks">
          <Row icon="circle" lines={["Send the offer to Falk & Sons"]} time="today" />
          <Row icon="circle" lines={["Book the train to Leipzig"]} time="Fri" />
        </List>
      );
  }
};

export default showcase(Board<BoardTile>, {
  lead: "An overview made of tiles that people arrange to their liking.",
  start: { tiles: "all", arrange: false, loading: false, foot: true },
  options: [
    { name: "tiles", values: { all: "Five tiles", none: "Empty" } },
    { name: "arrange", label: "Being arranged" },
    { name: "loading", label: "Tiles load" },
    { name: "foot", label: "Button below" },
  ],
  variants: {
    Overview: {},
    Arranging: { arrange: true },
    Loading: { loading: true },
    Empty: { tiles: "none", foot: false },
  },
  place: "pane",
  height: 480,
  example: (p) => {
    const [tiles, setTiles] = createSignal<BoardTile[]>(p.tiles === "all" ? widgets : []);
    const [arranging, setArranging] = createSignal(p.arrange);
    return (
      <Board
        label="Overview"
        tiles={tiles()}
        onArrange={() => setArranging(true)}
        arrange={
          arranging()
            ? {
                onOrder: (order) => setTiles(order.flatMap((id) => tiles().filter((tile) => tile.id === id))),
                onSize: (id, size) => setTiles(tiles().map((tile) => (tile.id === id ? { ...tile, size } : tile))),
                onRemove: (id) => setTiles(tiles().filter((tile) => tile.id !== id)),
              }
            : undefined
        }
        empty={{
          icon: "layout-dashboard",
          title: "Your overview is empty",
          text: "Add what you want to see first in the morning.",
          action: { label: "Add tiles", icon: "plus", onClick: () => setTiles(widgets) },
        }}
        foot={
          p.foot && (
            <Button variant="text" onClick={() => setArranging(!arranging())}>
              {arranging() ? "Done" : "Arrange the overview"}
            </Button>
          )
        }
      >
        {(tile) => (p.loading ? <Loading rows={2} /> : content(tile.id))}
      </Board>
    );
  },
});
