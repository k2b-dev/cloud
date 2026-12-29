import { LocaleProvider, toast } from "@k2b/ui";
import { render } from "solid-js/web";
import { type UploadLimit, UploadTransferError, type UploadTransferKind } from "../upload-transfer";
import { leavesForDownload, startArchiveDownload, startFileDownload } from "./downloads";
import { UploadSurface } from "./UploadPanel";
import { uploadFailureReason, useUploadMessages } from "./upload-messages";
import { createUploadQueue, type UploadOutcome, type UploadQueue } from "./upload-queue";

/** Drives the real upload panel from a browser test: every transfer waits until the test settles it. */
type Transfer = {
  path: string;
  progress: (bytes: number) => void;
  alive: () => void;
  finishing: () => void;
  resolve: (outcome: UploadOutcome) => void;
  reject: (error: Error) => void;
};

declare global {
  interface Window {
    uploads: {
      add: (files: [path: string, size: number][], target?: string) => void;
      progress: (bytes: number) => void;
      finish: () => void;
      fail: (reason: string) => void;
      /** The reason of Files for a file whose name a folder has, or whose `folder` has the name of a file. */
      taken: (folder?: string) => string;
      /** Fails the current try the way a transfer does, so the queue waits and tries the same file again. */
      interrupt: (kind: UploadTransferKind, retryAfter?: number) => void;
      /** Fails the current try at a limit of uploads to S3 storage; `final` ends the file with the reason of Files. */
      limit: (code: UploadLimit, final?: boolean) => void;
      /** The current try heard from Cloud. */
      alive: () => void;
      /** The current try has sent every byte and waits for Cloud to publish the file. */
      finishing: () => void;
      /** Any other toast, shown while the panel is in the rail. */
      notify: (text: string) => void;
      queue: UploadQueue<null>;
      /** Starts a download the way every page of Files does. */
      download: (kind: "file" | "archive", url: string) => void;
      /** Whether a way out would pass as the start of a download. */
      excused: () => boolean;
    };
  }
}

const transfers: Transfer[] = [];
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
render(
  () => (
    <LocaleProvider locale={document.documentElement.lang || "en"}>
      {(() => {
        const t = useUploadMessages();
        const queue = createUploadQueue<null>({
          reason: (error) => (error instanceof Error ? error.message : "failed"),
          confirmLeave: () => window.confirm("Leaving stops the upload."),
          upload: (_, item, { signal, onProgress, onPhase, alive }) =>
            new Promise((resolve, reject) => {
              transfers.push({ path: item.path, progress: onProgress, alive, finishing: () => onPhase("finishing"), resolve, reject });
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            }),
        });
        const current = () => transfers.at(-1)!;
        window.uploads = {
          add: (files, target = "Projects") =>
            queue.add(
              null,
              { key: target, label: target, href: `#${target}` },
              files.map(([path, size]) => ({ file: new File([new Uint8Array(size)], path.split("/").at(-1)!), path })),
            ),
          progress: (bytes) => current().progress(bytes),
          finish: () => current().resolve({ status: "uploaded", path: current().path }),
          fail: (reason) => current().reject(new Error(reason)),
          taken: (folder) => (folder ? t().fileThere(folder) : t().folderThere),
          interrupt: (kind, retryAfter) => current().reject(new UploadTransferError("failed", kind, null, retryAfter)),
          limit: (code, final) => {
            const error = new UploadTransferError(
              "failed",
              code === "upload_requests" ? "rate_limited" : "busy",
              null,
              60_000,
              "filegate",
              code,
            );
            current().reject(final ? new Error(uploadFailureReason(error, t())) : error);
          },
          alive: () => current().alive(),
          finishing: () => current().finishing(),
          notify: (text) => toast(text),
          queue,
          download: (kind, url) =>
            kind === "file"
              ? startFileDownload(url, "Report.pdf")
              : startArchiveDownload({ url, method: "POST", expires: "", manifest: "{}" }),
          excused: leavesForDownload,
        };
        return <UploadSurface queue={queue} />;
      })()}
    </LocaleProvider>
  ),
  host,
);

// Invented data for the ETA screenshot, driven through the real queue and estimator.
if (new URLSearchParams(location.search).has("eta-demo")) {
  window.uploads.add(
    Array.from({ length: 81 }, (_, index) => [
      index === 33 ? "Rundgang.mp4" : `Werkstatt/Foto_${String(index + 1).padStart(3, "0")}.jpg`,
      index === 33 ? 1_000_000 : 50_000,
    ]),
    "Projektatelier",
  );
  const next = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let index = 0; index < 33; index++) {
      window.uploads.finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    window.uploads.progress(0);
    setTimeout(() => window.uploads.progress(100_000), 6000);
  };
  void next();
}
