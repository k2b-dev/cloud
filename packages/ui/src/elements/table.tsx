import { createSignal, type JSX, onCleanup } from "solid-js";
import { Input } from "../v2/controls";
import { elementHost, german, locale } from "./host";

/** Enhance a single, complete HTML table in place. Keep links, focusable controls and row listeners intact. */
export function tableElement() {
  return class extends elementHost() {
    override view(): JSX.Element {
      const table = this.items.find((node): node is HTMLTableElement => node instanceof HTMLTableElement);
      const body = table?.tBodies[0],
        head = table?.tHead?.rows[0];
      if (
        !table ||
        !body ||
        !head ||
        table.tBodies.length !== 1 ||
        table.tHead?.rows.length !== 1 ||
        table.querySelector("[colspan],[rowspan]")
      )
        return this.source;
      const columns = Array.from(head.cells);
      const records = Array.from(body.rows);
      if (records.some((row) => row.cells.length !== columns.length)) return this.source;
      const de = german(this),
        lang = locale(this);
      const fold = (s: string) => s.toLocaleLowerCase(lang).normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ß", "ss");
      const compare = new Intl.Collator(lang, { numeric: true, sensitivity: "base" });
      const entries = records.map((row) => ({
        row,
        hidden: row.hidden,
        words: fold(Array.from(row.cells, (cell) => cell.textContent.trim()).join(" ")),
        keys: Array.from(row.cells, (cell, i) => {
          const value = cell.dataset.sort ?? cell.querySelector<HTMLTimeElement>("time[datetime]")?.dateTime ?? cell.textContent.trim();
          if (!value) return null;
          if (columns[i]?.dataset.type !== "number") return value;
          const n = Number(value);
          return Number.isFinite(n) ? n : null;
        }),
      }));
      const [count, setCount] = createSignal(entries.filter((r) => !r.hidden).length);
      const search = (q: string) => {
        const terms = fold(q).trim().split(/\s+/);
        for (const entry of entries) entry.row.hidden = entry.hidden || !terms.every((term) => entry.words.includes(term));
        setCount(entries.filter((r) => !r.row.hidden).length);
      };
      let column = -1,
        direction = 0;
      const sort = (i: number) => {
        direction = i !== column || !direction ? 1 : direction === 1 ? -1 : 0;
        column = i;
        for (const [index, th] of columns.entries()) {
          if (i === index && direction) th.setAttribute("aria-sort", direction === 1 ? "ascending" : "descending");
          else th.removeAttribute("aria-sort");
        }
        const ordered = direction
          ? [...entries].sort((a, b) => {
              const x = a.keys[i],
                y = b.keys[i];
              if (x == null || y == null) return Number(x == null) - Number(y == null);
              return direction * (typeof x === "number" && typeof y === "number" ? x - y : compare.compare(String(x), String(y)));
            })
          : entries;
        for (const entry of ordered) body.append(entry.row);
      };
      const styled = table.classList.contains("k2-table");
      table.classList.add("k2-table");
      onCleanup(() => {
        if (!styled) table.classList.remove("k2-table");
        for (const entry of entries) {
          entry.row.hidden = entry.hidden;
          body.append(entry.row);
        }
      });
      if (this.hasAttribute("sortable"))
        columns.forEach((th, i) => {
          if (th.dataset.sort === "off" || th.querySelector("button,a,input,select")) return;
          const previous = th.getAttribute("aria-sort");
          const button = document.createElement("button");
          button.type = "button";
          button.className = "k2-th-sort";
          button.append(...th.childNodes);
          button.onclick = () => sort(i);
          th.append(button);
          onCleanup(() => {
            button.replaceWith(...button.childNodes);
            if (previous) th.setAttribute("aria-sort", previous);
            else th.removeAttribute("aria-sort");
          });
        });
      const label = de ? "Tabelle durchsuchen" : "Search table";
      return (
        <>
          {this.hasAttribute("searchable") && (
            <div class="k2-inline">
              <Input type="search" label={this.label || label} icon="search" placeholder={de ? "Suchen …" : "Search …"} onInput={search} />
              <output>{count() ? `${count()} ${de ? "von" : "of"} ${records.length}` : de ? "Keine Treffer" : "No matches"}</output>
            </div>
          )}
          <div class="k2-scroll-x">{table}</div>
        </>
      );
    }
  };
}
