import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import type { PublicShare } from "../contracts";
import PublicInbox from "./PublicInbox.port.island";
import PublicShareList from "./PublicShare.port.island";
import PublicShareUnlock from "./PublicShareUnlock.port.island";

const state = new URL(location.href).searchParams.get("state");
const share: PublicShare = {
  kind: state === "inbox" ? "inbox" : "download",
  title: "Project files",
  sharedBy: "Ada Renz",
  note: null,
  expiresAt: null,
  path: "",
  next: "next-page",
  maxFileSize: 10_000_000,
  maxTotalSize: 100_000_000,
  showUploadNames: true,
  uploadedNames: ["Receipt.pdf", "Invoice.pdf"],
  items: [
    { path: "Docs", name: "Docs", directory: true, size: 0 },
    { path: "Report.txt", name: "Report.txt", directory: false, size: 1200 },
    ...(state === "parallel" ? [{ path: "Invoice.txt", name: "Invoice.txt", directory: false, size: 500 }] : []),
  ],
};

render(
  () => (
    <LocaleProvider locale="en">
      {state === "unlock" ? (
        <PublicShareUnlock token="test-token" kind="inbox" />
      ) : state === "inbox" ? (
        <PublicInbox token="test-token" share={share} meta="Files up to 10 MB" />
      ) : (
        <PublicShareList token="test-token" share={share} meta="2 entries" />
      )}
    </LocaleProvider>
  ),
  document.getElementById("app")!,
);
