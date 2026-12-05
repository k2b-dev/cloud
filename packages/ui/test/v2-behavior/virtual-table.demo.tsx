import { createSignal } from "solid-js";
import { VirtualTableBody } from "../../src/v2/virtual-table-body";

// An app's own table of records with a group head before every thousand: the first page of 100, then the rest at once.
type Item = { id: string; n: number; group?: string };
const make = (from: number, to: number) => {
  const out: Item[] = [];
  for (let n = from; n < to; n++) {
    if (n % 1000 === 0) out.push({ id: `g${n / 1000}`, n, group: `Thousand ${n / 1000}` });
    out.push({ id: `r${n}`, n });
  }
  return out;
};

declare global {
  interface Window {
    /** Appends records until there are `to` of them, as a page that came after "More". */
    __append: (to: number) => void;
  }
}

export const Demo = () => {
  const [items, setItems] = createSignal(make(0, 100));
  if (typeof window !== "undefined")
    window.__append = (to) => setItems((now) => [...now, ...make(now.filter((item) => !item.group).length, to)]);
  return (
    <div class="vt-scroll">
      <table class="vt" aria-rowcount={-1}>
        <thead>
          <tr>
            <th>Name</th>
            <th>Amount</th>
          </tr>
        </thead>
        <VirtualTableBody
          items={items()}
          rowKey={(item) => item.id}
          columns={2}
          estimate={(item) => (item.group ? 34 : 44)}
          restoreKey="virtual-table-demo"
          row={(item) =>
            item().group ? (
              <tr class="vt-group">
                <td colSpan={2}>{item().group}</td>
              </tr>
            ) : (
              <tr>
                <td>
                  <a href={`#r${item().n}`}>Row {item().n}</a>
                </td>
                <td>{item().n * 3}</td>
              </tr>
            )
          }
        />
        <tbody>
          <tr>
            <td colSpan={2}>
              <button type="button">More</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
};
