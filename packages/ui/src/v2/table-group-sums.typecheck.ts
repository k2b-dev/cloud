import type { Column, TableGroup } from "./index";
import { createTableLayout, Table } from "./index";

type Doc = { id: string; total: string };
const rows: Doc[] = [];
const rowKey = (row: Doc) => row.id;
const head = () => "Open";

// The sums of a group know the columns that stand in the table, without a type argument.
Table({
  rows,
  rowKey,
  columns: [
    { id: "number", title: "Number", cell: (row) => row.id },
    { id: "receive", title: "We receive", cell: (row) => row.total },
    { title: "Note", cell: () => "" },
  ],
  group: (row) => ({ key: row.id, head, sums: { receive: "€12.00" } }),
});
Table({
  rows,
  rowKey,
  columns: [
    { id: "number", title: "Number", cell: (row) => row.id },
    { id: "receive", title: "We receive", cell: (row) => row.total },
  ],
  // @ts-expect-error no column has this id
  group: () => ({ key: "a", head, sums: { recieve: "€12.00" } }),
});

// Columns and groups that an application types on its own, and personal columns, take any id.
const columns: Column<Doc>[] = [{ id: "receive", title: "We receive", cell: (row) => row.total }];
const group = (row: Doc): TableGroup => ({ key: row.id, head, sums: { receive: () => row.total } });
Table({ rows, rowKey, columns, group });
Table<Doc>({ rows, rowKey, columns: [{ id: "receive", title: "We receive", cell: (row) => row.total }], group });
Table({
  rows,
  rowKey,
  columns: createTableLayout<Doc>({ columns: [{ id: "receive", title: "We receive", cell: (row) => row.total }] }),
  group,
});
// Without an id there is no sum, and a group without one is as before.
Table({ rows, rowKey, columns: [{ title: "Number", cell: (row) => row.id }], group: () => ({ key: "a", head, meta: "€12.00" }) });
// An own group with any ids fits columns with known ones.
Table({ rows, rowKey, columns: [{ id: "receive", title: "We receive", cell: (row) => row.total }], group });
