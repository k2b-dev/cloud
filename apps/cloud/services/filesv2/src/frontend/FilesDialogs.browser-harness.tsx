import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { openReplaceDialog, type ReplaceAnswer } from "./ReplaceDialog";
import { openShareDialog } from "./ShareDialog";

declare global {
  interface Window {
    openShare: (request: Parameters<typeof openShareDialog>[0]) => void;
    openReplace: (question: { names: string[]; total: number; versioned: boolean }) => void;
    /** What the open dialog answered; "open" until then. */
    answer: ReplaceAnswer | null | "shared" | "open";
    /** Ends the upload the question belongs to. */
    endUpload: () => void;
  }
}

const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
window.openShare = (request) => {
  window.answer = "open";
  void openShareDialog(request).then((share) => {
    window.answer = share ? "shared" : null;
  });
};
window.openReplace = (question) => {
  const upload = new AbortController();
  window.answer = "open";
  window.endUpload = () => upload.abort();
  void openReplaceDialog({ ...question, signal: upload.signal }).then((answer) => {
    window.answer = answer;
  });
};
render(
  () => (
    <LocaleProvider locale={document.documentElement.lang || "en"}>
      <button type="button" id="opener">
        Open
      </button>
    </LocaleProvider>
  ),
  host,
);
