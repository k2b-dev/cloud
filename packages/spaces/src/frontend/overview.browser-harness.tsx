import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import {
  OVERVIEW_DATES,
  OVERVIEW_NOW,
  overviewActivity,
  overviewSpaces,
  overviewWorkFor,
  overviewWorstActivity,
  overviewWorstSpaces,
} from "./overview.fixture";
import { MOCKUP_NOW, mockupActivity, mockupSpaces, mockupWork } from "./overview.mockup-fixture";
import { toWorkPage } from "./overview-rows";
import SpacesOverview from "./SpacesOverview.island";

/**
 * The Spaces home for a browser test, as the page renders it for the address; `data-state="worst"` takes the worst case,
 * `data-state="mockup"` the approved mockup's world (experiment XP's side-by-side), `data-state="empty"` a view with nothing
 * left to do, `data-state="empty-quiet"` the same without any activity.
 */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const worst = document.documentElement.dataset.state === "worst";
const mockup = document.documentElement.dataset.state === "mockup";
const failedActivity = document.documentElement.dataset.state === "failed-activity";
const quiet = document.documentElement.dataset.state === "empty-quiet";
const empty = document.documentElement.dataset.state === "empty" || quiet;
const view = new URL(location.href).searchParams.get("view");
const initialView = view === "today" || view === "upcoming" ? view : "mine";
const locale = document.documentElement.lang;
render(
  () => (
    <LocaleProvider locale={locale}>
      <SpacesOverview
        spaces={mockup ? mockupSpaces : worst ? overviewWorstSpaces : overviewSpaces}
        initialView={initialView}
        initialPinnedSpaceIds={mockup ? [] : ["Space1"]}
        recentSpaceIds={[]}
        unlistedSpaceCount={0}
        initialWork={toWorkPage(
          mockup
            ? mockupWork
            : empty
              ? { ...overviewWorkFor(initialView), items: [], nextOffset: null, counts: { mine: 0, today: 0, upcoming: 0 } }
              : overviewWorkFor(initialView, worst),
        )}
        initialActivity={{
          items: failedActivity || quiet ? [] : mockup ? mockupActivity : worst ? overviewWorstActivity : overviewActivity,
          nextCursor: failedActivity || quiet ? null : "next",
        }}
        initialActivityError={failedActivity ? "Activity unavailable" : null}
        dateConfig={{ ...OVERVIEW_DATES, locale }}
        now={mockup ? MOCKUP_NOW : OVERVIEW_NOW}
      />
    </LocaleProvider>
  ),
  host,
);
document.body.dataset.ready = "true";
