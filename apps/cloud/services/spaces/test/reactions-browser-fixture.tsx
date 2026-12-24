import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import SpaceScreen from "../src/frontend/[id]/_components/workspace/SpaceScreen";
import { spaceScreenProps } from "../src/frontend/[id]/_components/workspace/space-screen.fixture";
import { initialReactions } from "./reactions-browser-data";

// Only this fixture opts into the real font; keep existing browser fixtures' layout baselines unchanged.
const fontSheet = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/onest.css" });
fontSheet.onload = () => {
  document.body.dataset.ready = "true";
};
fontSheet.onerror = () => {
  throw new Error("Could not load the Plex fixture stylesheet");
};
document.head.appendChild(fontSheet);

const host = document.getElementById("root");
if (host) {
  const props = spaceScreenProps(`${location.pathname}${location.search}`);
  const state = props.state;
  if (state.kind === "ok" && state.selectedItemDetail) state.selectedItemDetail.item.reactions = initialReactions;
  if (state.kind === "ok" && state.selectedItemDetail && document.documentElement.dataset.state === "dependencies") {
    state.selectedItemDetail.blockedBy = [
      {
        blocker: { id: "Task00", spaceId: "Space1", title: "Get a quote", completedAt: null },
        createdAt: state.selectedItemDetail.item.createdAt,
      },
    ];
  }
  render(
    () => (
      <LocaleProvider locale={document.documentElement.lang}>
        <SpaceScreen {...props} />
      </LocaleProvider>
    ),
    host,
  );
}
