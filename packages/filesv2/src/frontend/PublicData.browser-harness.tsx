import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import type { PublicShare } from "../contracts";
import { PublicShareView } from "./PublicShareView";

const params = new URL(location.href).searchParams;
const state = params.get("state");
const share: PublicShare = {
  kind: state === "inbox" ? "inbox" : "download",
  title: "Project files",
  sharedBy: "Ada Renz",
  note: null,
  expiresAt: null,
  path: "",
  // with `more`, the server says there is a next page, which the list loads at once: its end is in view
  next: state !== "picture" && params.has("more") ? "next-page" : null,
  maxFileSize: 10_000_000,
  maxTotalSize: 100_000_000,
  showUploadNames: true,
  uploadedNames: ["Receipt.pdf", "Invoice.pdf"],
  items:
    state === "picture"
      ? [{ path: "Plan.jpg", name: "Plan.jpg", directory: false, size: 1200 }]
      : [
          { path: "Docs", name: "Docs", directory: true, size: 0 },
          { path: "Report.txt", name: "Report.txt", directory: false, size: 1200 },
          ...(state === "parallel" ? [{ path: "Invoice.txt", name: "Invoice.txt", directory: false, size: 500 }] : []),
        ],
};

render(
  () => (
    <LocaleProvider locale="en">
      <PublicShareView
        token="test-token"
        kind={state === "inbox" || state === "unlock" ? "inbox" : "download"}
        share={state === "unlock" ? "locked" : share}
        meta={state === "inbox" ? "Files up to 10 MB" : "2 entries"}
        locale="en"
      />
    </LocaleProvider>
  ),
  document.getElementById("app")!,
);
document.documentElement.dataset.publicDataMounted = "";
