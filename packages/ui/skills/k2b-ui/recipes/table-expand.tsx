// Recipe: a table whose row unfolds in place. Articles with their stock; a row's chevron (or a press on the row) shows
// the stock per warehouse under it, one row at a time, and Escape folds it again. The row and the rows above it stay
// where they are. The open row is the app's: here a signal, in an app the address, so reload and back show the same.
import { Bar, Button, Chip, Facts, Pane, StatusRow, Table, Text, Workspace } from "@k2b/ui/v2";
import { createSignal } from "solid-js";

type Article = { number: string; name: string; stock: Record<string, number>; reserved: number; low: boolean };

// real, dense data: what a warehouse really holds, with places of their own per article
const articles: Article[] = [
  { number: "A-1031", name: "Eichenbohle 40 mm", stock: { Nord: 120, Süd: 48, Unterwegs: 12 }, reserved: 30, low: false },
  { number: "A-1034", name: "Leimholzplatte Buche", stock: { Nord: 36, Süd: 4 }, reserved: 20, low: false },
  { number: "A-1038", name: "Schrauben 4×40 (500)", stock: { Nord: 8 }, reserved: 6, low: true },
  { number: "A-1040", name: "Hartwachsöl farblos", stock: { Nord: 64, Süd: 22, Werkstatt: 3 }, reserved: 0, low: false },
  { number: "A-1042", name: "Möbelgriff Messing", stock: { Nord: 210, Süd: 95, Unterwegs: 40 }, reserved: 60, low: false },
  { number: "A-1045", name: "Topfscharnier 110°", stock: { Süd: 14 }, reserved: 12, low: true },
  { number: "A-1047", name: "Schleifpapier K120", stock: { Nord: 300, Werkstatt: 45 }, reserved: 0, low: false },
  { number: "A-1050", name: "Furnier Nussbaum", stock: { Nord: 18, Süd: 9 }, reserved: 4, low: false },
  { number: "A-1052", name: "Holzleim D3", stock: { Nord: 2 }, reserved: 2, low: true },
  { number: "A-1055", name: "Kantenband Eiche", stock: { Nord: 75, Süd: 60 }, reserved: 15, low: false },
  { number: "A-1058", name: "Dübel 8×40 (1000)", stock: { Nord: 12, Süd: 7, Werkstatt: 1 }, reserved: 0, low: false },
  { number: "A-1061", name: "Beschlag Schublade", stock: { Süd: 52 }, reserved: 26, low: false },
  { number: "A-1063", name: "Lasur Teak", stock: { Nord: 5, Süd: 1 }, reserved: 5, low: true },
  { number: "A-1066", name: "Tischlerplatte 19 mm", stock: { Nord: 22, Süd: 16, Unterwegs: 8 }, reserved: 10, low: false },
];

const total = (article: Article) => Object.values(article.stock).reduce((sum, count) => sum + count, 0);
const pieces = (count: number) => `${count.toLocaleString("de-DE")} Stück`;

type Props = { open?: string };

export default function ArticleStock(props: Props) {
  // the open row; an app keeps it in the address (`?artikel=A-1042`)
  const [open, setOpen] = createSignal(props.open === undefined ? "A-1042" : props.open || undefined);
  return (
    <Workspace head={<Bar start={<Text type="body">Artikel</Text>} />}>
      <Pane
        label="Artikel"
        status={
          <StatusRow
            lead={`${articles.length} Artikel`}
            facts={[{ value: articles.filter((article) => article.low).length, after: "nachzubestellen" }]}
          />
        }
      >
        <Table
          label="Artikel"
          rows={articles}
          rowKey={(row) => row.number}
          // a long article list is virtual; the open row's place is measured as it stands
          virtual={{ restoreKey: "artikel" }}
          expand={{
            open: open(),
            onOpenChange: setOpen,
            content: (row) => (
              <>
                <Facts
                  items={Object.entries(row.stock).map(([place, count]) => ({ label: `Lager ${place}`, value: pieces(count) }))}
                  total={{ label: "Gesamt", value: pieces(total(row)) }}
                />
                <Button variant="text" icon="arrows-exchange">
                  Umbuchen
                </Button>
              </>
            ),
          }}
          phone={(row) => ({ lines: [row.name, `${row.number} · ${pieces(total(row))}`] })}
          columns={[
            { title: "Artikel", width: { min: 180, default: 260 }, cell: (row) => row.name },
            { title: "Nummer", width: { min: 100, default: 120 }, cell: (row) => row.number, drop: true },
            { title: "Bestand", width: { min: 100, default: 120 }, align: "end", cell: (row) => pieces(total(row)) },
            { title: "Reserviert", width: { min: 100, default: 120 }, align: "end", cell: (row) => pieces(row.reserved), drop: true },
            {
              title: "Status",
              cell: (row) => (
                <Chip status={row.low ? "warn" : "neutral"} quiet>
                  {row.low ? "Nachbestellen" : "Auf Lager"}
                </Chip>
              ),
            },
          ]}
        />
      </Pane>
    </Workspace>
  );
}

// The states Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  closed: () => <ArticleStock open="" />,
  end: () => <ArticleStock open="A-1066" />,
};
