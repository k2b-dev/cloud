import { layout } from "@k2b/cloud/ssr/layout-runtime";
import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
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
  history.replaceState(null, "", page.initial.source);
  layout.update({ breadcrumbs: [{ title: "Dateien", href: "/app/filesv2" }] });
  element.replaceChildren();
  render(
    () => (
      <LocaleProvider locale="de">
        <Workspace {...page} />
      </LocaleProvider>
    ),
    element,
  );
};
