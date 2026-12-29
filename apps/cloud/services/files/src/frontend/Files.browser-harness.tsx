import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { FilesScreen, type FilesScreenProps } from "./FilesScreen";

/** The screen of Files alive in the real page: it takes the place of the page's island, with the page's own props. */
const data = document.getElementById("files-props");
const island = document.querySelector('solid-island[data-file="Files.island.tsx"]');
if (!island || !data?.textContent) throw new Error("The page has no island of Files or no props");
const props = JSON.parse(data.textContent) as FilesScreenProps;
island.replaceChildren();
render(
  () => (
    <LocaleProvider locale={document.documentElement.lang}>
      <FilesScreen {...props} />
    </LocaleProvider>
  ),
  island,
);
document.body.dataset.ready = "true";
