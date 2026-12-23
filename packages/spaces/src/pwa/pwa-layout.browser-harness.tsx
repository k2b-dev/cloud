import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import type { OverviewView, OverviewWork } from "../overview-contracts";
import { listOf } from "./paths";
import { stageTemplate, summerFair } from "./pwa-layout.browser-fixture";
import SpacesPwa from "./SpacesPwa.island";

/** Spaces in the Cloud app for a browser test, as the page renders it for the address; invented data. */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const me = { id: "0b8f2d4e-1c3a-4f5b-9d6e-7a8b9c0d1e2f", kind: "user" as const, displayName: "Mia Muster", avatarHash: null };
const work: OverviewWork = {
  view: "mine",
  counts: { mine: 2, today: 0, upcoming: 0 },
  items: [
    ["Item01", "Order the tents"],
    ["Item02", "Write the flyer"],
  ].map(([shortId, title]) => ({
    shortId: shortId!,
    spaceShortId: "Space1",
    spaceName: "Summer fair",
    spaceColor: "#16a34a",
    title: title!,
    priority: null,
    startsAt: null,
    endsAt: null,
    deadline: "2026-10-15",
    deadlineAllDay: true,
    canWrite: true,
  })),
  nextOffset: null,
};
const viewOf = (value: string | null): OverviewView => (value === "today" || value === "upcoming" ? value : "mine");
const list = listOf(new URL(window.location.href), viewOf);
// `data-state="template"` gives the Space a task template
const space = { ...summerFair(), templates: document.documentElement.dataset.state === "template" ? [stageTemplate()] : [] };
render(
  () => (
    <LocaleProvider locale="en">
      <SpacesPwa
        userId={me.id}
        initialList={list}
        // the page brings the Space its address names, as the server reads it
        initialSpace={list.kind === "space" ? space : undefined}
        me={me}
        initialWork={work}
        spaces={{
          entries: [
            { shortId: "Space1", name: "Summer fair", color: "#16a34a", openCount: 33, canWrite: true, pinned: false },
            { shortId: "Space2", name: "Warehouse", color: "#0e7490", openCount: 4, canWrite: true, pinned: false },
          ],
          more: 0,
          writable: [
            { shortId: "Space1", name: "Summer fair", color: "#16a34a" },
            { shortId: "Space2", name: "Warehouse", color: "#0e7490" },
          ],
          moreWritable: 0,
        }}
        dateConfig={{ locale: "en", timeZone: "Europe/Berlin" }}
      />
    </LocaleProvider>
  ),
  host,
);
document.body.dataset.ready = "true";
