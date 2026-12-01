import { render } from "solid-js/web";
import { Bar, Button, Menu, Pane, pageAccent, Tabs, Text, Workspace } from "../src/v2";

// A pane's head with tabs and a filled end, as the group record of Accounts had it: four tabs with a symbol and a
// count, the open one first or third, and at the end the result of a search with a menu, or (`?relations`) a search, a quiet
// word and a menu with long words (`window.__k2Relations`). On a phone their room is short: no tab may be cut, and the open one stays.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Relations?: boolean;
    __k2TabsAccent?: string;
    __k2TabsPlace?: "page" | "pane";
    __k2TabsFolded?: boolean;
  }
}

const relations = window.__k2Relations === true;
const tabs = [
  { label: "Members", count: 16, icon: "users" },
  { label: "Managers", count: 4, icon: "user-cog" },
  { label: "Relations", icon: "sitemap" },
  { label: "Details", icon: "info-circle" },
];
const current = relations ? "Relations" : "Members";
const show = [{ label: "Show agents", onClick: () => {} }];

const views = () => (
  <Tabs
    label="Sections of the group"
    items={tabs.map((tab) => ({
      ...tab,
      label: window.__k2TabsFolded && tab.label === current ? "Relations and permissions of this group" : tab.label,
      href: `#${tab.label.toLowerCase()}`,
      current: tab.label === current,
    }))}
  />
);

const head = () => (
  <Bar
    start={views()}
    end={
      relations ? (
        <>
          <Button variant="ghost" icon="search" label="Search" />
          <Text type="meta">Table</Text>
          <Menu variant="text" items={show}>
            Graph · Depth 2
          </Menu>
        </>
      ) : (
        <>
          <Text type="meta">0 matching members</Text>
          <Menu variant="ghost" icon="adjustments-horizontal" items={show}>
            Show
          </Menu>
        </>
      )
    }
  />
);

const root = document.getElementById("root");
if (!root) throw new Error("tabs-room: #root is missing");
render(
  () => (
    <Workspace accent={pageAccent(window.__k2TabsAccent)} head={window.__k2TabsPlace === "page" ? head() : undefined}>
      <Pane label="Engineering" head={window.__k2TabsPlace === "page" ? undefined : window.__k2TabsPlace === "pane" ? views() : head()}>
        <Text>Engineering</Text>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
