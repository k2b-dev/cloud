import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import { List, Menu, Nav, navDrop, Pane, Row, Workspace } from "../src/v2";

// Rows that can be chosen outside a selection (Row select), as Mail's list starts one: each row shows its box under the
// pointer and with the keyboard's focus, over its symbol, person or dot. The app keeps what is chosen and chooses a
// range from the last row chosen without Shift.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** The keys chosen now, in the list's order. */
    __k2Picked?: () => string[];
    /** Every change the rows reported, with its range flag. */
    __k2Changes?: { key: string; selected: boolean; range: boolean }[];
    /** Every row dropped onto a folder: the folder and the row's data. */
    __k2Dropped?: { folder: string; data: unknown }[];
    /** Gives the rows their `drag`, or takes it away. */
    __k2Drag?: (on: boolean) => void;
  }
}

const mails = [
  { key: "brandt", lines: ["Holzwerk Brandt", "Angebot Eichenplatten"] as const, icon: "building" },
  { key: "hartwig", lines: ["Jonas Hartwig", "Frage zur Rechnung"] as const, unread: true },
  { key: "amsel", lines: ["Jule Amsel", "Aufmaß Treppe"] as const, avatar: { name: "Jule Amsel", color: "#7c3aed" } },
  { key: "stadtwerke", lines: ["Stadtwerke Auental", "Zählerwechsel am 02.12."] as const, icon: "bolt" },
  { key: "kaya", lines: ["Deniz Kaya", "Termin Montage"] as const, unread: true },
];

// rows can be dragged once this is on: they start without `drag` (`__k2Drag(true)` gives it, `__k2Drag(false)` takes it away)
const [dragOn, setDragOn] = createSignal(false);
window.__k2Drag = setDragOn;
const [chosen, setChosen] = createSignal<readonly string[]>([]);
let anchor: string | undefined;
window.__k2Changes = [];
window.__k2Picked = () => mails.map((mail) => mail.key).filter((key) => chosen().includes(key));
const change = (key: string, selected: boolean, range: boolean) => {
  window.__k2Changes?.push({ key, selected, range });
  if (range && anchor !== undefined) {
    const keys = mails.map((mail) => mail.key);
    const [from, to] = [keys.indexOf(anchor), keys.indexOf(key)].sort((a, b) => a - b);
    const span = keys.slice(from, (to ?? 0) + 1);
    // every row from the anchor up to this one takes the state this one asks for
    setChosen((now) => (selected ? [...new Set([...now, ...span])] : now.filter((each) => !span.includes(each))));
    return;
  }
  anchor = key;
  setChosen((now) => (selected ? [...now, key] : now.filter((each) => each !== key)));
};

window.__k2Dropped = [];
const dropped = (folder: string, data: unknown) => window.__k2Dropped?.push({ folder, data });

const root = document.getElementById("root");
if (!root) throw new Error("row choose: #root is missing");
render(
  () => (
    <Workspace
      sidebar={
        <Nav
          title="Mail"
          icon="mail"
          groups={[
            {
              label: "Ordner",
              items: [
                { label: "Posteingang", icon: "inbox", href: "#inbox", current: true },
                // takes every mail
                { label: "Archiv", icon: "archive", href: "#archiv", drop: navDrop({ onDrop: (data) => dropped("Archiv", data) }) },
                // takes only the mail of Holzwerk Brandt
                {
                  label: "Lieferanten",
                  icon: "truck",
                  href: "#lieferanten",
                  drop: navDrop({ accepts: (data) => data === "brandt", onDrop: (data) => dropped("Lieferanten", data) }),
                },
              ],
            },
          ]}
        />
      }
    >
      <Pane label="Posteingang">
        <List label="Nachrichten">
          <For each={mails}>
            {(mail) => (
              <Row
                lines={mail.lines}
                icon={mail.icon}
                avatar={mail.avatar}
                unread={mail.unread}
                time="09:42"
                href={`#${mail.key}`}
                drag={dragOn() ? { data: mail.key, label: mail.lines[0] } : undefined}
                end={
                  mail.key === "stadtwerke" ? (
                    <Menu label="Aktionen für Stadtwerke Auental" items={[{ label: "Verschieben", onClick: () => undefined }]} />
                  ) : undefined
                }
                select={{
                  selected: chosen().includes(mail.key),
                  onChange: (selected, how) => change(mail.key, selected, how.range),
                  active: chosen().length > 0,
                }}
              />
            )}
          </For>
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
