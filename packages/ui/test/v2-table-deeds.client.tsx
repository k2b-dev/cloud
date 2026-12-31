import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Input, type MenuEntry, Pane, Table, Workspace } from "../src/v2";

// A table of files with the deeds of each row (`Table menu`) in Files' groups: "Öffnen" and "Herunterladen", then
// "Umbenennen" on F2 and "Duplizieren", then "In den Papierkorb" on Delete. Renaming "Aufmaß" fails; the trash runs
// until the test lets it finish (`__files.finish()`). The rows open their detail (`#open=`, so the page stays); `?tree`
// lays them out in levels, where the row itself takes the focus, and `?plain` opens nothing, so the rows take the
// focus. `?inner` puts a field in "Angebot"'s row (a rename in place) and a button in each row that opens a dialog;
// `?nested` puts a table with deeds of its own in "Fotos"' row; `?virtual` shows 300 files in a virtual table.
// `?scope` puts it all in a dark scope with an app colour and counts who watches that scope. `__files` changes the
// rows while a test runs and unmounts the page. The page has a key of its own, U, as Files' "Dateien hochladen", and
// a field. `?bare=fotos,angebot` shows the named files without deeds, `?nomenu` gives the table no menu, `?paged` has a next
// page that `__files.page()` brings, `?marks` puts a mark before each name. What ran lands in `window.__deeds`.

type File = { id: string; name: string; size: string; locked?: boolean; bare?: boolean; children?: File[] };

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __deeds?: string[];
    __files?: {
      rename: (id: string, name: string) => void;
      lock: (id: string) => void;
      remove: (id: string) => void;
      rotate: () => void;
      /** Gives a row its deeds, or takes them. */
      deeds: (id: string, has: boolean) => void;
      /** Brings the next page of `?paged`: one file with deeds. */
      page: () => void;
      finish: () => void;
      unmount: () => void;
    };
    /** With `?scope`: how many observers watch the scope now. */
    __scopeWatchers?: () => number;
  }
}

const did = (deed: string) => {
  window.__deeds = [...(window.__deeds ?? []), deed];
};

const search = new URLSearchParams(location.search);
const tree = search.has("tree");
const plain = search.has("plain");
const inner = search.has("inner");
const nested = search.has("nested");
const virtual = search.has("virtual");
const scope = search.has("scope");
const marks = search.has("marks");

const start: File[] = virtual
  ? Array.from({ length: 300 }, (_, index) => {
      const number = String(index + 1).padStart(3, "0");
      return { id: `file-${number}`, name: `Datei ${number}.pdf`, size: "12 KB" };
    })
  : [
      { id: "fotos", name: "Fotos", size: "", children: [{ id: "front", name: "Ansicht Front Eiche.jpg", size: "4,2 MB" }] },
      { id: "angebot", name: "Angebot 2026-118.pdf", size: "312 KB" },
      { id: "aufmass", name: "Aufmaß Küche Lindqvist.dxf", size: "1,8 MB" },
    ];
const bare = search.get("bare")?.split(",");
const without = (file: File): File => ({
  ...file,
  bare: bare?.includes(file.id),
  children: file.children?.map(without),
});
const [files, setFiles] = createSignal(start.map(without));
const [hasMore, setHasMore] = createSignal(search.has("paged"));
const [expanded, setExpanded] = createSignal<readonly string[]>([]);
let arrive: (() => void) | undefined;
const [mounted, setMounted] = createSignal(true);
if (scope) {
  // counts the observers that watch the scope: a layer watches it only while a popup in it is open
  const watching = new Set<MutationObserver>();
  const Native = window.MutationObserver;
  window.MutationObserver = class extends Native {
    override observe(target: Node, options?: MutationObserverInit) {
      if (target instanceof Element && target.hasAttribute("data-scope")) watching.add(this);
      super.observe(target, options);
    }
    override disconnect() {
      watching.delete(this);
      super.disconnect();
    }
  };
  window.__scopeWatchers = () => watching.size;
}
let trashing: (() => void)[] = [];
window.__files = {
  rename: (id, name) => setFiles((all) => all.map((file) => (file.id === id ? { ...file, name } : file))),
  lock: (id) => setFiles((all) => all.map((file) => (file.id === id ? { ...file, locked: true } : file))),
  remove: (id) => setFiles((all) => all.filter((file) => file.id !== id)),
  rotate: () => setFiles(([first, ...rest]) => (first ? [...rest, first] : [])),
  deeds: (id, has) => {
    const give = (file: File): File => ({ ...file, bare: file.id === id ? !has : file.bare, children: file.children?.map(give) });
    setFiles((all) => all.map(give));
  },
  page: () => {
    setFiles((all) => [...all, { id: "lieferschein", name: "Lieferschein.pdf", size: "88 KB" }]);
    setHasMore(false);
    arrive?.();
  },
  finish: () => {
    for (const done of trashing) done();
    trashing = [];
  },
  unmount: () => setMounted(false),
};

// the page's own key: U uploads, wherever the focus is but a field
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.key !== "u" || (event.target instanceof Element && event.target.closest("input"))) return;
  did("page:u");
});

/** A table of its own inside a cell, with deeds of its own. */
const Inside = () => (
  <Table
    label="Inhalt"
    rows={[{ id: "innen", name: "Innen.txt" }]}
    rowKey={(file) => file.id}
    columns={[{ title: "Datei", cell: (file) => file.name }]}
    menu={(file) => [{ label: "Innen öffnen", icon: "external-link", onClick: () => did(`inner:${file.id}`) }]}
  />
);

const menu = (file: File): MenuEntry[] =>
  file.bare
    ? []
    : [
        { label: "Öffnen", icon: "external-link", onClick: () => did(`open:${file.name}`) },
        { label: "Herunterladen", icon: "download", onClick: () => did(`download:${file.id}`) },
        "separator",
        {
          label: "Umbenennen",
          icon: "pencil",
          keys: "F2",
          key: "F2",
          disabled: file.locked,
          onClick: () => (file.id === "aufmass" ? Promise.reject(new Error("gesperrt")) : did(`rename:${file.id}`)),
        },
        { label: "Duplizieren", icon: "copy", onClick: () => did(`duplicate:${file.id}`) },
        {
          label: "In den Papierkorb",
          icon: "trash",
          danger: true,
          keys: "Entf",
          key: "Delete",
          onClick: () => {
            did(`trash:${file.id}`);
            return new Promise<void>((done) => trashing.push(done));
          },
        },
      ];

const root = document.getElementById("root");
if (!root) throw new Error("table-deeds: #root is missing");
render(() => {
  const [details, setDetails] = createSignal<File>();
  const screen = () => (
    <Workspace>
      <Pane label="Küche Lindqvist">
        <Input label="Notiz" />
        <Table
          label="Dateien"
          rows={files()}
          rowKey={(file) => file.id}
          virtual={virtual ? { restoreKey: "table-deeds" } : undefined}
          open={plain ? undefined : (file) => ({ href: `#open=${file.id}` })}
          columns={[
            {
              title: "Name",
              rest: true,
              width: { min: 200, default: 320 },
              mark: marks ? () => ({ icon: "file" }) : undefined,
              cell: (file) => file.name,
            },
            { title: "Größe", width: { fixed: 100 }, align: "end", cell: (file) => file.size },
            ...(inner
              ? [
                  {
                    title: "Umbenennen",
                    width: { fixed: 220 },
                    cell: (file: File) => (file.id === "angebot" ? <input aria-label="Neuer Name" value={file.name} /> : ""),
                  },
                  {
                    title: "Info",
                    width: { fixed: 120 },
                    cell: (file: File) => <Button onClick={() => setDetails(file)}>Details</Button>,
                  },
                ]
              : []),
            ...(nested ? [{ title: "Inhalt", width: { fixed: 260 }, cell: (file: File) => (file.id === "fotos" ? <Inside /> : "") }] : []),
          ]}
          menu={search.has("nomenu") ? undefined : menu}
          phone={(file) => ({ lines: [file.name, file.size || "Ordner"] })}
          paging={
            search.has("paged")
              ? { hasMore, loadingMore: () => false, error: () => null, loadMore: () => new Promise<void>((done) => (arrive = done)) }
              : undefined
          }
          {...(tree
            ? {
                tree: {
                  expanded: expanded(),
                  onExpandedChange: setExpanded,
                  children: (file: File) => file.children,
                  branch: (file: File) => Boolean(file.children),
                },
              }
            : {})}
        />
        <Dialog
          title={details()?.name ?? ""}
          open={details() !== undefined}
          onOpenChange={(open) => !open && setDetails()}
          foot={<Button onClick={() => setDetails()}>Fertig</Button>}
        >
          <Button>Vorschau</Button>
        </Dialog>
      </Pane>
    </Workspace>
  );
  return scope ? (
    <div class="k2-ui" data-scope="" data-theme="dark" style={{ "--k2-app": "#0f766e", display: "contents" }}>
      <Show when={mounted()}>{screen()}</Show>
    </div>
  ) : (
    <Show when={mounted()}>{screen()}</Show>
  );
}, root);
window.__k2Mounted = true;
