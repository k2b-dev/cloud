import { Row, VirtualList } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

type Entry = { id: string; person: string; text: string; note: string; day: string; time: string };

const people = ["Lea Brandt", "Tom Adler", "Nora Lind", "Jonas Roth", "Clara Weber", "Sami Yilmaz", "Mira Solberg"];
const events = [
  { text: "Commented on Floor plan.pdf", note: "The door should open to the left." },
  { text: "Uploaded Budget 2027.xlsx", note: "Second version, with the new rent." },
  { text: "Shared the folder Studio photos", note: "Everyone in the project can open it." },
  { text: "Renamed Guest list.xlsx", note: "It was called List.xlsx before." },
  { text: "Approved Offer Northwind.pdf", note: "It can go to the customer." },
];
const dayName = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const twoDigits = (value: number) => String(value).padStart(2, "0");

/** 5,000 entries, twenty a day, the newest first. */
const entries: Entry[] = Array.from({ length: 5000 }, (_, index) => ({
  id: `entry-${index + 1}`,
  person: people[(index * 3) % people.length]!,
  ...events[(index * 2) % events.length]!,
  day: dayName.format(Date.UTC(2026, 11, 18 - Math.floor(index / 20))),
  time: `${twoDigits(18 - Math.floor((index % 20) / 2))}:${index % 2 ? "05" : "40"}`,
}));

export default showcase(VirtualList<Entry>, {
  lead: "A list of thousands of rows that only draws the rows in view.",
  start: { lines: "2", groups: false, head: false, start: false, page: "all" },
  options: [
    { name: "lines", values: { "1": "One", "2": "Two", "3": "Three" } },
    { name: "groups", label: "Day headings" },
    { name: "head", label: "Own column names" },
    { name: "start", label: "Open at entry 2,500" },
    { name: "page", label: "Loaded rows", values: { all: "All", loading: "Next page loads", failed: "Next page failed" } },
  ],
  variants: {
    "5,000 rows": {},
    "Day headings": { groups: true },
    "Own column names": { groups: true, head: true },
    "One line": { lines: "1" },
    "Three lines": { lines: "3" },
    "Opens in the middle": { start: true },
    "Next page loads": { page: "loading" },
    "Next page failed": { page: "failed" },
  },
  place: "pane",
  height: 440,
  example: (p) => {
    const [loaded, setLoaded] = createSignal(p.page === "all" ? 5000 : 5);
    const [loading, setLoading] = createSignal(p.page === "loading");
    const [failed, setFailed] = createSignal(p.page === "failed");
    const loadMore = async () => {
      setFailed(false);
      setLoading(true);
      await new Promise((done) => setTimeout(done, 800));
      setLoaded(loaded() + 50);
      setLoading(false);
    };
    return (
      <VirtualList
        label="Activity"
        items={entries.slice(0, loaded())}
        rowKey={(entry) => entry.id}
        lines={p.lines === "1" ? 1 : p.lines === "3" ? 3 : 2}
        marked={p.lines === "1"}
        head={
          p.head ? (
            <div style={{ display: "flex", "justify-content": "space-between", padding: "8px 14px" }}>
              <span>Person and event</span>
              <span>Time</span>
            </div>
          ) : undefined
        }
        group={p.groups ? (entry) => ({ key: entry.day, label: entry.day, count: 20 }) : undefined}
        initialKey={p.start ? "entry-2500" : undefined}
        paging={
          p.page !== "all"
            ? {
                hasMore: () => loaded() < entries.length,
                loadingMore: loading,
                error: () => (failed() ? new Error("offline") : null),
                loadMore,
              }
            : undefined
        }
        loadingShape={{ lead: "avatar", time: true }}
        row={(entry) => (
          <Row
            avatar={{ name: entry().person }}
            lines={
              p.lines === "1"
                ? [entry().text]
                : p.lines === "3"
                  ? [entry().person, entry().text, entry().note]
                  : [entry().person, entry().text]
            }
            time={entry().time}
            current={p.start && entry().id === "entry-2500"}
            href={`#${entry().id}`}
          />
        )}
      />
    );
  },
});
