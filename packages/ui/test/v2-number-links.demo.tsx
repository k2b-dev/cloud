import { StatusRow } from "../src/v2/components";
import { Figures } from "../src/v2/figures";
import { Pane, Tiles, Workspace } from "../src/v2/layout";

export const Demo = () => (
  <Workspace>
    <Pane label="Overview">
      <Figures
        label="Accounts"
        value="128"
        href="#accounts"
        figures={[
          { label: "Documents", value: 42, href: "#documents", link: { label: "Open documents", href: "#documents" } },
          { label: "Waiting", value: "3 waiting", status: "warn", href: "#waiting" },
        ]}
      />
      <StatusRow
        lead="7 unread"
        href="#unread"
        facts={[
          { before: "Today", value: 12, after: "processed", href: "#today" },
          { before: "A deliberately long secondary figure", value: 200, after: "archived documents", href: "#archive" },
        ]}
      />
      <StatusRow lead="3 delayed" status="warn" href="#delayed" />
      <Tiles
        variant="card"
        items={[
          {
            title: "Inventory",
            icon: "table",
            stats: [
              { label: "6 tables", href: "#tables" },
              { label: "8 low", status: "warn", href: "#low" },
            ],
          },
          { title: "Projects", icon: "folder", href: "#projects", stats: [{ label: "4 active", href: "#active" }] },
        ]}
      />
    </Pane>
  </Workspace>
);
