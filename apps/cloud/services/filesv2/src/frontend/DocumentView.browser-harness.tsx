import { installPageSwap } from "@k2b/ssr/nav";
import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { installPageTrailRuntime } from "../../../../../../packages/cloud/src/ssr/page-trail-runtime";
import Workspace from "./Workspace.island";
import type { WorkspaceSnapshot } from "./workspace-state";

// The workspace with its island running, mounted in place of the server's picture inside the real shell. Cloud's shell
// swaps pages in place, which also keeps the scroll position of each history entry.
declare global {
  interface Window {
    mountDocumentFiles: (initial: WorkspaceSnapshot) => void;
  }
}
window.mountDocumentFiles = (initial) => {
  installPageSwap();
  // what takes the way up of the phone's bar, as the shell installs it
  installPageTrailRuntime((page) => ({ title: page, description: page }));
  history.replaceState(history.state, "", initial.source);
  const main = document.querySelector<HTMLElement>("main.layout-content-main")!;
  main.replaceChildren(...main.querySelectorAll(":scope > [data-k2-workspace-layout]"));
  render(
    () => (
      <LocaleProvider locale="de">
        <Workspace initial={initial} />
      </LocaleProvider>
    ),
    main,
  );
};
