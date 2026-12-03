import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import FilesStart from "./FilesStart.island";
import { startStates } from "./files-start.fixture";

// "Zuletzt" with its island running, mounted in place of the server's picture inside the real shell: the browser test
// calls `mountFilesStart(element, state)` after the page loaded.
declare global {
  interface Window {
    mountFilesStart: (element: HTMLElement, state: string) => void;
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
