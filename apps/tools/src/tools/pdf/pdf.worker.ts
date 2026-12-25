import { pdf } from "@k2b/stdlib/pdf";
import { compose } from "./compose";
import type { Reply, Request } from "./work";

// The page's worker for the PDF functions. A file that makes one of them hang only ends this worker, not the page.
const post = (reply: Reply) => postMessage(reply);

onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (data.type === "inspect") post({ type: "inspected", result: await pdf.inspect(data.bytes) });
    else post({ type: "composed", result: await compose(data.files, data.plan, (done, total) => post({ type: "step", done, total })) });
  } catch {
    post({ type: "failed" });
  }
};
