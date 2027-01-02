import LayoutHeader from "@k2b/cloud/ssr/LayoutHeader";
import LayoutRail from "@k2b/cloud/ssr/LayoutRail";
import PageTrailRow from "@k2b/cloud/ssr/PageTrailRow";
import { type ShellData, ShellDataProvider } from "@k2b/cloud/ssr/shell-data";
import { LocaleProvider, PageTrailProvider } from "@k2b/ui";
import { Pane, Text, Workspace } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { AgentHead, AgentsSidebar } from "./AgentsSidebar";
import type { AgentList } from "./agents-api";
import type { AgentsPlace, AgentsWays } from "./agents-nav";
import { createAgentsState } from "./agents-state";

// A page that holds the sidebar, as the page of the Assistant will: it says what is open and where a row leads. The
// address holds the open place. The list comes from the API, which the test answers.

declare global {
  interface Window {
    agentsHarness: { locale: string; initial?: AgentList };
    /** The live message that something about a chat of the person changed. */
    agentsLive: () => Promise<void>;
    /** The agents that the sidebar reported as gone while they were open. */
    agentsGone: string[];
    agentsSearches: unknown[];
  }
}

const BASE = "/app/assistant/agents";
const addressOf = (place: AgentsPlace | null) =>
  !place ? BASE : "agentId" in place ? `${BASE}/${place.agentId}${place.kind === "threads" ? "/threads" : ""}` : `${BASE}/-/${place.kind}`;
const placeOf = (path: string): AgentsPlace | null => {
  const [first, second] = path.slice(BASE.length + 1).split("/");
  if (!first) return null;
  if (first === "-") return { kind: second === "skills" ? "skills" : "waiting" };
  return { kind: second === "threads" ? "threads" : "agent", agentId: first };
};

const shell: ShellData = {
  apps: [
    {
      id: "assistant",
      iconClass: "ti ti-robot",
      label: "Agents",
      href: "/app/assistant",
      match: "/app/assistant",
      defaultVisible: true,
      accent: "#8e1b6f",
    },
  ],
  rail: { revision: 1, visibility: {}, shortcuts: [], showNames: false },
  legalLinks: [],
  profile: { userId: "user-anna", name: "Anna" },
  theme: "light",
  searchLinks: {},
  appId: "assistant",
};
const trail = { title: "Agents", ancestors: [] };

window.agentsGone = [];
window.agentsSearches = [];
window.addEventListener("cloud.search.open", (event) => {
  const request = (event as CustomEvent<{ options: unknown; accepted: boolean }>).detail;
  request.accepted = true;
  window.agentsSearches.push(request.options);
});

const Agents = () => {
  const [open, setOpen] = createSignal(placeOf(location.pathname));
  const show = (place: AgentsPlace | null) => {
    history.pushState(null, "", addressOf(place));
    setOpen(place);
  };
  window.addEventListener("popstate", () => setOpen(placeOf(location.pathname)));
  const agents = createAgentsState({
    initial: window.agentsHarness.initial,
    open,
    live: {
      register: ({ invalidate }) => {
        window.agentsLive = () => invalidate({ domains: new Set(["conversation-list"]), conversationIds: null });
        return () => true;
      },
    },
    onOpenAgentGone: (id) => window.agentsGone.push(id),
  });
  const ways: AgentsWays = { href: addressOf, onNavigate: (place) => () => show(place) };
  const back = { label: "Agents", href: BASE, onNavigate: () => show(null) };
  return (
    <Workspace sidebar={<AgentsSidebar agents={agents} open={open} ways={ways} />}>
      <Pane.Split>
        <Show when={open()}>
          {(place) => (
            <Show
              when={agents.openAgent()}
              fallback={
                <Pane label="Page" back={back}>
                  <Text>{"agentId" in place() ? "This agent is not open any more." : place().kind}</Text>
                </Pane>
              }
            >
              {(agent) => (
                <Pane head={<AgentHead agent={agent()} open={open} ways={ways} />} back={back}>
                  <Text>{place().kind}</Text>
                </Pane>
              )}
            </Show>
          )}
        </Show>
      </Pane.Split>
    </Workspace>
  );
};

render(
  () => (
    <LocaleProvider locale={window.agentsHarness.locale}>
      <ShellDataProvider data={shell} skipScript>
        <div
          class="cloud-app-canvas relative flex h-dvh w-full overflow-hidden"
          data-app-id="assistant"
          data-layout-full-page="true"
          data-layout-authenticated="true"
        >
          <LayoutRail currentPath="/app/assistant" name="Cloud" />
          <div class="layout-shell-content flex min-h-0 min-w-0 flex-1 flex-col" data-cloud-app-area="">
            <LayoutHeader authenticated launchpad title="Agents" />
            <PageTrailProvider trail={trail}>
              <PageTrailRow trail={trail} />
              <main
                class="layout-content-main min-h-0 min-w-0 flex-1 flex flex-col k2-ui"
                data-k2-host-search=""
                data-k2-host-navigation=""
              >
                <Agents />
              </main>
            </PageTrailProvider>
          </div>
        </div>
      </ShellDataProvider>
    </LocaleProvider>
  ),
  document.getElementById("root")!,
);
document.body.dataset.ready = "true";
