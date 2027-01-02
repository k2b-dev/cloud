import { installPageSwap } from "@k2b/ssr/nav";
import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import type { SpaceItemTemplate } from "@/contracts";
import type { SpaceSettingsContext } from "@/settings-context";
import SettingsScreen from "./SettingsScreen.island";
import { settingsTabOf } from "./settings-tabs";

/** A Space's settings for a browser test, as the page renders them for the address; invented data, an admin reading. */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
// Cloud's shell answers links, Back and Forward before the islands of the page.
Object.assign(document.body.dataset, { navShell: "spaces", navScope: "/app/spaces", navTransition: "none" });
host.dataset.navRoot = "";
installPageSwap();
const worst = document.documentElement.dataset.state === "worst";
const name = worst ? "Customer service north and the regional partner network" : "Planning";
const meeting: SpaceItemTemplate = {
  id: "Tpl001",
  spaceId: "Space1",
  kind: "event",
  name: "Team meeting",
  icon: null,
  title: "Team meeting",
  description: null,
  priority: null,
  tags: [],
  assignees: [],
  assignCreator: false,
  checklist: [],
  estimatedDurationMinutes: null,
  location: null,
  url: null,
  allDay: false,
  durationMinutes: 60,
  timeOfDay: "09:00",
  dateRule: { type: "offset", days: 3 },
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};
/** `stored`: the entries as the routes behind the page answer them. */
const stored: SpaceSettingsContext["accessEntries"] =
  document.documentElement.dataset.state === "stored" ? await (await fetch("/api/spaces/Space1/access")).json() : [];
const settings: SpaceSettingsContext = {
  space: {
    id: "Space1",
    name,
    description: worst ? "Everything the regional teams plan, track and hand over, including partner escalations." : "Team work",
    color: "#22c55e",
    icalToken: "calendar0token",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    columns: [],
    virtualColumns: [],
    tags: [],
    templates: document.documentElement.dataset.state === "templates" ? [meeting] : [],
  },
  settings: { view: "list", hideSettings: false },
  permission: document.documentElement.dataset.state === "write" ? "write" : "admin",
  accessEntries:
    document.documentElement.dataset.state === "sharing"
      ? [
          {
            id: "10000000-0000-4000-8000-000000000001",
            principal: { type: "user", userId: "20000000-0000-4000-8000-000000000001" },
            displayName: "Miriam Schulte",
            permission: "admin",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          {
            id: "10000000-0000-4000-8000-000000000002",
            principal: { type: "group", groupId: "30000000-0000-4000-8000-000000000002" },
            displayName: "Team Messe",
            permission: "read",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ]
      : stored,
  // a wormhole that stays while no Space is left to lead another one to
  wormholes:
    document.documentElement.dataset.state === "last-wormhole"
      ? [
          {
            id: "Worm01",
            sourceSpaceId: "Space1",
            color: "#22c55e",
            rank: "1024",
            target: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ]
      : [],
  wormholeDestinations:
    document.documentElement.dataset.state === "deferred-destinations"
      ? undefined
      : document.documentElement.dataset.state === "wormholes"
        ? [
            {
              spaceId: "Space2",
              spaceName: "Support",
              spaceColor: "#22c55e",
              columns: [{ id: "Col002", spaceId: "Space2", name: "Open", color: null, rank: "1024", isDone: false }],
            },
          ]
        : [],
  githubTokenConfigured: document.documentElement.dataset.state === "github-token",
  // what deleting takes away: the mockup's Space, and a Space of many years in the worst case
  deletion: worst ? { open: 12480, done: 98120, tags: 30, templates: 40 } : { open: 41, done: 318, tags: 12, templates: 2 },
};
const locale = document.documentElement.lang;
render(
  () => (
    <LocaleProvider locale={locale}>
      <SettingsScreen
        sidebar={{
          spaces: [{ id: "Space1", name, color: "#22c55e", openItemCount: 12 }],
          pinnedSpaceIds: [],
          recentSpaceIds: [],
          unlistedSpaceCount: 0,
          myWorkCount: 3,
        }}
        settings={settings}
        tab={settingsTabOf(new URL(location.href).searchParams.get("tab")) ?? "general"}
        baseUrl="https://cloud.example.test"
        dateConfig={{ locale, timeZone: "Europe/Berlin" }}
      />
    </LocaleProvider>
  ),
  host,
);
document.body.dataset.ready = "true";
