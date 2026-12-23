import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import FilesShares from "../shares/FilesShares.island";
import { sharesStates } from "../v2/files-pages.fixture";

// The shares with their island running, mounted in place of the server's picture inside the real shell: the browser
// test calls `mountFilesShares(element, state)` after the page loaded.
declare global {
  interface Window {
    mountFilesShares: (element: HTMLElement, state: string) => void;
  }
}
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
