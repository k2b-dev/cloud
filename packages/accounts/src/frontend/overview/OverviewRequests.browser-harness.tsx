import { render } from "solid-js/web";
import type { RequestStatusView } from "../requests/requests-url";
import { OverviewFixture, RequestsFixture } from "./overview-requests.fixture";

// The moment the screen's own script runs: the page before it carries the test's whole stylesheet inline (about
// 5 MB of Tailwind and v2 CSS), whose parse is the harness's time, not the screen's (#6152).
performance.mark("screen-start");

/**
 * The overview and the request list for a browser test: the path names the screen, `<html data-state>` its state.
 * The test stands in for the server and answers the API.
 */
type State = { worst?: boolean; huge?: boolean; full?: boolean; paged?: boolean; empty?: boolean; freeIpa?: boolean };

const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const state = JSON.parse(document.documentElement.dataset.state ?? "{}") as State;
const status = (new URLSearchParams(location.search).get("status") ?? "pending") as RequestStatusView;
render(
  () =>
    location.pathname.endsWith("/requests") ? (
      <RequestsFixture
        status={status}
        worst={state.worst}
        huge={state.huge}
        full={state.full}
        paged={state.paged}
        empty={state.empty}
        freeIpa={state.freeIpa}
      />
    ) : (
      <OverviewFixture worst={state.worst} empty={state.empty} />
    ),
  host,
);
