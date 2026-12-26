import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { openShareDialog } from "./ShareDialog";

declare global {
  interface Window {
    openShare: () => void;
  }
}

const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
render(
  () => (
    <LocaleProvider locale={document.documentElement.lang || "en"}>
      {(() => {
        window.openShare = () =>
          void openShareDialog({ baseId: "base-1", kind: "download", paths: ["Projects/Plan.pdf"], defaultTitle: "Plan.pdf" });
        return null;
      })()}
    </LocaleProvider>
  ),
  host,
);
