import { DECIMAL_MAX_SCALE } from "@k2b/stdlib";
import { type Accessor, batch, createComputed, createMemo, createSignal, onCleanup } from "solid-js";
import { unwrap } from "solid-js/store";
import { isCalendarDay } from "../inputs/date-picker";
import type { SelectProps } from "./controls";
import { sameValue } from "./draft";

/** Only a retry confirms that repeating the same write is safe. A rejection leaves the outcome unknown. */
export type TableSaveResult = void | { kind: "invalid" | "retry" | "conflict" | "blocked"; message: string };

type Field<T, V> = {
  value: (row: T) => V;
  readOnlyReason?: (row: T) => string | undefined;
  validate?: (value: V, row: T) => string | undefined;
  /** The row is a snapshot of the plain data at open. Check its revision and permissions at the write boundary. */
  save: (row: T, value: V, context: { signal: AbortSignal }) => Promise<TableSaveResult>;
};

export type TableEditor<T> =
  // Keep the discriminant on every branch. Without it TypeScript loses the contextual callback types
  // of existing number fields that omit nullable.
  | (Field<T, string> & { nullable?: never } & (
        | { input: "text" }
        | { input: "select"; options: SelectProps["options"] }
        | {
            input: "date";
            /** Clear writes an empty string instead of a calendar day. */
            clearable?: boolean;
          }
      ))
  | ({
      input: "number";
      unit?: string;
      /** Decimal places in a safe integer. With scale 2, value, validate and save all use whole cents. */
      scale?: number;
    } & ((Field<T, number> & { nullable?: false }) | (Field<T, number | null> & { nullable: true })));

type DraftOptions<T> = {
  /** Look up readable data independently of the visible window. Absence revokes access immediately. */
  row: (id: string) => T | undefined;
  editor: (id: string) => TableEditor<T> | undefined;
  /** A readable column can lose its editor. Absence of both means the column is no longer readable. */
  columnReason?: (id: string) => string | undefined;
  readOnlyReason?: (row: T) => string | undefined;
  locale: Accessor<string>;
  messages: Accessor<{
    invalidNumber: string;
    invalidScale: (args: { places: number }) => string;
    outOfRange: string;
    invalidDate: string;
    invalidOption: string;
    conflict: string;
    unknown: string;
  }>;
};

// Fail a malformed schema before the first row. Never pad a string to an unchecked field size.
export function checkTableScale(scale?: number) {
  if (scale !== undefined && (!Number.isInteger(scale) || scale < 0 || scale > DECIMAL_MAX_SCALE))
    throw new RangeError(`Table editor scale must be an integer from 0 to ${DECIMAL_MAX_SCALE}.`);
}

export function validTableNumber(value: number | null, scale?: number, nullable = false) {
  return value === null ? nullable : scale === undefined ? Number.isFinite(value) : Number.isSafeInteger(value);
}

// Keep one decimal convention for the lifetime of the draft. Never reinterpret a grouping mark as a decimal.
function tableNumbers(locale: string, scale?: number, nullable = false) {
  checkTableScale(scale);
  const format = new Intl.NumberFormat(locale, { useGrouping: false, maximumSignificantDigits: 21 });
  const digits = Array.from({ length: 10 }, (_, digit) => format.format(digit));
  const decimal = format.formatToParts(1.1).find((part) => part.type === "decimal")?.value ?? ".";
  const minus = format.format(-1).slice(0, -format.format(1).length);
  function display(value: number | null) {
    if (!validTableNumber(value, scale, nullable)) return;
    if (value === null) return "";
    if (!scale) return format.format(value);
    // Dividing by 10 ** scale loses a cent at the safe integer limit. Split the digits before localizing.
    const text = Math.abs(value)
      .toString()
      .padStart(scale + 1, "0");
    const whole = Number(text.slice(0, -scale));
    const fraction = text.slice(-scale).replace(/\d/g, (digit) => digits[Number(digit)]!);
    return format.format(value < 0 ? -whole : whole) + decimal + fraction;
  }
  function parse(raw: string) {
    let text = raw.trim();
    if (nullable && !text) return null;
    if (text.startsWith(minus)) text = `-${text.slice(minus.length)}`;
    const ascii = Array.from(text, (char) => {
      const digit = digits.indexOf(char);
      return digit < 0 ? char : String(digit);
    }).join("");
    const [whole = "", fraction, extra] = ascii.split(decimal);
    if (!/^[+-]?\d+$/.test(whole) || extra !== undefined || (fraction !== undefined && !/^\d+$/.test(fraction))) return;
    if (scale !== undefined) {
      if (fraction && fraction.length > scale) return "invalidScale";
      const integer = Number(whole + (fraction ?? "").padEnd(scale, "0"));
      return Number.isSafeInteger(integer) ? integer : "outOfRange";
    }
    const value = Number(fraction === undefined ? whole : `${whole}.${fraction}`);
    return Number.isFinite(value) ? value : undefined;
  }
  return { format: display, parse, scale, nullable };
}

type Session<T> = {
  cell: { rowId: string; columnId: string; initial: string };
  source: T;
  snapshot: T;
  input: TableEditor<T>["input"];
  number?: ReturnType<typeof tableNumbers>;
};

/** One local edit per table. The owner handles focus and decides when to leave or explicitly retry. */
export function createTableDraft<T>(options: DraftOptions<T>) {
  const [session, setSession] = createSignal<Session<T>>();
  const [raw, setRaw] = createSignal("");
  const [problem, setProblem] = createSignal<Exclude<TableSaveResult, void>>();
  const [request, setRequest] = createSignal<AbortController>();
  const busy = () => request() !== undefined;
  const readonly = () => problem()?.kind === "blocked" || problem()?.kind === "conflict";
  // Only a new read resolves an uncertain write. Local filters can remove and later return
  // the exact same object. Remember its identity without retaining any hidden row data.
  const uncertain = new WeakSet<object>();
  const scalars = new Map<string, T>();
  function requireRead(id: string, row: T) {
    if (row !== null && typeof row === "object") uncertain.add(row);
    else scalars.set(id, row);
  }
  function needsRead(id: string, row: T) {
    if (row !== null && typeof row === "object") return uncertain.has(row);
    if (scalars.has(id) && Object.is(scalars.get(id), row)) return true;
    scalars.delete(id);
    return false;
  }

  function stop(reason?: string) {
    const pending = request();
    const edit = session();
    // Aborting a client request does not roll back a write that reached the server.
    if (pending && edit) requireRead(edit.cell.rowId, edit.source);
    batch(() => {
      setRequest(undefined);
      if (reason !== undefined) {
        setProblem({ kind: "blocked", message: reason });
        return;
      }
      setSession(undefined);
      setRaw("");
      setProblem(undefined);
    });
    pending?.abort();
  }
  onCleanup(() => {
    stop();
    scalars.clear();
  });

  function check(edit: Session<T>) {
    const { rowId, columnId } = edit.cell;
    const row = options.row(rowId);
    const editor = options.editor(columnId);
    const column = !editor ? options.columnReason?.(columnId) : undefined;
    if (row === undefined || (!editor && column === undefined)) {
      stop();
      return;
    }
    if (readonly()) return;
    const reason = options.readOnlyReason?.(row) ?? column ?? editor?.readOnlyReason?.(row);
    if (reason !== undefined) {
      stop(reason);
      return;
    }
    // A successful write can publish its own replacement row before its promise resolves.
    const changedUnit =
      editor?.input === "number" && (edit.number?.scale !== editor.scale || edit.number?.nullable !== Boolean(editor.nullable));
    if (!busy() && (edit.input !== editor?.input || changedUnit || !sameValue(edit.snapshot, row))) {
      setProblem({ kind: "conflict", message: options.messages().conflict });
      return;
    }
    return editor;
  }

  createComputed(() => {
    const edit = session();
    if (edit) check(edit);
  });

  function open(rowId: string, columnId: string) {
    if (session()) return false;
    const row = options.row(rowId);
    const editor = options.editor(columnId);
    if (row === undefined || !editor || (options.readOnlyReason?.(row) ?? editor.readOnlyReason?.(row)) !== undefined) return false;
    const snapshot = structuredClone(unwrap(row));
    const value = editor.value(snapshot);
    const number = editor.input === "number" ? tableNumbers(options.locale(), editor.scale, editor.nullable) : undefined;
    const initial = typeof value === "string" ? value : number?.format(value);
    if (initial === undefined) return false;
    batch(() => {
      setSession({ cell: { rowId, columnId, initial }, source: row, snapshot, input: editor.input, number });
      setRaw(initial);
      if (needsRead(rowId, row)) setProblem({ kind: "blocked", message: options.messages().unknown });
    });
    return true;
  }

  function change(next: string) {
    if (!session() || busy() || readonly() || next === raw()) return;
    batch(() => {
      setRaw(next);
      setProblem(undefined);
    });
  }

  function dirty() {
    const edit = session();
    if (!edit || edit.cell.initial === raw()) return false;
    return !edit.number || edit.number.parse(raw()) !== edit.number.parse(edit.cell.initial);
  }

  function invalid(message: string) {
    setProblem({ kind: "invalid", message });
    return false;
  }

  async function save(): Promise<boolean> {
    const edit = session();
    if (!edit || busy()) return false;
    const editor = check(edit);
    if (!editor || problem()?.kind === "invalid") return false;
    if (!dirty()) {
      stop();
      return true;
    }
    if (editor.input === "number") {
      const value = edit.number?.parse(raw());
      if (value === "invalidScale") return invalid(options.messages().invalidScale({ places: editor.scale ?? 0 }));
      if (value === "outOfRange") return invalid(options.messages().outOfRange);
      if (value === undefined) return invalid(options.messages().invalidNumber);
      if (editor.nullable) return commit(edit, editor, value);
      return value === null ? invalid(options.messages().invalidNumber) : commit(edit, editor, value);
    }
    const value = raw();
    if (editor.input === "date" && !(editor.clearable && !value) && !isCalendarDay(value)) return invalid(options.messages().invalidDate);
    if (editor.input === "select") {
      const allowed = editor.options.some((option) =>
        typeof option === "string" ? option === value : !option.disabled && option.value === value,
      );
      if (!allowed) return invalid(options.messages().invalidOption);
    }
    return commit(edit, editor, value);
  }

  async function commit<V>(edit: Session<T>, editor: Field<T, V>, value: V) {
    const message = editor.validate?.(value, edit.snapshot);
    if (message !== undefined) return invalid(message);
    const controller = new AbortController();
    batch(() => {
      setProblem(undefined);
      setRequest(controller);
    });
    if (controller.signal.aborted) return false;
    let result: TableSaveResult;
    try {
      result = await editor.save(edit.snapshot, value, { signal: controller.signal });
    } catch {
      if (request() !== controller) return false;
      requireRead(edit.cell.rowId, edit.source);
      result = { kind: "blocked", message: options.messages().unknown };
    }
    if (request() !== controller) return false;
    if (result?.kind === "conflict") requireRead(edit.cell.rowId, edit.source);
    batch(() => {
      setRequest(undefined);
      if (result) setProblem(result);
      else stop();
    });
    return !result;
  }

  const current = () => {
    const edit = session();
    if (!edit || problem()?.kind !== "conflict") return;
    const row = options.row(edit.cell.rowId);
    return row !== undefined && !sameValue(edit.snapshot, row) ? row : undefined;
  };
  return {
    open,
    current,
    active: () => session()?.cell,
    raw,
    change,
    dirty,
    // Every visible edit button shares this decision. Only a change of state reaches the rows.
    canLeave: createMemo(() => !busy() && !problem() && !dirty()),
    problem,
    busy,
    readonly,
    save,
    discard: () => {
      if (!busy()) stop();
    },
  };
}
