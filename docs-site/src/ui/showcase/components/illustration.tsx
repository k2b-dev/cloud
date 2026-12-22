import { Illustration } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Illustration, {
  lead: "A small drawing for an empty page, in the colours of the app.",
  start: { name: "welcome" },
  options: [
    {
      name: "name",
      values: [
        "welcome",
        "folder",
        "done",
        "inbox",
        "calendar",
        "preview",
        "search",
        "filter",
        "upload",
        "missing",
        "lock",
        "error",
        "offline",
      ],
    },
  ],
  variants: {
    Welcome: {},
    Folder: { name: "folder" },
    Done: { name: "done" },
    Inbox: { name: "inbox" },
    Calendar: { name: "calendar" },
    Preview: { name: "preview" },
    Search: { name: "search" },
    Filter: { name: "filter" },
    Upload: { name: "upload" },
    Missing: { name: "missing" },
    Lock: { name: "lock" },
    Error: { name: "error" },
    Offline: { name: "offline" },
  },
  screen: true,
  height: 240,
  example: (p) => <Illustration name={p.name} />,
});
