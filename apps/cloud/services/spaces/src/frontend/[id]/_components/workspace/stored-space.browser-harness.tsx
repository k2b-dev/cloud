import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import SpaceScreen, { type SpaceScreenProps } from "./SpaceScreen";

/** A Space for a browser test, as the server has it stored when the page opens. */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const response = await fetch(`/api/stored-space?href=${encodeURIComponent(`${location.pathname}${location.search}`)}`);
const props: SpaceScreenProps = await response.json();

render(
  () => (
    <LocaleProvider locale={document.documentElement.lang}>
      <SpaceScreen {...props} />
    </LocaleProvider>
  ),
  host,
);
document.body.dataset.ready = "true";
