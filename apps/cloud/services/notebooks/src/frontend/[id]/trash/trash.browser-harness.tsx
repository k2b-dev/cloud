import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { listingContext } from "../_components/sidebar/listing-context";
import { notesContext, sampleNotes } from "../notes/notes-list.fixture";
import TrashWorkspace, { type TrashView } from "./TrashWorkspace.island";
import { trashedSample } from "./trash.fixture";

/**
 * The trash for a browser test, rendered as the server would: `data-sample` is `normal`, `worst` (long and foreign
 * names), `paged` (two rows per page), `long` (three pages of 50) or `empty`. An address with a note shows that note.
 */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const { sample = "normal", rule = "write" } = document.documentElement.dataset;
const items = trashedSample(sample);
const noteId = location.pathname.match(/\/notes\/(\w+)$/)?.[1];
const entry = items.find((item) => item.id === noteId) ?? items[0];
const notes = items.reduce((sum, item) => sum + 1 + item.subnotes, 0);
const perPage = sample === "paged" ? 2 : 50;
const view: TrashView =
  noteId && entry
    ? {
        kind: "note",
        note: {
          id: noteId,
          title: noteId === entry.id ? entry.title : "Halle 2",
          entry,
          children: noteId === entry.id && entry.subnotes ? [{ id: "T00101", title: "Halle 2" }] : [],
        },
        html: "<h1>Inventur</h1><p>Zählteams, Zählzettel, Sperrlager.</p>",
      }
    : {
        kind: "list",
        first: { items: items.slice(0, perPage), total: items.length, notes, page: 1, hasNext: items.length > perPage },
        perPage,
      };
const context = notesContext(sampleNotes());

render(
  () => (
    <LocaleProvider locale="de">
      <TrashWorkspace
        ctx={listingContext({
          ...context,
          notebook: { ...context.notebook, noteDeletePermission: rule === "admin" ? "admin" : "write" },
          sidebarTree: { ...context.sidebarTree, trashed: notes },
        })}
        view={view}
      />
    </LocaleProvider>
  ),
  host,
);
