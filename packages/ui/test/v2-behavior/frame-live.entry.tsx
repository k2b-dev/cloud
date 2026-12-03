import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { Nav, navRail, Pane, Text, Workspace } from "../../src/v2";
import type {} from "./mount";

declare global {
  interface Window {
    /** Shows or hides the second Nav inside the sidebar (`Show`), while the sidebar stays. */
    __more: (visible: boolean) => void;
    /** Shows or hides the first Nav inside the sidebar, while the second stays. */
    __first: (visible: boolean) => void;
    /** Names the entries of the first Nav. */
    __entries: (names: string[]) => void;
    /** Shows or hides the whole sidebar: its column and its drawer's button come and go. */
    __sidebar: (visible: boolean) => void;
    /** Makes the sidebar collapsible, or not: its seam then shuts it, or only moves its width. */
    __collapsible: (collapsible: boolean) => void;
    /** Attaches the page as its frame entry does, which keeps every collapse in `__pageCollapsed`. */
    __attachPage: () => Promise<void>;
    __pageCollapsed: boolean[];
  }
}

// A Workspace an island renders (here mounted at once): it attaches itself, and its sidebar stays reactive while the
// drawer holds it.
const [more, setMore] = createSignal(true);
const [first, setFirst] = createSignal(true);
const [sidebar, setSidebar] = createSignal(true);
const [collapsible, setCollapsible] = createSignal(false);
window.__collapsible = setCollapsible;
window.__more = setMore;
window.__first = setFirst;
const [entries, setEntries] = createSignal(["Eingang"]);
window.__entries = setEntries;
window.__sidebar = setSidebar;
window.__pageCollapsed = [];
// loaded when called, so the frame's own chunk stays apart (the test that holds it back)
window.__attachPage = async () => {
  const { attachWorkspaces } = await import("../../src/v2/attach");
  attachWorkspaces({ onSidebarCollapsedChange: (collapsed) => window.__pageCollapsed.push(collapsed) });
};
const root = document.getElementById("root");
if (!root) throw new Error("frame-live: #root is missing");
root.textContent = "";
render(
  () => (
    <div class="k2-ui" style={{ position: "fixed", inset: "0", display: "flex" }}>
      <Workspace
        collapsible={collapsible() && navRail}
        sidebar={
          <Show when={sidebar()}>
            <Show when={first()}>
              <Nav
                title="Auftrag"
                icon="briefcase"
                groups={[
                  { items: entries().map((label, index) => ({ label, icon: "inbox", href: `#eingang-${index}`, current: index === 0 })) },
                ]}
              />
            </Show>
            <Show when={more()}>
              <Nav title="Mehr" icon="dots" groups={[{ items: [{ label: "Archiv", icon: "archive", href: "#archiv" }] }]} />
            </Show>
          </Show>
        }
      >
        <Pane.Split>
          <Pane label="Liste" width={{ min: 300, default: 360 }}>
            <Text type="body">Zeilen</Text>
          </Pane>
          <Pane label="Leser">
            <Text type="body">Inhalt</Text>
          </Pane>
        </Pane.Split>
      </Workspace>
    </div>
  ),
  root,
);
window.__mounted = true;
