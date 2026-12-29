import { render } from "solid-js/web";
import { Bar, FileName, Menu, Pane, Table, Tiles, Workspace } from "../src/v2";

// File names in a table and in media tiles, a media tile with its deeds, and a head with a menu for the phone only.
// What was pressed lands on window.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __fileNamePressed?: string[];
  }
}

window.__fileNamePressed = [];
const press = (what: string) => () => window.__fileNamePressed?.push(what);
const long = "Protokoll der Begehung im Hinterhof mit allen Anmerkungen der Beteiligten und Fotos vom Vormittag bis zum Abend, Fassung 12";
const names = [
  `${long}.docx`,
  "تقرير-الاجتماع-السنوي-الطويل-جدا-مع-جميع-الملاحظات-والصور-والمرفقات-الإضافية.pdf",
  `${"👩‍👩‍👧‍👦".repeat(60)}.png`,
  long,
  "kurz.md",
  ".env",
  "a.md",
];

const root = document.getElementById("root");
if (!root) throw new Error("file-name: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Dateien">
        <Bar
          title="Dateien"
          end={<Menu phoneOnly icon="arrows-sort" label="Sortieren" items={[{ label: "Name", icon: "sort-ascending" }]} />}
        />
        <Table
          label="Liste"
          columns={[
            { title: "Name", rest: true, width: { min: 120, default: 200 }, cell: (name) => <FileName name={name} /> },
            { title: "Größe", align: "end", width: { min: 72, default: 100 }, cell: () => "12 KB" },
          ]}
          rows={names}
          rowKey={(name) => name}
          phone={(name) => ({ lines: [<FileName name={name} />, "12 KB"] })}
        />
        <Tiles
          variant="media"
          label="Kacheln"
          items={names.map((title) => ({
            title,
            fileName: true,
            icon: "file",
            meta: "12 KB",
            onOpen: press(`open ${title}`),
            menu: [
              { label: "Umbenennen", icon: "pencil", key: "F2", onClick: press(`rename ${title}`) },
              { label: "Herunterladen", icon: "download", onClick: press(`download ${title}`) },
            ],
          }))}
        />
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
