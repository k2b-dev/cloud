import CloudShell from "@k2b/cloud/ssr/CloudShell.island.tsx";
import { installPageTrailRuntime } from "@k2b/cloud/ssr/page-trail-runtime";
import { installPageSwap } from "@k2b/ssr/nav";
import { LocaleProvider, readPageTrail } from "@k2b/ui";
import { render } from "solid-js/web";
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
  // what takes the way up of the phone's bar, as the shell installs it
  installPageTrailRuntime((page) => ({ title: page, description: page }));
  history.replaceState(history.state, "", initial.source);
  // the shell's top bar runs too: on a phone it names the folder above an open document
  const bar = document.querySelector<HTMLElement>("header.layout-header solid-island")!;
  const controls = document.createElement("div");
  controls.style.display = "contents";
  bar.replaceWith(controls);
  render(
    () => (
      <LocaleProvider locale="de">
        <CloudShell slot="header" authenticated pageSearch launchpad up={readPageTrail()?.ancestors.at(-1) ?? null} />
      </LocaleProvider>
    ),
    controls,
  );
  const main = document.querySelector<HTMLElement>("main.layout-content-main")!;
  main.replaceChildren(...main.querySelectorAll(':scope > [data-k2-workspace-layout], script[type="application/json"]'));
  render(
    () => (
      <LocaleProvider locale="de">
        <Workspace initial={initial} />
      </LocaleProvider>
    ),
    main,
  );
  // Last, as a reloaded page ends up: the swap puts the entry's scroll back once the islands have mounted.
  installPageSwap();
};
