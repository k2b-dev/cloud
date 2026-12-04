import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import FilesShares from "../shares/FilesShares.island";
import { sharesStates } from "../v2/files-pages.fixture";
import FilesStart from "./FilesStart.island";
import { startStates } from "./files-start.fixture";

// "Zuletzt" and the shares with their islands running, mounted in place of the server's picture inside the real shell:
// the browser test calls `mountFilesStart(element, state)` or `mountFilesShares(element, state)` after the page loaded.
declare global {
  interface Window {
    mountFilesStart: (element: HTMLElement, state: string) => void;
    mountFilesShares: (element: HTMLElement, state: string) => void;
  }
}
window.mountFilesStart = (element, state) => {
  element.replaceChildren();
  render(
    () => (
      <LocaleProvider locale="de">
        <FilesStart {...(startStates[state] ?? startStates.zuletzt!)()} />
      </LocaleProvider>
    ),
    element,
  );
};
window.mountFilesShares = (element, state) => {
  element.replaceChildren();
  render(
    () => (
      <LocaleProvider locale="de">
        <FilesShares {...sharesStates[state]!()} />
      </LocaleProvider>
    ),
    element,
  );
};
