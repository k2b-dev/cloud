// Recipe: a table whose row unfolds in place. Articles with their stock; a row's chevron (or a press on the row) shows
// the stock per warehouse under it, one row at a time, and Escape folds it again. The row and the rows above it stay
// where they are. The open row is the app's: here a signal, in an app the address, so reload and back show the same.
import { Bar, Button, Chip, Facts, Pane, StatusRow, Table, Text, Workspace } from "@k2b/ui/v2";
import { createSignal } from "solid-js";

type Article = { number: string; name: string; stock: Record<string, number>; reserved: number; low: boolean };

// real, dense data: what a warehouse really holds, with places of their own per article
const articles: Article[] = [
  { number: "A-1031", name: "Oak plank 40 mm", stock: { North: 120, South: 48, "In transit": 12 }, reserved: 30, low: false },
  { number: "A-1034", name: "Beech laminated board", stock: { North: 36, South: 4 }, reserved: 20, low: false },
  { number: "A-1038", name: "Screws 4×40 (500)", stock: { North: 8 }, reserved: 6, low: true },
  { number: "A-1040", name: "Hardwax oil, clear", stock: { North: 64, South: 22, Workshop: 3 }, reserved: 0, low: false },
  { number: "A-1042", name: "Furniture handle, brass", stock: { North: 210, South: 95, "In transit": 40 }, reserved: 60, low: false },
  { number: "A-1045", name: "Concealed hinge 110°", stock: { South: 14 }, reserved: 12, low: true },
  { number: "A-1047", name: "Sandpaper P120", stock: { North: 300, Workshop: 45 }, reserved: 0, low: false },
  { number: "A-1050", name: "Walnut veneer", stock: { North: 18, South: 9 }, reserved: 4, low: false },
  { number: "A-1052", name: "Wood glue D3", stock: { North: 2 }, reserved: 2, low: true },
  { number: "A-1055", name: "Oak edging tape", stock: { North: 75, South: 60 }, reserved: 15, low: false },
  { number: "A-1058", name: "Dowels 8×40 (1000)", stock: { North: 12, South: 7, Workshop: 1 }, reserved: 0, low: false },
  { number: "A-1061", name: "Drawer runner", stock: { South: 52 }, reserved: 26, low: false },
  { number: "A-1063", name: "Teak stain", stock: { North: 5, South: 1 }, reserved: 5, low: true },
  { number: "A-1066", name: "Blockboard 19 mm", stock: { North: 22, South: 16, "In transit": 8 }, reserved: 10, low: false },
];

const total = (article: Article) => Object.values(article.stock).reduce((sum, count) => sum + count, 0);
const pieces = (count: number) => `${count.toLocaleString("en-GB")} pcs`;

type Props = { open?: string };

export default function ArticleStock(props: Props) {
  // the open row; an app keeps it in the address (`?item=A-1042`)
  const [open, setOpen] = createSignal(props.open === undefined ? "A-1042" : props.open || undefined);
  return (
    <Workspace head={<Bar start={<Text type="body">Items</Text>} />}>
      <Pane
        label="Items"
        status={
          <StatusRow
            lead={`${articles.length} items`}
            facts={[{ value: articles.filter((article) => article.low).length, after: "to reorder" }]}
          />
        }
      >
        <Table
          label="Items"
          rows={articles}
          rowKey={(row) => row.number}
          // a long article list is virtual; the open row's place is measured as it stands
          virtual={{ restoreKey: "items" }}
          expand={{
            open: open(),
            onOpenChange: setOpen,
            content: (row) => (
              <>
                <Facts
                  items={Object.entries(row.stock).map(([place, count]) => ({ label: `Warehouse ${place}`, value: pieces(count) }))}
                  total={{ label: "Total", value: pieces(total(row)) }}
                />
                <Button variant="text" icon="arrows-exchange">
                  Transfer
                </Button>
              </>
            ),
          }}
          phone={(row) => ({ lines: [row.name, `${row.number} · ${pieces(total(row))}`] })}
          columns={[
            { title: "Items", width: { min: 180, default: 260 }, cell: (row) => row.name },
            { title: "Number", width: { min: 100, default: 120 }, cell: (row) => row.number, drop: true },
            { title: "Stock", width: { min: 100, default: 120 }, align: "end", cell: (row) => pieces(total(row)) },
            { title: "Reserved", width: { min: 100, default: 120 }, align: "end", cell: (row) => pieces(row.reserved), drop: true },
            {
              title: "Status",
              cell: (row) => (
                <Chip status={row.low ? "warn" : "neutral"} quiet>
                  {row.low ? "Reorder" : "In stock"}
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
