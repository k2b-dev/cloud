import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import FilesFolder from "../folder/FilesFolder.island";
import { folderStates } from "../folder/files-folder.fixture";
import FilesShares from "../shares/FilesShares.island";
import { sharesStates } from "../v2/files-pages.fixture";
import FilesStart from "./FilesStart.island";
import { startStates } from "./files-start.fixture";

// "Zuletzt", a folder and the shares with their islands running, mounted in place of the server's picture inside the
// real shell: the browser test calls `mountFilesStart(element, state)`, `mountFilesFolder(element, state)` or
// `mountFilesShares(element, state)` after the page loaded.
declare global {
  interface Window {
    mountFilesStart: (element: HTMLElement, state: string) => void;
    mountFilesFolder: (element: HTMLElement, state: string) => void;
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
window.mountFilesFolder = (element, state) => {
  element.replaceChildren();
  render(
    () => (
      <LocaleProvider locale="de">
        <FilesFolder {...(folderStates[state] ?? folderStates.ordner!)()} />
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
