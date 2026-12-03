import { For } from "solid-js";
import { render } from "solid-js/web";
import { List, Pane, Row, VirtualList, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __denseForm: "virtual" | "virtual-marked" | "mixed" | "things";
  }
}

// A list of conversations as Chat draws it: people and places in rows of two lines, with last messages far longer than
// a line (a sentence, and a code without a break), and a list of things alone beside it.
const place = { icon: "map-pin", color: "#0f766e" };
const channel = { icon: "speakerphone", color: "#0f766e" };
const long = "Nora: Die Lieferung ist da, zwei Kisten sind beschädigt, und die Rechnung listet zwölf Stühle statt zehn.";
// longer than a desktop line too (about 1300 px of quiet 12 px figures)
const code = `Rechnung RE-2026-${"0".repeat(240)}123456789`;
const chats = [
  { id: "c1", title: "Nora Weber", line: long, avatar: { name: "Nora Weber" } },
  { id: "c2", title: "Frühlingsausstellung", line: code, mark: place },
  { id: "c3", title: "Ankündigungen", line: "Neues für das ganze Team · 24 Abos", mark: channel, pinned: true },
  { id: "c4", title: "Mira Solberg", line: "Danke!", avatar: { name: "Mira Solberg" } },
  { id: "c5", title: "Lager Nord", line: long, mark: place },
  { id: "c6", title: "Felix Thal", line: code, avatar: { name: "Felix Thal" } },
];
type Chat = (typeof chats)[number];
const row = (chat: Chat) => (
  <Row
    lines={[chat.title, chat.line]}
    avatar={chat.avatar}
    mark={chat.mark}
    badge={chat.pinned ? { icon: "pin", label: "Angeheftet" } : undefined}
    time="11:57"
    href={`#${chat.id}`}
  />
);

const root = document.getElementById("root");
if (!root) throw new Error("dense-row-media: #root is missing");
const form = window.__denseForm;
render(
  () => (
    <Workspace>
      <Pane label="Chats">
        {form === "virtual" || form === "virtual-marked" ? (
          // `marked` reserves a mark's place, as a list whose line count changes keeps it: its faces are those of two lines
          <VirtualList
            label="Chats"
            items={chats}
            rowKey={(chat) => chat.id}
            restoreKey="dense-row-media"
            lines={2}
            marked={form === "virtual-marked"}
          >
            {(chat) => row(chat)}
          </VirtualList>
        ) : form === "mixed" ? (
          <List label="Suchergebnisse">
            <For each={chats}>{(chat) => row(chat)}</For>
          </List>
        ) : (
          <List label="Orte">
            <Row mark={place} lines={["Lager Nord", "Bestand, Einlieferungen, Inventur"]} />
            <Row mark={channel} lines={["Ankündigungen", "Neues für das ganze Team"]} />
          </List>
        )}
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
