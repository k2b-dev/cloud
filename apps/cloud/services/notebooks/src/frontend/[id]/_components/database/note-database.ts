import { isolateHistory } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import type { LiveBlock } from "@k2b/editor/markdown";
import { parseDataScalar } from "@k2b/editor/markdown/lib/data-scalar";
import { writtenValue } from "@k2b/editor/markdown/lib/property-block";
import { type DateContext, dates } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { toast } from "@k2b/ui";
import { createSignal } from "solid-js";
import { apiClient } from "@/api/client";
import {
  changeColumns,
  DATABASE_ROWS_MAX,
  type DatabasePage,
  type DatabaseRow,
  databaseBlocks,
  shownColumns,
} from "../../../../lib/database-block";
import {
  cellValue,
  DATABASE_ROW_HEIGHT,
  databaseHeight,
  databaseHtml,
  emptyHtml,
  gapHtml,
  restWidth,
  rowHtml,
  TITLE_COLUMN,
} from "../../../../lib/database-html";
import { databaseMessages } from "../../../../lib/database-messages";
import { type NoteProperty, propertyInput, writtenInput } from "../../../../lib/note-properties";
import { NOTE_TITLE_MAX_LENGTH } from "../../../../lib/note-title";
import { buildNoteUrl } from "../../../params";
import { readErrorMessage } from "../settings/utils";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../sidebar/workspace-events";

/** A cell, by the note of its row and the key of its column. */
type Spot = { note: string; key: string };
export type DatabasePanel =
  | { kind: "help"; element: HTMLElement }
  | { kind: "add"; element: HTMLElement; at: number }
  | { kind: "column"; element: HTMLElement; column: NoteProperty }
  | { kind: "row"; element: HTMLElement; note: string }
  | { kind: "date"; element: HTMLElement; spot: Spot; column: NoteProperty; value: string; day?: string };
/** One step of undo. False: nothing of it is left to take back, and the step before it is next. */
type Step = { undo: () => boolean; redo: () => boolean };

type Options = {
  notebookId: string;
  noteId: string;
  locale: () => string;
  dateConfig: DateContext;
  /** The person can change the notes of this notebook here and now. */
  writable: () => boolean;
  addStep: (step: Step) => void;
  history: (direction: "undo" | "redo") => void;
  /** Tab leaves the table instead of going to the next cell. */
  tabMovesFocus: () => boolean;
  /** Words in an open cell, or a change on its way: leaving the note asks about them. */
  onUnsent: (unsent: boolean) => void;
};

/** Rows are asked for in parts of this size, those in view first. */
const PART = 200;
/** Up to this many rows all are drawn; beyond it, those in view and some around them. */
const DRAW_ALL = 100;
const AROUND = 20;
/** Changes that come together, such as an import, are asked for once. */
const REFRESH_MS = 150;

type Part = { rows: DatabaseRow[]; stale: boolean };
type Edit = { column: NoteProperty | null; before: string; row: DatabaseRow };
class Refused extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * The database in an open note. It lives as long as the editor, while the element of its block may come and go; it draws
 * with the same markup as the server (`lib/database-html.ts`). A value is changed in the note it belongs to, through the
 * server; a column is changed in the text of this note.
 */
export class NoteDatabase implements LiveBlock {
  private title = "";
  private properties: NoteProperty[] = [];
  private keys: string[] = [];
  private total: number | undefined;
  private parts = new Map<number, Part>();
  private loading = new Map<number, Promise<void>>();
  private failed = false;
  /** What is on its way to the server, over what the rows say. */
  private pending = new Map<string, { written: string; count: number }>();
  /** Changes of one note go one after the other. */
  private queues = new Map<string, Promise<unknown>>();
  /** When a row was last answered by a change; an older list does not replace it. */
  private answered = new Map<string, number>();
  private clock = 0;
  /** A note that redo made again stands for the one that undo took back. */
  private again = new Map<string, string>();

  private host: HTMLElement | undefined;
  private root: HTMLElement | undefined;
  private view: EditorView | undefined;
  private field: HTMLTextAreaElement | undefined;
  private spot: Spot | undefined;
  private edit: Edit | undefined;
  private early: Spot | undefined;
  /** A chosen cell of a date that is pressed again: its calendar opens with the click, as the other panels do. */
  private pressed: Spot | undefined;
  private creating = false;
  private drawn = new Map<HTMLElement, string>();
  private head = "";
  private reach: { from: number; to: number } | undefined;
  private frame = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waiting: (() => void)[] = [];

  private panelSignal = createSignal<DatabasePanel>();
  readonly panel = this.panelSignal[0];

  constructor(private options: Options) {}

  private get t() {
    return databaseMessages.resolve([this.options.locale()]).t;
  }
  get allProperties(): readonly NoteProperty[] {
    return this.properties;
  }
  /** The properties that are no column yet. */
  get free(): NoteProperty[] {
    return this.properties.filter(({ key }) => !this.keys.includes(key));
  }
  private get columns(): NoteProperty[] {
    return shownColumns(this.keys, this.properties);
  }
  private get writable() {
    return this.options.writable();
  }

  // ── The block in the text ──

  height() {
    return this.total === undefined ? undefined : databaseHeight(this.total, this.writable);
  }

  connect(content: HTMLElement, source: string, view: EditorView) {
    this.view = view;
    this.keys = databaseBlocks(source)[0]?.columns ?? [];
    this.drawn.clear();
    this.head = "";
    // What the server drew stays, and takes its rows when they are here.
    this.root = content.querySelector<HTMLElement>(".nb-db") ?? undefined;
    const end = new AbortController();
    const { signal } = end;
    const host = content;
    this.host = host;
    host.addEventListener("mousedown", this.onPress, { signal });
    host.addEventListener("click", this.onClick, { signal });
    host.addEventListener("scroll", this.onSideways, { signal, capture: true });
    document.addEventListener("scroll", this.onScroll, { signal, capture: true, passive: true });
    window.addEventListener("resize", this.onScroll, { signal });
    window.addEventListener(WORKSPACE_EVENT, this.onWorkspace, { signal });
    for (const part of this.parts.values()) part.stale = true;
    if (this.total !== undefined) this.draw();
    void this.load(0);
    return () => {
      end.abort();
      this.finish(true);
      this.choose(undefined);
      this.close();
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      clearTimeout(this.timer);
      this.field?.remove();
      this.field = undefined;
      this.root = undefined;
      this.host = undefined;
      this.view = undefined;
    };
  }

  changed(source: string) {
    const keys = databaseBlocks(source)[0]?.columns ?? [];
    if (keys.join() === this.keys.join()) return;
    this.keys = keys;
    // The editor is in the middle of its own change; positions are read after it.
    queueMicrotask(() => {
      if (this.spot && this.spot.key !== TITLE_COLUMN && !keys.includes(this.spot.key)) {
        this.finish(true);
        this.choose(undefined);
      }
      this.draw();
    });
  }

  /** Writes the columns into the block of this note, as one step for undo. */
  setColumns(keys: readonly string[]) {
    const { view } = this;
    const block = view && databaseBlocks(view.state.doc.toString())[0];
    if (!view || !block || !this.writable) return;
    if (view.state.readOnly) {
      // The note is still opening; its text takes the change in a moment.
      setTimeout(() => this.setColumns(keys), REFRESH_MS);
      return;
    }
    const change = changeColumns(view.state.sliceDoc(block.from, block.to), keys);
    view.dispatch({
      changes: { from: block.from + change.from, to: block.from + change.to, insert: change.insert },
      annotations: isolateHistory.of("full"),
      userEvent: "input.database",
    });
  }
  insertColumn(property: NoteProperty, at: number) {
    if (!this.properties.some(({ key }) => key === property.key)) this.properties = [...this.properties, property];
    const keys = this.keys.filter((key) => key !== property.key);
    const shown = this.columns.map(({ key }) => key);
    // `at` counts the columns that show; the block can also name one whose property is gone.
    const before = shown[at];
    keys.splice(before === undefined ? keys.length : keys.indexOf(before), 0, property.key);
    this.setColumns(keys);
  }
  moveColumn(key: string, by: -1 | 1) {
    const shown = this.columns.map((column) => column.key);
    const other = shown[shown.indexOf(key) + by];
    if (!other) return;
    this.setColumns(this.keys.map((each) => (each === key ? other : each === other ? key : each)));
  }
  removeColumn({ key, name }: NoteProperty) {
    this.setColumns(this.keys.filter((each) => each !== key));
    toast(this.t.columnRemoved({ name }), { title: this.t.columnRemovedTitle });
  }
  indexOfColumn(key: string) {
    return this.columns.findIndex((column) => column.key === key);
  }
  titleOf(note: string) {
    return this.find(note)?.title || this.t.untitled;
  }
  isLocked(note: string) {
    return this.find(note)?.locked ?? false;
  }
  get columnCount() {
    return this.columns.length;
  }

  // ── Rows ──

  private row(index: number): DatabaseRow | undefined {
    const row = this.parts.get(Math.floor(index / PART))?.rows[index % PART];
    return row && this.withPending(row);
  }
  private withPending(row: DatabaseRow): DatabaseRow {
    let shown = row;
    for (const [id, { written }] of this.pending) {
      if (!id.startsWith(`${row.id}/`)) continue;
      const key = id.slice(row.id.length + 1);
      shown =
        key === TITLE_COLUMN
          ? { ...shown, title: written }
          : {
              ...shown,
              values: [
                ...shown.values.filter((value) => value.key !== key),
                ...(written ? [{ key, value: parseDataScalar(written) ?? written }] : []),
              ],
            };
    }
    return shown;
  }
  private indexOf(note: string): number {
    for (const [part, { rows }] of this.parts) {
      const at = rows.findIndex(({ id }) => id === note);
      if (at >= 0) return part * PART + at;
    }
    return -1;
  }
  private find(note: string) {
    const index = this.indexOf(note);
    return index < 0 ? undefined : this.row(index);
  }
  private put(row: DatabaseRow) {
    this.answered.set(row.id, ++this.clock);
    const index = this.indexOf(row.id);
    if (index >= 0) this.parts.get(Math.floor(index / PART))!.rows[index % PART] = row;
  }

  private async ask(offset: number, limit: number): Promise<DatabasePage> {
    const response = await apiClient[":id"].notes[":noteId"].database.$get({
      param: { id: this.options.notebookId, noteId: this.options.noteId },
      query: { offset: String(offset), limit: String(Math.min(limit, DATABASE_ROWS_MAX)) },
    });
    if (!response.ok) throw new Error(await readErrorMessage(response, this.t.loadFailed));
    return response.json();
  }

  private load(part: number): Promise<void> {
    const running = this.loading.get(part);
    if (running) return running;
    const asked = ++this.clock;
    const before = this.parts.get(part);
    if (before) before.stale = false;
    const loading = this.ask(part * PART, PART)
      .then((page) => {
        this.failed = false;
        this.take(part, page, asked);
      })
      .catch(() => {
        // Rows that stand here stay; an empty table says what is missing.
        const now = this.parts.get(part);
        if (now) now.stale = true;
        if (this.total === undefined) this.failed = true;
        else if (!now)
          toast.error(this.t.loadFailed, {
            title: this.t.loadFailedTitle,
            action: { label: this.t.retry, onClick: () => void this.load(part) },
          });
      })
      .finally(() => {
        this.loading.delete(part);
        this.draw();
        for (const next of this.waiting.splice(0)) next();
      });
    this.loading.set(part, loading);
    return loading;
  }

  private take(part: number, page: DatabasePage, asked: number) {
    const rows = page.rows.map((row) => {
      const known = (this.answered.get(row.id) ?? 0) > asked ? this.parts.get(part)?.rows.find(({ id }) => id === row.id) : undefined;
      return known ?? row;
    });
    const before = this.parts.get(part)?.rows;
    const moves = !!before && (before.length !== rows.length || before.some(({ id }, index) => rows[index]!.id !== id));
    this.title = page.title;
    this.properties = page.properties;
    if (this.edit && moves) {
      // No row moves under somebody who types. Values still come in; the order does as soon as the cell is left.
      const next = new Map(rows.map((row) => [row.id, row]));
      this.parts.set(part, { rows: before.map((row) => next.get(row.id) ?? row), stale: true });
      return;
    }
    if (this.total !== page.total) for (const [other, known] of this.parts) if (other !== part) known.stale = true;
    this.total = page.total;
    this.parts.set(part, { rows, stale: false });
    for (const other of this.parts.keys()) if (other * PART >= Math.max(1, page.total)) this.parts.delete(other);
  }

  private onWorkspace = (raw: Event) => {
    const { event, cover } = (raw as CustomEvent<WorkspaceEventDetail>).detail;
    if (event.notebookId !== this.options.notebookId) return;
    if (event.type === "note.comments.changed" || event.type === "note.favorite.changed") return;
    for (const part of this.parts.values()) part.stale = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), REFRESH_MS);
    cover(Promise.resolve());
  };
  /** Asks again for what is in view. A list that is on its way may be older than the event, so it is asked for after it. */
  private async refresh() {
    await Promise.all(this.loading.values());
    for (const part of this.partsInView()) await this.load(part);
  }
  private partsInView(): number[] {
    const { from, to } = this.window();
    const parts = [];
    for (let part = Math.floor(from / PART); part <= Math.floor(Math.max(from, to - 1) / PART); part++) parts.push(part);
    return parts;
  }

  // ── Drawing ──

  private body() {
    return this.root?.querySelector("tbody") ?? undefined;
  }
  private scroller() {
    return this.root?.querySelector<HTMLElement>(".nb-db-scroll") ?? undefined;
  }
  /** The rows to draw: those in view, and some around them. */
  private window(): { from: number; to: number } {
    const total = this.total ?? 0;
    if (total <= DRAW_ALL) return { from: 0, to: total };
    if (this.reach) return this.reach;
    const top = this.body()?.getBoundingClientRect().top ?? 0;
    const first = Math.floor(-top / DATABASE_ROW_HEIGHT);
    const count = Math.ceil(window.innerHeight / DATABASE_ROW_HEIGHT);
    const from = Math.min(total, Math.max(0, first - AROUND));
    return { from, to: Math.max(from, Math.min(total, first + count + AROUND)) };
  }
  private later() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }
  private onScroll = (event: Event) => {
    if ((this.total ?? 0) > DRAW_ALL && event.target !== this.scroller()) this.later();
  };
  private onSideways = (event: Event) => {
    const scroller = this.scroller();
    if (event.target !== scroller || !scroller) return;
    scroller.toggleAttribute("data-scrolled", scroller.scrollLeft > 0);
    if (this.spot?.key === TITLE_COLUMN) this.place();
  };

  private draw() {
    const { host } = this;
    if (!host) return;
    if (this.total === undefined) {
      if (!this.failed) return;
      if (this.root?.isConnected) {
        // The first rows stand here as the server drew them.
        this.failed = false;
        toast.error(this.t.loadFailed, {
          title: this.t.loadFailedTitle,
          action: { label: this.t.retry, onClick: () => void this.load(0) },
        });
        return;
      }
      const failure = document.createElement("div");
      failure.className = "nb-db-failed";
      failure.setAttribute("role", "alert");
      const words = document.createElement("p");
      words.textContent = this.t.loadFailed;
      const again = document.createElement("button");
      again.type = "button";
      again.textContent = this.t.retry;
      again.addEventListener("click", () => {
        again.disabled = true;
        void this.load(0);
      });
      failure.append(words, again);
      host.replaceChildren(failure);
      this.view?.requestMeasure();
      return;
    }
    const { columns, writable, total } = this;
    const locale = this.options.locale();
    const frame = { title: this.title, columns, total, locale, writable };
    const head = JSON.stringify([this.title, columns, writable, locale]);
    const noteHref = (id: string) => buildNoteUrl(this.options.notebookId, id, writable ? "write" : "readonly");
    if (!this.root?.isConnected || head !== this.head) {
      const scrolled = this.scroller()?.scrollLeft ?? 0;
      const made = document.createElement("div");
      made.innerHTML = databaseHtml(frame, [], noteHref);
      const next = made.firstElementChild as HTMLElement;
      if (this.root?.isConnected) {
        // Only the line above and the head change, so the field of an open cell keeps its words and its focus.
        for (const part of [".nb-db-bar", "colgroup", "thead"]) this.root.querySelector(part)?.replaceWith(next.querySelector(part)!);
        this.root.querySelector<HTMLElement>(".nb-db-grid")!.style.cssText = `--nb-db-rest:${restWidth(columns)}px`;
        this.root.toggleAttribute("data-writable", writable);
        for (const part of [".nb-db-plus", ".nb-db-add"]) {
          const [old, fresh] = [this.root.querySelector(part), next.querySelector(part)];
          if (old && !fresh) old.remove();
          else if (!old && fresh)
            this.root
              .querySelector(part === ".nb-db-plus" ? ".nb-db-grid" : ".nb-db-scroll")!
              [part === ".nb-db-plus" ? "append" : "after"](fresh);
        }
      } else {
        host.replaceChildren(next);
        this.root = next;
        this.addField();
      }
      this.drawn.clear();
      this.head = head;
      if (scrolled) this.scroller()!.scrollLeft = scrolled;
    }
    const root = this.root!;
    if (!writable && this.field) {
      this.finish(true);
      this.choose(undefined);
      this.field.remove();
      this.field = undefined;
    } else if (writable && !this.field) this.addField();
    const height = String(databaseHeight(total, writable));
    const resized = root.dataset.height !== height;
    root.dataset.height = height;
    root.querySelector("table")!.setAttribute("aria-rowcount", String(total + 1));
    this.drawRows(noteHref);
    if (resized) this.view?.requestMeasure();
    this.mark();
    const { early } = this;
    this.early = undefined;
    if (early && !this.spot) this.choose(early);
  }
  /** The person may write here now, or no more. */
  update() {
    this.draw();
  }

  private drawRows(noteHref: (id: string) => string) {
    const body = this.body()!;
    const total = this.total!;
    const columns = this.columns;
    const options = { columns, locale: this.options.locale(), writable: this.writable, noteHref };
    const { from, to } = this.window();
    const standing = new Map([...body.children].map((row) => [(row as HTMLElement).dataset.note ?? "", row as HTMLElement]));
    const made = (html: string) => {
      const box = document.createElement("tbody");
      box.innerHTML = html;
      return box.firstElementChild as HTMLElement;
    };
    const next: HTMLElement[] = [];
    if (total === 0) next.push(made(emptyHtml(options)));
    if (from > 0) next.push(made(gapHtml(from, columns.length)));
    for (let index = from; index < to; index++) {
      const row = this.row(index);
      if (!row) {
        next.push(made(gapHtml(1, columns.length)));
        continue;
      }
      const html = rowHtml(row, options);
      let element = standing.get(row.id);
      if (!element) {
        element = document.createElement("tr");
        element.dataset.note = row.id;
        element.setAttribute("role", "row");
      }
      if (this.drawn.get(element) !== html) {
        // Only the cells that changed are new, so a press that began in another one still counts.
        const fresh = made(`<tr>${html}</tr>`);
        const cells = [...fresh.children];
        if (element.children.length !== cells.length) element.replaceChildren(...cells);
        else
          for (const [at, cell] of cells.entries())
            if (cell.outerHTML !== this.plain(element.children[at]!)) element.children[at]!.replaceWith(cell);
        this.drawn.set(element, html);
      }
      element.setAttribute("aria-rowindex", String(index + 2));
      next.push(element);
    }
    if (to < total) next.push(made(gapHtml(total - to, columns.length)));
    const keep = new Set<Element>(next);
    for (const element of [...body.children]) if (!keep.has(element)) element.remove();
    for (const [at, element] of next.entries()) if (body.children[at] !== element) body.insertBefore(element, body.children[at] ?? null);
    for (const element of this.drawn.keys()) if (!element.isConnected) this.drawn.delete(element);
    for (const part of this.partsInView()) {
      const known = this.parts.get(part);
      if ((!known || (known.stale && !this.edit)) && !this.loading.has(part) && part * PART < total) void this.load(part);
    }
  }
  /** A cell as it was drawn, without the mark of the chosen one. */
  private plain(cell: Element): string {
    if (!cell.hasAttribute("data-cur")) return cell.outerHTML;
    const copy = cell.cloneNode(true) as Element;
    for (const name of ["data-cur", "aria-selected"]) copy.removeAttribute(name);
    return copy.outerHTML;
  }

  // ── The chosen cell ──

  private cell(spot = this.spot): HTMLElement | undefined {
    if (!spot) return undefined;
    return (
      this.body()?.querySelector<HTMLElement>(`[data-note="${CSS.escape(spot.note)}"] > [data-k="${CSS.escape(spot.key)}"]`) ?? undefined
    );
  }
  private addField() {
    if (!this.writable || !this.root) return;
    const field = document.createElement("textarea");
    field.className = "nb-db-field";
    field.rows = 1;
    field.spellcheck = false;
    field.setAttribute("aria-label", this.t.title);
    field.addEventListener("keydown", this.onKey);
    field.addEventListener("input", this.onInput);
    field.addEventListener("focus", () => {
      // By the keyboard: the first cell, as in a table of the text.
      if (this.spot) return;
      const first = this.row(0);
      if (first) this.choose({ note: first.id, key: TITLE_COLUMN });
    });
    field.addEventListener("blur", () =>
      setTimeout(() => {
        // Another window takes the focus too, and then the field is still the active one.
        if (this.field !== field || document.activeElement === field || this.panel()) return;
        this.finish(true);
        this.choose(undefined);
      }),
    );
    field.addEventListener("copy", this.onCopy);
    field.addEventListener("cut", this.onCopy);
    this.field = field;
    this.root.querySelector(".nb-db-grid")!.append(field);
  }
  private mark() {
    const cell = this.cell();
    for (const old of this.root?.querySelectorAll("[data-cur]") ?? [])
      if (old !== cell) {
        old.removeAttribute("data-cur");
        old.removeAttribute("aria-selected");
      }
    cell?.setAttribute("data-cur", "");
    cell?.setAttribute("aria-selected", "true");
    this.place();
  }
  /** Puts the field over its cell. */
  private place() {
    const { field } = this;
    const cell = this.cell();
    if (!field) return;
    field.toggleAttribute("data-open", !!this.edit);
    field.toggleAttribute("data-title", this.spot?.key === TITLE_COLUMN);
    if (!cell) return;
    field.toggleAttribute("data-num", cell.hasAttribute("data-num"));
    const grid = field.parentElement!.getBoundingClientRect();
    const box = cell.getBoundingClientRect();
    field.style.left = `${box.left - grid.left - 1}px`;
    field.style.top = `${box.top - grid.top - 1}px`;
    field.style.width = `${box.width + 1}px`;
    if (!this.edit) field.style.height = "";
    else {
      field.style.height = "0px";
      field.style.height = `${Math.max(DATABASE_ROW_HEIGHT + 1, field.scrollHeight + 4)}px`;
    }
  }
  private choose(spot: Spot | undefined) {
    this.spot = spot;
    const { field } = this;
    if (!spot) {
      if (field) field.value = "";
      this.mark();
      return;
    }
    const index = this.indexOf(spot.note);
    if (index < 0) return;
    const { from, to } = this.window();
    if (index < from || index >= to) {
      // Draws the rows around it first; its place is known from the height of a row.
      const count = Math.ceil(window.innerHeight / DATABASE_ROW_HEIGHT);
      this.reach = { from: Math.max(0, index - count), to: Math.min(this.total!, index + count) };
      this.draw();
    }
    this.mark();
    this.cell()?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (this.reach) {
      this.reach = undefined;
      this.later();
    }
    if (!field) return;
    field.value = "";
    const row = this.row(index)!;
    const column = this.columns.find(({ key }) => key === spot.key);
    field.setAttribute(
      "aria-label",
      this.t.cell({
        column: column?.name ?? this.t.title,
        note: row.title || this.t.untitled,
        value: column ? (cellValue(row, column, this.options.locale())?.text ?? "") : row.title,
      }),
    );
    // A tap only chooses; the keyboard of a phone comes with the second one.
    field.inputMode = matchMedia("(any-pointer: coarse)").matches ? "none" : "text";
    field.readOnly = row.locked;
    if (document.activeElement !== field) field.focus({ preventScroll: true });
  }
  /** Chooses by place; rows that are not here yet are asked for first. */
  private async go(index: number, key: string) {
    const from = this.spot;
    if (!this.row(index)) {
      await this.load(Math.floor(index / PART));
      if (this.spot !== from) return;
    }
    const row = this.row(index);
    if (row) this.choose({ note: row.id, key });
  }
  private order() {
    return [TITLE_COLUMN, ...this.columns.map(({ key }) => key)];
  }
  /** Back to the text, before the table or after it. */
  private leave(after: boolean) {
    const { view } = this;
    const block = view && databaseBlocks(view.state.doc.toString())[0];
    if (!view || !block) return;
    this.choose(undefined);
    const { doc } = view.state;
    const at = after ? Math.min(doc.length, block.to + 1) : Math.max(0, block.from - 1);
    view.focus();
    view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "nearest" }) });
  }

  // ── Changing a cell ──

  private context() {
    return { locale: this.options.locale(), today: dates.formatDateKey(new Date(), this.options.dateConfig) };
  }
  private inputOf(row: DatabaseRow, column: NoteProperty | null): string {
    if (!column) return row.title;
    const value = cellValue(row, column, this.options.locale());
    return value ? propertyInput(value, this.options.locale()) : "";
  }
  private writtenOf(row: DatabaseRow, key: string): string {
    if (key === TITLE_COLUMN) return row.title;
    const value = row.values.find((each) => each.key === key)?.value;
    return value === undefined ? "" : writtenValue(value);
  }

  /** Begins to write in the chosen cell. `over`: what was typed replaces the value. */
  private begin(over: boolean): boolean {
    const { spot, field } = this;
    const row = spot && this.find(spot.note);
    if (!spot || !row || !field || row.locked) return false;
    const column = this.columns.find(({ key }) => key === spot.key) ?? null;
    const before = this.inputOf(row, column);
    this.edit = { column, before, row };
    const phone = field.inputMode === "none";
    field.inputMode = column && column.kind !== "text" && column.kind !== "date" ? "decimal" : "text";
    if (!over) {
      field.value = before;
      // The keyboard of a phone opens only for a field that takes the focus.
      if (phone) field.blur();
      field.focus({ preventScroll: true });
      if (spot.key === TITLE_COLUMN) field.select();
      else field.setSelectionRange(before.length, before.length);
    }
    this.tell();
    this.place();
    return true;
  }
  /** Ends the field and sends what it holds. */
  private finish(save: boolean) {
    const { edit, spot, field } = this;
    if (!edit || !spot || !field) return;
    this.edit = undefined;
    const typed = field.value;
    field.value = "";
    if (save && typed !== edit.before) {
      if (edit.column) this.write(edit.row.id, edit.column, writtenInput(edit.column.kind, typed, this.context()));
      else {
        const title = typed.replace(/\s+/g, " ").trim();
        if (title && title !== edit.row.title) this.change(edit.row.id, TITLE_COLUMN, title);
      }
    }
    this.tell();
    this.draw();
  }
  private tell() {
    this.options.onUnsent((!!this.edit && this.field?.value !== this.edit.before) || this.pending.size > 0);
  }
  private open() {
    const { spot } = this;
    const row = spot && this.find(spot.note);
    const cell = this.cell();
    if (!spot || !row || !cell || row.locked) return;
    const column = this.columns.find(({ key }) => key === spot.key);
    const value = column && cellValue(row, column, this.options.locale());
    if (column?.kind === "checkbox" && !value?.unfit) this.write(row.id, column, value?.value === true ? "false" : "true");
    else if (column?.kind === "date")
      this.show({
        kind: "date",
        element: cell,
        spot,
        column,
        value: this.inputOf(row, column),
        day: value && !value.unfit ? String(value.value) : undefined,
      });
    else this.begin(false);
  }
  pickDate(panel: Extract<DatabasePanel, { kind: "date" }>, written: string) {
    this.write(panel.spot.note, panel.column, written);
  }
  dateWritten(typed: string) {
    return writtenInput("date", typed, this.context());
  }

  private write(note: string, column: NoteProperty, written: string) {
    const row = this.find(note);
    if (row && this.writtenOf(row, column.key) !== written) this.change(note, column.key, written);
  }

  /** Changes one cell, as one step for undo. */
  private change(note: string, key: string, written: string) {
    const row = this.find(note);
    if (!row) return;
    const before = this.writtenOf(row, key);
    const sent = this.send(note, key, written);
    // What the note holds afterwards can read a little different from what was typed, such as `2.50` as `2.5`.
    const from = before;
    let to = key === TITLE_COLUMN || !written ? written : writtenValue(parseDataScalar(written) ?? written);
    void sent.then((answer) => {
      if (answer) to = this.writtenOf(answer, key);
    });
    const turn = (back: boolean) => () => {
      const id = this.current(note);
      const now = this.find(id);
      const [expected, next] = back ? [to, from] : [from, to];
      // A row outside the loaded ones is left to the server, which compares as well.
      if (now && this.writtenOf(now, key) !== expected) return false;
      if (key === TITLE_COLUMN && !next) return false;
      void this.send(id, key, next, expected);
      return true;
    };
    this.options.addStep({ undo: turn(true), redo: turn(false) });
  }
  private current(note: string): string {
    const next = this.again.get(note);
    return next ? this.current(next) : note;
  }

  /** Shows the new value at once and brings it into its note. Null: it did not arrive, and the old one shows again. */
  private async send(note: string, key: string, written: string, expected?: string): Promise<DatabaseRow | null> {
    const id = `${note}/${key}`;
    const waits = this.pending.get(id);
    this.pending.set(id, { written, count: (waits?.count ?? 0) + 1 });
    this.draw();
    const json =
      key === TITLE_COLUMN
        ? { title: written, ...(expected === undefined ? {} : { ifTitle: expected }) }
        : { property: key, written, ...(expected === undefined ? {} : { ifWritten: expected }) };
    const run = (this.queues.get(note) ?? Promise.resolve()).then(async () => {
      const response = await this.request(() =>
        apiClient[":id"].notes[":noteId"].database.rows[":rowId"].$patch({
          param: { id: this.options.notebookId, noteId: this.options.noteId, rowId: note },
          json,
        }),
      );
      if (!response.ok) throw new Refused(await readErrorMessage(response, this.t.noConnection), response.status);
      return response.json();
    });
    const settled = run.catch(() => {});
    this.queues.set(note, settled);
    this.tell();
    const arrived = () => {
      const now = this.pending.get(id)!;
      if (now.count === 1) this.pending.delete(id);
      else this.pending.set(id, { ...now, count: now.count - 1 });
      if (this.queues.get(note) === settled) this.queues.delete(note);
      this.tell();
    };
    try {
      const row = await run;
      arrived();
      this.put(row);
      this.draw();
      return row;
    } catch (error) {
      arrived();
      this.draw();
      const conflict = error instanceof Refused && error.status === 409 && expected !== undefined;
      toast.error(error instanceof Error ? error.message : this.t.noConnection, {
        title: key === TITLE_COLUMN ? this.t.renameFailed : this.t.changeFailed,
        ...(conflict
          ? {}
          : {
              action: {
                label: this.t.retry,
                onClick: () => {
                  if (expected === undefined) this.change(note, key, written);
                  else void this.send(note, key, written, expected);
                },
              },
            }),
      });
      if (error instanceof Refused && !this.edit) void this.refresh();
      return null;
    }
  }
  /** A request that got no answer says so in the words of the page. */
  private async request<T>(ask: () => Promise<T>): Promise<T> {
    try {
      return await ask();
    } catch {
      throw new Error(this.t.noConnection);
    }
  }

  // ── A new note ──

  async create() {
    // A second quick press is the same one.
    if (this.creating || !this.writable) return;
    this.finish(true);
    this.creating = true;
    this.busy(true);
    const made = await this.make();
    this.creating = false;
    this.busy(false);
    if (!made) return;
    let { id, hash } = made;
    this.options.addStep({
      undo: () => {
        void this.takeBack(id, hash);
        return true;
      },
      redo: () => {
        void this.make().then((next) => {
          if (!next) return;
          this.again.set(id, next.id);
          ({ id, hash } = next);
        });
        return true;
      },
    });
    this.choose({ note: id, key: TITLE_COLUMN });
    this.begin(false);
  }
  private busy(on: boolean) {
    for (const button of this.root?.querySelectorAll("[data-nb-db-new]") ?? [])
      if (on) button.setAttribute("aria-busy", "true");
      else button.removeAttribute("aria-busy");
  }
  private async make(): Promise<{ id: string; hash: string } | null> {
    try {
      const response = await this.request(() =>
        apiClient[":id"].notes[":noteId"].database.rows.$post({ param: { id: this.options.notebookId, noteId: this.options.noteId } }),
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, this.t.noConnection));
      const { row, hash } = await response.json();
      await Promise.all(this.loading.values());
      if (this.indexOf(row.id) < 0) {
        const total = this.total ?? 0;
        const part = Math.floor(total / PART);
        const known = this.parts.get(part);
        // The last rows may not be here yet; then the list with the new one is asked for.
        if (known ? known.rows.length === total % PART : total % PART === 0) {
          this.parts.set(part, { rows: [...(known?.rows ?? []), row], stale: true });
          this.total = total + 1;
        } else {
          this.total = total + 1;
          await this.load(part);
        }
      }
      this.answered.set(row.id, ++this.clock);
      this.draw();
      return { id: row.id, hash };
    } catch (error) {
      toast.error(error instanceof Error ? error.message : this.t.noConnection, {
        title: this.t.createFailed,
        action: { label: this.t.retry, onClick: () => void this.create() },
      });
      return null;
    }
  }
  private async takeBack(note: string, hash: string) {
    if (this.spot?.note === note) {
      this.finish(false);
      this.choose(undefined);
    }
    try {
      // The title that was typed into it is taken back first, and may still be on its way.
      await this.queues.get(note);
      const response = await this.request(() =>
        apiClient[":id"].notes[":noteId"].database.rows[":rowId"].$delete({
          param: { id: this.options.notebookId, noteId: this.options.noteId, rowId: note },
          query: { hash },
        }),
      );
      if (!response.ok && response.status !== 404) throw new Error(await readErrorMessage(response, this.t.noConnection));
      for (const part of this.parts.values()) part.stale = true;
      await this.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : this.t.noConnection, { title: this.t.takeBackFailed });
    }
  }

  // ── Panels ──

  show(panel: DatabasePanel) {
    this.finish(true);
    this.panelSignal[1](panel);
  }
  close() {
    this.panelSignal[1](undefined);
  }
  /** After a panel: the cell it belonged to, or the one that is chosen, has the focus again. */
  refocus() {
    if (!this.spot || this.panel()) return;
    const at = document.activeElement;
    // A press elsewhere closed the panel, such as one in the text: the focus stays where the person put it.
    if (at && at !== document.body && !this.root?.contains(at) && !at.closest('[role="dialog"]')) this.choose(undefined);
    else this.field?.focus({ preventScroll: true });
  }
  openNote(note: string) {
    this.finish(true);
    this.body()
      ?.querySelector<HTMLElement>(`[data-note="${CSS.escape(note)}"] .nb-db-link`)
      ?.click();
  }
  rename(note: string) {
    this.choose({ note, key: TITLE_COLUMN });
    this.begin(false);
  }

  // ── Presses and keys ──

  private onPress = (event: MouseEvent) => {
    this.pressed = undefined;
    if (event.button !== 0 || !(event.target instanceof Element) || !this.writable) return;
    const { target } = event;
    if (target === this.field || target.closest("a, button")) return;
    const cell = target.closest<HTMLElement>("tbody td[data-k]");
    const note = cell?.closest<HTMLElement>("tr")?.dataset.note;
    if (!cell || !note) return;
    event.preventDefault();
    const key = cell.dataset.k!;
    if (!this.field) {
      // The rows are on their way; the cell is chosen with them.
      this.early = { note, key };
      return;
    }
    const again = this.spot?.note === note && this.spot.key === key;
    if (again && this.edit) return;
    this.finish(true);
    if (!again) this.choose({ note, key });
    // A box turns with the first press, as in the rows under the title.
    if (again && this.columns.find((column) => column.key === key)?.kind === "date") this.pressed = { note, key };
    else if (again || target.closest(".nb-db-box")) this.open();
  };
  private onClick = (event: MouseEvent) => {
    const { pressed } = this;
    this.pressed = undefined;
    if (pressed && this.spot?.note === pressed.note && this.spot.key === pressed.key) return this.open();
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>("button") : null;
    if (!button) return;
    if (button.hasAttribute("data-nb-db-new")) void this.create();
    else if (button.classList.contains("nb-db-help")) this.show({ kind: "help", element: button });
    else if (button.classList.contains("nb-db-plus")) this.show({ kind: "add", element: button, at: this.columns.length });
    else if (button.classList.contains("nb-db-head")) {
      const column = this.columns.find(({ key }) => key === button.parentElement!.dataset.k);
      if (column) this.show({ kind: "column", element: button, column });
    } else if (button.classList.contains("nb-db-dots")) {
      const { note } = button.closest<HTMLElement>("tr")!.dataset;
      if (note) this.show({ kind: "row", element: button, note });
    }
  };
  addColumnAt(at: number) {
    const element = this.root?.querySelector<HTMLElement>(".nb-db-plus");
    if (element) this.show({ kind: "add", element, at });
  }

  private onInput = () => {
    const { field } = this;
    if (!field) return;
    // A value is one line; a pasted line break is a space.
    if (/[\r\n]/.test(field.value)) field.value = field.value.replace(/[\r\n]+/g, " ");
    if (!this.edit) {
      const column = this.columns.find(({ key }) => key === this.spot?.key);
      const row = this.spot && this.find(this.spot.note);
      const box = column?.kind === "checkbox" && !(row && cellValue(row, column, this.options.locale())?.unfit);
      if (!this.spot || !field.value.trim() || box || !this.begin(true)) {
        field.value = "";
        return;
      }
    }
    if (field.value.length > NOTE_TITLE_MAX_LENGTH && !this.edit!.column) field.value = field.value.slice(0, NOTE_TITLE_MAX_LENGTH);
    this.tell();
    this.place();
  };
  private onCopy = (event: ClipboardEvent) => {
    const { spot } = this;
    const row = spot && this.find(spot.note);
    if (this.edit || !spot || !row) return;
    event.preventDefault();
    const column = this.columns.find(({ key }) => key === spot.key) ?? null;
    event.clipboardData?.setData("text/plain", this.inputOf(row, column));
    if (event.type === "cut" && column && !row.locked) this.write(row.id, column, "");
  };

  private onKey = (event: KeyboardEvent) => {
    const { spot, field } = this;
    if (isComposingKey(event) || !spot || !field) return;
    const mod = event.ctrlKey || event.metaKey;
    const index = this.indexOf(spot.note);
    const order = this.order();
    const at = order.indexOf(spot.key);
    const last = (this.total ?? 1) - 1;
    const done = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const next = (by: 1 | -1) => {
      const place = index * order.length + at + by;
      if (place < 0) this.leave(false);
      else if (place >= (last + 1) * order.length) void this.create();
      else void this.go(Math.floor(place / order.length), order[place % order.length]!);
    };
    if (this.edit) {
      if (event.key === "Escape") {
        done();
        this.finish(false);
      } else if (event.key === "Enter" && !event.altKey) {
        done();
        this.finish(true);
        if (!mod && !event.shiftKey && index < last) void this.go(index + 1, spot.key);
        else if (!mod && event.shiftKey && index > 0) void this.go(index - 1, spot.key);
        else this.choose(spot);
      } else if (event.key === "Tab" && !this.options.tabMovesFocus()) {
        done();
        this.finish(true);
        next(event.shiftKey ? -1 : 1);
      }
      return;
    }
    const letter = event.key.toLowerCase();
    if (mod && !event.altKey && (letter === "z" || letter === "y")) {
      done();
      this.options.history(letter === "y" || event.shiftKey ? "redo" : "undo");
      return;
    }
    if (event.altKey) return;
    switch (event.key) {
      case "ArrowUp":
      case "ArrowDown": {
        done();
        const down = event.key === "ArrowDown";
        const to = mod ? (down ? last : 0) : index + (down ? 1 : -1);
        if (to < 0 || to > last) this.leave(down);
        else void this.go(to, spot.key);
        return;
      }
      case "ArrowLeft":
      case "ArrowRight": {
        done();
        const right = event.key === "ArrowRight";
        const key = mod ? order.at(right ? -1 : 0) : order[at + (right ? 1 : -1)];
        if (key) void this.go(index, key);
        return;
      }
      case "Home":
      case "End":
        done();
        void this.go(mod ? (event.key === "Home" ? 0 : last) : index, event.key === "Home" ? order[0]! : order.at(-1)!);
        return;
      case "PageUp":
      case "PageDown": {
        done();
        const page = Math.max(1, Math.floor(window.innerHeight / DATABASE_ROW_HEIGHT) - 4);
        void this.go(Math.min(last, Math.max(0, index + (event.key === "PageDown" ? page : -page))), spot.key);
        return;
      }
      case "Tab":
        if (this.options.tabMovesFocus()) return;
        done();
        next(event.shiftKey ? -1 : 1);
        return;
      case "Enter":
        done();
        if (mod) this.openNote(spot.note);
        else this.open();
        return;
      case "F2":
        done();
        this.open();
        return;
      case "Escape":
        done();
        this.leave(true);
        return;
      case "Delete":
      case "Backspace": {
        done();
        const column = this.columns.find(({ key }) => key === spot.key);
        if (column && !this.find(spot.note)?.locked) this.write(spot.note, column, "");
        return;
      }
      case " ": {
        const column = this.columns.find(({ key }) => key === spot.key);
        if (column?.kind !== "checkbox") return;
        done();
        this.open();
        return;
      }
    }
  };
}
