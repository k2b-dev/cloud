import { render } from "solid-js/web";
import Folder from "../skills/k2b-ui/recipes/files";
import SigninSettings from "../skills/k2b-ui/recipes/settings-page";
import { LocaleProvider } from "../src/intl/locale";
import {
  AreasMenuScreen,
  CanvasFillScreen,
  DeepPathScreen,
  EmptyWaysScreen,
  InvitationScreen,
  LongAddressScreen,
  RowStatesScreen,
  SelectionScreen,
} from "./v2-row-states.fixture";

// The folder and the settings page of the k2b-ui skill in the browser, by the case the page names before this bundle
// runs: the list with the open file, the grid, the grid with three photos selected, or the settings page.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2HeadMediaCase?:
      | "list"
      | "grid"
      | "selecting"
      | "settings"
      | "states"
      | "canvas"
      | "path"
      | "path-chip"
      | "split-canvas"
      | "split-list-canvas"
      | "split-tall-canvas"
      | "invitation"
      | "selection"
      | "selection-four"
      | "chat-canvas"
      | "chat-split-canvas"
      | "long"
      | "areas"
      | "empty-ways";
    /** The height of the drawing right after the first render, before anything could measure it. */
    __k2FirstCanvas?: number;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("head-media: #root is missing");
const which = window.__k2HeadMediaCase ?? "list";
render(
  () => (
    // Recipes use English; internal layout fixtures keep their original language and text widths.
    <LocaleProvider locale={["list", "closed", "grid", "selecting", "settings"].includes(which) ? "en-GB" : "de"}>
      {which === "settings" ? (
        <SigninSettings />
      ) : which === "states" ? (
        <RowStatesScreen />
      ) : which === "areas" ? (
        <AreasMenuScreen />
      ) : which === "empty-ways" ? (
        <EmptyWaysScreen />
      ) : which === "selection" || which === "selection-four" ? (
        <SelectionScreen four={which === "selection-four"} />
      ) : which === "long" ? (
        <LongAddressScreen />
      ) : which === "path" || which === "path-chip" ? (
        <DeepPathScreen chip={which === "path-chip"} />
      ) : which === "invitation" ? (
        <InvitationScreen />
      ) : which === "canvas" ||
        which === "split-canvas" ||
        which === "split-list-canvas" ||
        which === "split-tall-canvas" ||
        which === "chat-canvas" ||
        which === "chat-split-canvas" ? (
        <CanvasFillScreen
          split={which !== "canvas" && which !== "chat-canvas"}
          list={which === "split-list-canvas"}
          tall={which === "split-tall-canvas"}
          chat={which === "chat-canvas" || which === "chat-split-canvas"}
        />
      ) : (
        <Folder grid={which !== "list"} selected={which === "selecting" ? ["front", "before", "granite"] : undefined} />
      )}
    </LocaleProvider>
  ),
  root,
);
// read synchronously after the first render: a drawing that fills its pane has its height before any script measures
const canvas = document.querySelector<HTMLElement>(".k2-canvas[data-fill]");
if (canvas) window.__k2FirstCanvas = canvas.getBoundingClientRect().height;
window.__k2Mounted = true;
