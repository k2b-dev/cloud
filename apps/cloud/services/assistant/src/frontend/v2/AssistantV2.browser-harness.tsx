import { attachTestCommandShortcuts } from "@k2b/cloud/browser/testing";
import { codeProjectPane } from "@k2b/cloud/ssr/code-project";
import LayoutHeader from "@k2b/cloud/ssr/LayoutHeader";
import LayoutRail from "@k2b/cloud/ssr/LayoutRail";
import PageTrailRow from "@k2b/cloud/ssr/PageTrailRow";
import { type ShellData, ShellDataProvider } from "@k2b/cloud/ssr/shell-data";
import { installPageSwap } from "@k2b/ssr/nav";
import { LocaleProvider, PageTrailProvider } from "@k2b/ui";
import type { ComponentProps } from "solid-js";
import { render } from "solid-js/web";
import AssistantPanel from "../AssistantPanel.island";
import AssistantWorkspace from "../AssistantWorkspace.island";

declare global {
  interface Window {
    // Named after this test: test clients share one ui and assistant typecheck, where two globals of one name clash.
    assistantV2Harness: { locale: string; props: ComponentProps<typeof AssistantWorkspace> };
    assistantV2Searches: unknown[];
  }
}

// The page as Cloud's Layout draws it around a v2 app: the rail of apps, the phone's bar and the app area, whose main
// is the v2 scope. Shell data is invented; the workspace gets the props the server would render. Between the bar and
// main stand the page trail's data and the row of the way up, in Layout's order: the shell's stylesheet reads that
// chain (an open detail's way back takes the bar's title place on the phone), so pictures without it showed two rows.
const trail = { title: "Gustav", ancestors: [] };
const app = (id: string, label: string, icon: string, accent: string) => ({
  id,
  iconClass: `ti ti-${icon}`,
  label,
  href: `/app/${id}`,
  match: `/app/${id}`,
  defaultVisible: true,
  accent,
});
const shell: ShellData = {
  apps: [
    app("assistant", "Gustav", "moustache", "#8e1b6f"),
    app("mail", "Mail", "mail", "#2563eb"),
    app("filesv2", "Dateien", "folder", "#0f766e"),
    app("spaces", "Spaces", "layout-kanban", "#7c3aed"),
    app("notebooks", "Notizbücher", "notebook", "#b45309"),
    app("grids", "Grids", "table", "#15803d"),
  ],
  rail: { revision: 1, visibility: {}, shortcuts: [], showNames: false },
  legalLinks: [],
  profile: { userId: "user-mira", name: "Mira Sander" },
  theme: "light",
  searchLinks: {},
  appId: "assistant",
};
// The shell's search host, as ShellRuntime registers it: the test reads which search the page asked for.
window.assistantV2Searches = [];
window.addEventListener("cloud.search.open", (event) => {
  const request = (event as CustomEvent<{ options: unknown; accepted: boolean }>).detail;
  request.accepted = true;
  window.assistantV2Searches.push(request.options);
});
// The keys of the page's commands, which ShellRuntime listens to in the real shell.
attachTestCommandShortcuts();
// The navigation that ShellRuntime installs on a page with the marks of the shell. Back asks for open input only through it.
if (document.querySelector("[data-nav-shell]")) installPageSwap();
// The side panel's page (`/app/assistant/panel`) is a document of its own without the shell, as PanelLayout ui="v2" draws it.
const Panel = () => (
  <LocaleProvider locale={window.assistantV2Harness.locale}>
    <div class="cloud-panel-page k2-ui" data-cloud-panel-page="" data-ui="v2">
      <AssistantPanel {...window.assistantV2Harness.props} />
    </div>
  </LocaleProvider>
);
const Page = () => (
  <LocaleProvider locale={window.assistantV2Harness.locale}>
    <ShellDataProvider data={shell} skipScript>
      <div
        class="cloud-app-canvas relative flex h-dvh w-full overflow-hidden"
        data-app-id="assistant"
        data-layout-full-page="true"
        data-layout-authenticated="true"
      >
        <LayoutRail currentPath={location.pathname} name="Cloud" />
        <div class="layout-shell-content flex min-h-0 min-w-0 flex-1 flex-col" data-cloud-app-area="">
          <LayoutHeader authenticated launchpad title="Gustav" />
          <PageTrailProvider trail={trail}>
            <PageTrailRow trail={trail} />
            <main
              class="layout-content-main min-h-0 min-w-0 flex-1 flex flex-col k2-ui"
              // As Cloud's Layout ui="v2" with the rail: the shell's phone bar holds the page's one search and its
              // navigation.
              data-k2-host-search=""
              data-k2-host-navigation=""
            >
              <AssistantWorkspace {...window.assistantV2Harness.props} />
            </main>
          </PageTrailProvider>
        </div>
      </div>
    </ShellDataProvider>
  </LocaleProvider>
);
// The server says what the pane of an open Code shows; the page itself does not bring the words for it.
const { code } = window.assistantV2Harness.props;
if (code?.detail)
  code.detailPane = codeProjectPane(code.detail, { label: "Code", href: "/app/assistant?code=1" }, window.assistantV2Harness.locale);
render(() => (location.pathname === "/app/assistant/panel" ? <Panel /> : <Page />), document.getElementById("root")!);
document.body.dataset.ready = "true";
