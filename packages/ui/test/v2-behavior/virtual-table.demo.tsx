import { createSignal } from "solid-js";
import { VirtualTableBody } from "../../src/v2/virtual-table-body";

// An app's own table of records with a group head before every thousand: the first page of 100, then the rest at once.
type Item = { id: string; n: number; group?: string };
const make = (from: number, to: number) => {
  const out: Item[] = [];
  for (let n = from; n < to; n++) {
    if (n % 1000 === 0) out.push({ id: `g${n / 1000}`, n, group: `Thousand ${n / 1000}` });
    // one key holds what an attribute has to escape
    out.push({ id: n === 7 ? 'r7 "&<$&' : `r${n}`, n });
  }
  return out;
};

// values far wider than their column, out of the first view: in the server's page and after it
const LONG = new Set([50, 5000]);

declare global {
  interface Window {
    /** Appends records until there are `to` of them, as a page that came after "More". */
    __append: (to: number) => void;
    /** Whether the app still reads the rows the list held before a reload (`loading`); set before mounting to start so. */
    __loading?: boolean;
    __setLoading: (loading: boolean) => void;
  }
}

export const Demo = () => {
  const [items, setItems] = createSignal(make(0, 100));
  const [loading, setLoading] = createSignal(typeof window !== "undefined" && window.__loading === true);
  if (typeof window !== "undefined") {
    window.__append = (to) => setItems((now) => [...now, ...make(now.filter((item) => !item.group).length, to)]);
    window.__setLoading = setLoading;
  }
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
          loading={loading()}
          row={(item) =>
            item().group ? (
              <tr class="vt-group">
                <td colSpan={2}>{item().group}</td>
              </tr>
            ) : (
              // records from the 40th on carry a mark, so a test can draw them taller than their estimate
              <tr data-late={item().n >= 40 ? "" : undefined}>
                {/* before the link a control out of the Tab sequence, after it one in an inert part: Tab passes both */}
                <td>
                  <button type="button" tabindex="-1">
                    Pick {item().n}
                  </button>
                  <a href={`#r${item().n}`}>Row {item().n}</a>
                </td>
                <td>
                  {LONG.has(item().n) ? `${item().n * 3} ${"and a value far wider than its column ".repeat(4)}` : item().n * 3}
                  <span inert>
                    <button type="button">Inert {item().n}</button>
                  </span>
                </td>
              </tr>
            )
          }
        />
        <tbody>
          <tr>
            <td colSpan={2}>
              <button type="button">More</button>
              <input aria-label="Note" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
};
