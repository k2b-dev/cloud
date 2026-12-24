import { layout } from "@k2b/cloud/ssr/layout-runtime";
import { LocaleProvider } from "@k2b/ui";
import { readWidthCookie } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import { FRAME_WIDTHS } from "./v2/FilesFrame";
import { type WorkspacePage, workspaceStates } from "./v2/files-workspace.fixture";
import Workspace from "./Workspace.island";

// The workspace with its island running, mounted in place of the server's picture inside the real shell.
declare global {
  interface Window {
    mountFilesWorkspace: (element: HTMLElement, state: string) => void;
  }
}
window.mountFilesWorkspace = (element, state) => {
  const page: WorkspacePage = workspaceStates[state]!();
  // what the server read from the request's cookie and handed to the island
  const widths = readWidthCookie(document.cookie, FRAME_WIDTHS);
  history.replaceState(null, "", page.initial.source);
  layout.update({ breadcrumbs: [{ title: "Dateien", href: "/app/filesv2" }] });
  // only the workspace gives way: the page's own mark beside it says how the server drew the sidebar
  element.replaceChildren(...element.querySelectorAll(":scope > [data-k2-workspace-layout]"));
  render(
    () => (
      <LocaleProvider locale="de">
        <Workspace {...page} widths={widths} />
      </LocaleProvider>
    ),
    element,
  );
};
