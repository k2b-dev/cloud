import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Dot, Menu, Pane, RecordHead, Text, Workspace } from "../src/v2";

// A chat's head in a side panel (approved mockup cloud-dev/chat-panel-v2 v5): the chat's mark, its name in a row's
// size (`RecordHead compact`), the thread shown, chosen beside the name (`RecordHead switcher`) with a dot for news in
// another thread, and the head's "…". `window.__k2Name` gives another name; `window.__k2Chosen` lists the choices.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Name?: string;
    __k2Chosen?: string[];
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("record compact: #root is missing");
const threads = ["Alle Threads", "Allgemein", "Rückfragen"];
render(() => {
  const [thread, setThread] = createSignal(threads[0]!);
  const chosen: string[] = [];
  window.__k2Chosen = chosen;
  return (
    <Workspace
      head={
        <Bar
          start={
            <RecordHead
              compact
              mark={{ icon: "layout-kanban", color: "#0f766e" }}
              name={window.__k2Name ?? "Lieferung KW 49"}
              switcher={
                <Menu
                  variant="text"
                  items={[
                    {
                      title: "Thread",
                      choice: thread(),
                      onChoose: (value) => {
                        chosen.push(value);
                        setThread(value);
                      },
                      items: threads.map((label) => ({ label, value: label })),
                    },
                  ]}
                >
                  {thread()}
                  <Dot status="app" label="Neues in einem anderen Thread" />
                </Menu>
              }
            />
          }
          end={<Menu items={[{ label: "Info", icon: "info-circle" }]} />}
        />
      }
    >
      <Pane label="Verlauf">
        <Text>Der Verlauf des Chats.</Text>
      </Pane>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
