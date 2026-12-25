import { type PickedPrincipal, PrincipalPicker } from "@k2b/cloud/access/v2";
import { publishPageContext } from "@k2b/cloud/browser/panel";
import type { Principal } from "@k2b/cloud/contracts";
import { navigate, refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { text } from "@k2b/stdlib";
import { showFileDialog } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import { MarkdownEditor } from "@k2b/ui";
import {
  Avatar,
  Button,
  Canvas,
  Check,
  Chip,
  createDraft,
  createTypedFields,
  DateTimeInput,
  Dialog,
  Digest,
  Field,
  Input,
  Lookup,
  Menu,
  Notice,
  Pane,
  Popover,
  type RecordFact,
  RecordHead,
  Select,
  Text,
  type TypedFieldHandle,
  UnsavedBar,
  useLocale,
} from "@k2b/ui/v2";
import { batch, createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";
import type { Row } from "../../../engine/base";
import type { Field as EngineField, ListField } from "../../../engine/model";
import { scaleOf } from "../../../engine/model";
import type { V2Person } from "../../../v2/people";
import type { V2RecordChange } from "../../../v2/record-views";
import { gridsPageContext } from "../../../v2/resource-context";
import GridsV2Frame from "../_frame/GridsV2Frame";
import type { BaseLink } from "../bases/api";
import { v2Messages } from "../messages";
import type { Base } from "../model";
import { parseNumberInput } from "../number-input";
import { GRIDS_ACCENT, v2Paths } from "../paths";
import {
  choiceColor,
  computed,
  dateText,
  fileName,
  labelOf,
  numberText,
  numeric,
  personIdsOf,
  personName,
  recordTitle,
  unitsOf,
  type ValueWords,
  type ViewTable,
  valueText,
} from "../record-values";
import { RecordsApiError, recordsApi } from "../records-api";
import { recordsMessages } from "../records-messages";
import HistoryDialog from "./HistoryDialog";
import { recordActivity } from "./history-words";
import ListEditor, { choices, type GridColumn } from "./ListEditor.port";
import { previewItem, previewRow } from "./preview";
import { parseDay, showDay } from "./values";

export type RecordScreenProps = {
  tableId?: string;
  base: Base;
  /** The bases the person may open, for the switcher (`GridsV2Frame`). */
  bases: readonly BaseLink[];
  table: ViewTable;
  /** The record as the server read it; null for a new record. */
  record: Row | null;
  /** A new record's first values that its address names, such as the column of a board it is made in (`?status=Offen`). */
  start?: Values;
  /** Titles of the records its references point to, by field. */
  titles: Record<string, string>;
  /** The field the table's display names its records by (`V2Display.title`): a reference heads it with that record's title. */
  titleField?: string | null;
  /** The fields the display shows beside the name (`V2Display.facts`); without them the first and the last number. */
  factFields?: string[] | null;
  people: Record<string, V2Person>;
  history: V2RecordChange[];
  changes: number;
  /** The viewer's time zone, for moments. */
  timeZone: string;
  liveCursor?: string;
};

/** What the draft holds: the values of the fields a person writes, as the engine stores them. */
type Values = Record<string, unknown>;

/** Fields a person writes on the record page; the others Grids computes or assigns, and app objects come from their app. */
const writable = (field: EngineField) =>
  !computed(field) &&
  field.type !== "app" &&
  field.type !== "refsum" &&
  // the original a reversal cancels: set by the reversal, never by a person (`rules.reversal`)
  field.name !== "reverses_id";

/**
 * Keys of the draft beside the fields: what a person typed that is not a value yet (a number still being typed, or
 * one that is none), the open row of the phone's row dialog, and the files that are still uploading or were refused.
 * They count as unsaved changes, so a refresh of the page waits for them and "Verwerfen" clears them.
 */
const TYPED = "__typed";
const ROW = "__row";
const FILES = "__files";

/**
 * A file on its way into its field, by the field's name: an unsaved change until its reference is the field's value.
 * `stored` resolves with whether it became that: not when it was refused (`refusal` says why) or dropped meanwhile.
 */
type Upload = { file: File; stored: Promise<boolean>; stop: () => void; refusal?: string };

const valuesOf = (table: ViewTable, row: Row | null): Values => ({
  ...Object.fromEntries(
    table.fields.filter(writable).map((field) => [field.name, row?.[field.name] ?? (field.type === "list" ? [] : null)]),
  ),
  [TYPED]: {},
  [ROW]: null,
  [FILES]: {},
});

/** A list row that holds nothing a person typed: left out when the record is saved. */
const blank = (fields: ListField[], item: Row) =>
  fields.every(
    (field) =>
      ("formula" in field && field.formula) || item[field.name] === null || item[field.name] === undefined || item[field.name] === "",
  );

/** A list row without its computed columns: the base computes them. */
const typedOnly = (fields: ListField[], item: Row) =>
  Object.fromEntries(
    Object.entries(item).filter(([name]) => !fields.some((field) => field.name === name && "formula" in field && field.formula)),
  );

/** A moment stored in UTC as the wall time of `timeZone` ("2026-11-30T10:15"), and back. */
const wallOf = (iso: string, timeZone: string) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(iso))
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
};
const isoOf = (wall: string, timeZone: string) => {
  const guess = new Date(`${wall}:00Z`);
  // the zone's offset at that moment: the wall time it shows for the guess, against the guess
  const offset = new Date(`${wallOf(guess.toISOString(), timeZone)}:00Z`).getTime() - guess.getTime();
  return new Date(guess.getTime() - offset).toISOString().replace(/\.\d{3}Z$/, "Z");
};

/** Grids' person ids as the platform's principals, and back. */
const principalOf = (id: string): Principal | undefined => {
  const [kind, rest] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
  return kind === "account"
    ? { type: "user", userId: rest }
    : kind === "group"
      ? { type: "group", groupId: rest }
      : kind === "service_account"
        ? { type: "service_account", serviceAccountId: rest }
        : undefined;
};
const idOf = (principal: Principal) =>
  principal.type === "user"
    ? `account:${principal.userId}`
    : principal.type === "group"
      ? `group:${principal.groupId}`
      : principal.type === "service_account"
        ? `service_account:${principal.serviceAccountId}`
        : undefined;

/** The field a refusal of the base names ("NOT NULL constraint failed: rechnung.kunde"). */
const namedField = (message: string) =>
  /(?:failed|constraint): \w+\.(\w+)/.exec(message)?.[1] ?? /^(\w+) (?:does not|is not)/.exec(message)?.[1];

/**
 * A record of Grids v2, ported from cloud-dev/grids-v2-neu v19 (part 5 A and C, approved: "flache Feldliste, Label
 * links, Positionen als kompaktes 32-px-Raster ohne Zell-Kästen, Summen als normale Felder") for any table: the tinted
 * head with the record's title, who made it, its facts and deeds; every field in the order of the table's fields with
 * its label on the left, a list as the compact list editor, computed fields read only with the value the base will
 * store; the Verlauf beside it. Changes wait in one draft until "Speichern" and are sent at the revision the page
 * shows; a rule of the table that refuses them stands under the head with the way to its field. A new record ("neu")
 * is the same page without its head's facts; saving it opens the record.
 */
export default function RecordScreen(props: RecordScreenProps) {
  const locale = useLocale();
  const t = () => recordsMessages.resolve([locale()]).t;
  const v = () => v2Messages.resolve([locale()]).t;
  const [row, setRow] = createSignal<Row | null>(props.record);
  publishPageContext(() => gridsPageContext(props.base.id, props.tableId, row()?.id));
  const draft = createDraft<Values>({ ...valuesOf(props.table, props.record), ...(props.record ? {} : props.start) });
  /** What a person typed that is no value of its field yet, by field, or by `<list>:<row>:<column>` in a list. */
  const typed = (): Record<string, string> => (draft.value()[TYPED] as Record<string, string> | undefined) ?? {};
  /** Typed texts the person left: only those show their problem, so typing is not interrupted by it. */
  const [left, setLeft] = createSignal<ReadonlySet<string>>(new Set());
  const leave = (key: string) => setLeft((current) => new Set([...current, key]));
  /** A refusal: at its field when it names one, else under the head (a rule of the table). */
  const [refusal, setRefusal] = createSignal<{ message: string; field?: string }>();
  /** A refusal speaks of the value that was sent: it goes with the first change of its field. */
  const answered = (name: string) => {
    if (refusal()?.field === name) setRefusal(undefined);
  };
  const change = (name: string, value: unknown) => {
    answered(name);
    draft.set(name, value);
  };
  /** Names of the people and groups the page knows, also those picked since it was read. */
  const [pickedPeople, setPickedPeople] = createSignal<Record<string, V2Person>>({});
  const named = (): Record<string, V2Person> => ({ ...props.people, ...pickedPeople() });
  const [triedSave, setTriedSave] = createSignal(false);
  const fresh = () => row() === null;
  const final = () => row()?.state === "final";
  const locked = () => final() || !props.table.canWrite;
  const preview = createMemo(() => previewRow(props.table, { ...(row() ?? {}), ...draft.value() }));
  // the titles of the records the references point to, by field and id: those the server read beside the record, and
  // those picked since, so a saved change of a reference names its new record (no request per field)
  const [pickedTitles, setPickedTitles] = createSignal<Record<string, Record<string, string>>>({});
  const referenceTitles = createMemo(() => {
    const read: Record<string, Record<string, string>> = {};
    for (const [field, title] of Object.entries(props.titles)) read[field] = { [String(props.record?.[field] ?? "")]: title };
    for (const [field, picked] of Object.entries(pickedTitles())) read[field] = { ...read[field], ...picked };
    return read;
  });
  const words = (): ValueWords => ({
    locale: locale(),
    yes: t().yes,
    no: t().no,
    rows: t().rowCount,
    deletedPerson: t().deletedPerson,
    deletedGroup: t().deletedGroup,
    timeZone: props.timeZone,
    titles: referenceTitles(),
    people: named(),
  });
  // the head is the stored record's identity: its title follows the draft only while the record was never stored, by
  // the field that names the table's records, else by the first text
  const draftTitle = () =>
    [
      ...props.table.fields.filter((entry) => entry.name === props.titleField),
      ...props.table.fields.filter((entry) => entry.type === "text"),
    ]
      .map((entry) => valueText(entry, draft.value()[entry.name], words()))
      .find((value) => value.trim() !== "");
  const title = () => {
    const stored = row();
    if (!stored) return draftTitle() ?? t().newRecordTitle({ record: props.table.recordName });
    // a finalised record's number leads its name (`numberOf`): the title is what names it beside the number
    const sequence = props.table.finalise?.sequence;
    return recordTitle(props.table, sequence ? { ...stored, [sequence]: null } : stored, words().titles, props.titleField ?? null);
  };
  const field = (name: string) => props.table.fields.find((entry) => entry.name === name);
  /** The fields of a day with a time: their controls keep the last moment while they refuse what was typed. */
  const moments = createTypedFields();
  const momentFields = new Set<TypedFieldHandle>();
  const setTypedFor = (key: string, text: string | undefined) => {
    const next = { ...typed() };
    if (text === undefined) delete next[key];
    else next[key] = text;
    draft.set(TYPED, next);
  };
  /**
   * How many fields hold something that is not stored: a value that differs, or a moment with text it has not handed over,
   * such as a day without its time. The draft never hears of that text. The bar, the question on leaving and a refresh of
   * the page all go by this count.
   */
  const unsaved = () =>
    draft.changes() + props.table.fields.filter((entry) => moments.pending(entry.name) && !draft.changed(entry.name)).length;
  /**
   * What was typed becomes the field's value in one step: in two, the draft would be clean for a moment, the bar would
   * leave and come again, and a press on it ("Verwerfen" while a field is left) would be lost.
   */
  const commit = (key: string, apply: () => void) =>
    batch(() => {
      setTypedFor(key, undefined);
      apply();
    });
  const placesOf = (entry: EngineField | ListField) => (entry.type === "integer" ? 0 : scaleOf(entry));
  const parseFor = (entry: EngineField | ListField, text: string) =>
    parseNumberInput(text, locale(), placesOf(entry), unitsOf(entry, locale()));
  /** Why what a person typed into a number field and left is no value of it, in words. */
  const typedError = (entry: EngineField) => {
    const text = typed()[entry.name];
    if (entry.type === "date")
      return text !== undefined && (left().has(entry.name) || triedSave()) && text.trim() && !parseDay(text, locale())
        ? t().notADay
        : undefined;
    const parsed = text === undefined || (!left().has(entry.name) && !triedSave()) ? undefined : parseFor(entry, text);
    if (!parsed || parsed.ok) return undefined;
    return parsed.reason === "places"
      ? t().tooManyPlaces({ places: entry.type === "integer" ? 0 : scaleOf(entry) })
      : parsed.reason === "long"
        ? t().tooLong
        : parsed.reason === "range"
          ? t().tooLarge
          : t().notANumber;
  };

  /** The sentence under a field: its refused file, what was typed and is no value, or the refusal that names the field. */
  const problemOf = (entry: EngineField) => {
    const file = uploads()[entry.name]?.refusal;
    if (file) return file;
    const typedProblem = entry.type === "list" ? undefined : typedError(entry);
    if (typedProblem) return typedProblem;
    const answer = refusal();
    if (answer?.field !== entry.name) return undefined;
    // a list says its own problems under its grid
    if (entry.type === "list" && listProblems(entry).some((problem) => problem.text === answer.message)) return undefined;
    return answer.message;
  };

  // ── the record's facts in its head: its state and the fields the display chose, else its first and last number
  const numbers = () => props.table.fields.filter(numeric);
  const facts = () =>
    [...new Set(props.factFields?.map(field) ?? [numbers()[0], numbers().at(-1)])]
      // what an app keeps in a field is no word a person reads
      .filter((entry) => entry !== undefined && entry.type !== "app");
  /** A fact in one line: a long text gives its beginning. */
  const factText = (fact: EngineField) => text.truncate(valueText(fact, preview()[fact.name], words()).replace(/\s+/g, " "), 80);
  const headFacts = (): RecordFact[] => [
    ...(props.table.finalise
      ? [{ label: t().state, value: final() ? t().stateFinal : t().stateDraft, ...(final() ? { status: "ok" as const } : {}) }]
      : []),
    ...facts().map((fact) => ({ label: labelOf(fact), value: factText(fact) || "–" })),
  ];

  // ── lists
  const listItems = (list: string) => (Array.isArray(draft.value()[list]) ? (draft.value()[list] as Row[]) : []);
  const setItem = (list: string, index: number, patch: Row) =>
    change(
      list,
      listItems(list).map((item, at) => (at === index ? { ...item, ...patch } : item)),
    );
  const addItem = (list: string) => draft.set(list, [...listItems(list), {}]);
  const removeItem = (list: string, index: number) => {
    // what is typed and left is kept by row: the keys of the rows below move up with them
    const moved = (key: string) => {
      const [name, row, column] = key.split(":");
      if (name !== list || row === undefined || Number(row) < index) return [key];
      return Number(row) === index ? [] : [`${list}:${Number(row) - 1}:${column}`];
    };
    batch(() => {
      change(
        list,
        listItems(list).filter((_, at) => at !== index),
      );
      draft.set(TYPED, Object.fromEntries(Object.entries(typed()).flatMap(([key, text]) => moved(key).map((to) => [to, text]))));
      setLeft(new Set([...left()].flatMap(moved)));
      setEditing((open) => (open?.list === list && open.row > index ? { ...open, row: open.row - 1 } : open));
    });
  };
  const listProblems = (list: Extract<EngineField, { type: "list" }>) => {
    const found: { row: number; column: string; text: string }[] = [];
    listItems(list.name).forEach((item, index) => {
      for (const column of list.fields) {
        const key = `${list.name}:${index}:${column.name}`;
        const text = typed()[key];
        if (text !== undefined && (left().has(key) || triedSave())) {
          const places = placesOf(column);
          const parsed = parseFor(column, text);
          const words = { row: index + 1, column: labelOf(column) };
          if (parsed && !parsed.ok)
            found.push({
              row: index,
              column: column.name,
              text: parsed.reason === "places" ? t().cellPlaces({ ...words, places }) : t().notAValue(words),
            });
        } else if (
          column.required &&
          (triedSave() || !blank(list.fields, item)) &&
          !blank(list.fields, item) &&
          (item[column.name] === null || item[column.name] === undefined || item[column.name] === "")
        )
          found.push({ row: index, column: column.name, text: v().missingIn({ row: index + 1, column: labelOf(column) }) });
      }
    });
    return found;
  };
  const gridColumns = (list: Extract<EngineField, { type: "list" }>): GridColumn[] =>
    list.fields.map((column) => {
      const key = (index: number) => `${list.name}:${index}:${column.name}`;
      const formula = "formula" in column && Boolean(column.formula);
      const value = (index: number) => {
        const item = listItems(list.name)[index] ?? {};
        return formula ? previewItem(list.fields, item)[column.name] : item[column.name];
      };
      return {
        id: column.name,
        name: labelOf(column),
        number: numeric(column),
        options: column.type === "select" ? column.options : undefined,
        required: column.required,
        computed: formula,
        show: (index) => {
          const text = typed()[key(index)];
          if (text !== undefined) return text;
          const stored = value(index);
          if (stored === null || stored === undefined) return formula ? "–" : "";
          return numeric(column) ? numberText(column, stored, locale()) : String(stored);
        },
        type: (index, text) => {
          answered(list.name);
          setTypedFor(key(index), text);
        },
        set: (index, text) => {
          if (column.type === "text" || column.type === "select") {
            commit(key(index), () => setItem(list.name, index, { [column.name]: text.trim() ? text : null }));
            return true;
          }
          const parsed = parseFor(column, text);
          if (parsed && !parsed.ok) {
            setTypedFor(key(index), text);
            leave(key(index));
            return false;
          }
          commit(key(index), () => setItem(list.name, index, { [column.name]: parsed?.value ?? null }));
          return true;
        },
      };
    });
  const [editing, setEditing] = createSignal<{ list: string; row: number }>();
  const [rowText, setRowText] = createSignal<Record<string, string>>({});
  const editingList = () => {
    const open = editing();
    const list = open && field(open.list);
    return list?.type === "list" ? list : undefined;
  };
  const openRow = (list: string, index: number) => {
    const entry = field(list);
    if (entry?.type !== "list") return;
    setRowText(Object.fromEntries(gridColumns(entry).map((column) => [column.id, column.show(index)])));
    setEditing({ list, row: index });
  };
  const applyRow = () => {
    const open = editing();
    const list = editingList();
    if (!open || !list) return;
    for (const column of gridColumns(list)) if (!column.computed) column.set?.(open.row, rowText()[column.id] ?? "");
    closeRow();
  };
  /** Why the cell the row dialog opened with is no value; the sentence goes as soon as it is edited. */
  const rowProblem = (list: Extract<EngineField, { type: "list" }>, column: GridColumn) => {
    const row = editing()?.row;
    if (row === undefined || rowText()[column.id] !== column.show(row)) return undefined;
    return listProblems(list).find((problem) => problem.row === row && problem.column === column.id)?.text;
  };
  /** The row dialog's input is an unsaved change until "Fertig" applies it or the dialog closes. */
  const typeInRow = (column: string, text: string) => {
    setRowText((current) => ({ ...current, [column]: text }));
    draft.set(ROW, { ...editing(), ...rowText() });
  };
  const closeRow = () => {
    setEditing(undefined);
    draft.set(ROW, null);
  };

  // ── files: each is stored in the base at once, and the record's next write sets it (`FileValue`)
  const uploads = () => (draft.value()[FILES] as Record<string, Upload> | undefined) ?? {};
  /** Puts an upload in the place of the field's last one, which ends; without one the field is back at its value. */
  const setUpload = (name: string, next?: Upload) => {
    const { [name]: last, ...others } = uploads();
    if (last && last.stored !== next?.stored) last.stop();
    draft.set(FILES, next ? { ...others, [name]: next } : others);
  };
  const upload = (name: string, file: File) => {
    const abort = new AbortController();
    const send = async () => {
      try {
        const { ref } = await recordsApi.upload(props.base.id, props.table.id, name, file, abort.signal);
        if (uploads()[name]?.file !== file) return false;
        batch(() => {
          setUpload(name);
          change(name, ref);
        });
        return true;
      } catch (error) {
        const current = uploads()[name];
        if (current?.file !== file) return false;
        // each refusal by its own code: "too large" only for a file over the installation's limit
        const words: Record<string, string> = {
          FILE_TOO_LARGE: t().fileTooLarge,
          BASE_FULL: t().baseFull,
          FILE_BUDGET: t().fileBudget,
          FILE_CONFLICT: t().fileConflict,
          FILE_NAME: t().fileNameless,
          FILE_CHANGED: t().fileChanged,
        };
        setUpload(name, { ...current, refusal: (error instanceof RecordsApiError && words[error.code]) || t().uploadFailed });
        return false;
      }
    };
    answered(name);
    setUpload(name, { file, stored: send(), stop: () => abort.abort() });
  };
  /** What a write does first: it waits for the files on their way. False when one was refused or dropped meanwhile. */
  const filesStored = async () => {
    // also for a file that was chosen while the first ones were on their way
    for (let open = Object.values(uploads()); open.length > 0; open = Object.values(uploads())) {
      const stored = await Promise.all(open.map((entry) => entry.stored));
      if (stored.every(Boolean)) continue;
      const refused = Object.keys(uploads())[0];
      if (refused) focusField(refused);
      return false;
    }
    return true;
  };
  const discard = () => {
    for (const entry of Object.values(uploads())) entry.stop();
    batch(() => {
      draft.discard();
      // text a moment has not handed over is no change of the draft: the fields drop it themselves
      for (const moment of momentFields) moment.reset();
      setRefusal(undefined);
      setTriedSave(false);
      setLeft(new Set<string>());
    });
  };

  // ── saving
  const refused = (error: unknown) => {
    if (!(error instanceof RecordsApiError)) return { message: t().saveFailed };
    const named = namedField(error.message);
    const label = named && field(named) ? labelOf(field(named)!) : undefined;
    // a refusal of a file names its field first (`v2/files.ts`), as the engine's guard does in its code
    const fileField = /^(\w+) /.exec(error.message)?.[1];
    const file = fileField && field(fileField)?.type === "file" ? { field: fileField } : {};
    switch (error.code) {
      case "FILE":
        return { message: t().fileInvalid, ...file };
      case "FILE_MISSING":
        return { message: t().fileMissing, ...file };
      case "FILE_UNCLAIMED":
        return { message: t().fileUnclaimed, ...file };
      case "REQUIRED":
        return { message: label ? t().requiredMissing({ field: label }) : t().requiredSomewhere, ...(named ? { field: named } : {}) };
      case "UNIQUE":
        return { message: label ? t().notUnique({ field: label }) : t().saveFailed, ...(named ? { field: named } : {}) };
      case "CHECK": {
        const rule = props.table.checks.find((check) => error.message.includes(check.name));
        return { message: rule?.message ?? t().ruleRefused };
      }
      case "VALUE":
      case "RANGE":
        return { message: label ? t().valueRefused({ field: label }) : t().saveFailed, ...(named ? { field: named } : {}) };
      case "RECORD_CHANGED":
        return { message: t().changedMeanwhile };
      case "SCHEMA_CHANGED":
        return { message: t().schemaChanged };
      case "FINAL_RECORD":
        return { message: t().finalDeleteRefused };
      case "LOCKED":
        return { message: t().lockedWords };
      case "BASE_RESTORING":
        return { message: t().restoring };
      default: {
        // a list row the base cannot compute ("LIST_POSITIONEN"): a value its formulas need is missing
        const list = error.code.startsWith("LIST_") ? field(error.code.slice(5).toLowerCase()) : undefined;
        if (list) return { message: t().rowIncomplete({ list: labelOf(list) }), field: list.name };
        return { message: error.status === 403 ? t().needsWrite : t().saveFailed };
      }
    }
  };
  /** The values to send: what changed (all a person filled in, for a new record), lists without their blank rows. */
  const outgoing = (values: Values) => {
    const out: Values = {};
    for (const entry of props.table.fields.filter(writable)) {
      if (!fresh() && !draft.changed(entry.name)) continue;
      const value = values[entry.name];
      if (fresh() && (value === null || (Array.isArray(value) && value.length === 0))) continue;
      out[entry.name] =
        entry.type === "list" && Array.isArray(value)
          ? (value as Row[]).filter((item) => !blank(entry.fields, item)).map((item) => typedOnly(entry.fields, item))
          : value;
    }
    return out;
  };
  /**
   * The rows of the lists that are stored. A row nobody filled in is not: it leaves the page before the write and not
   * with its answer, so what is typed while the write runs stays at its row. One that is open in the phone's row dialog
   * stays on the page, as a change for the next save.
   */
  const filledRows = (): Values => {
    const lists = props.table.fields.filter((entry) => entry.type === "list");
    const filled = lists.map((list) => [list.name, listItems(list.name).filter((item) => !blank(list.fields, item))] as const);
    for (const list of lists)
      for (let index = listItems(list.name).length - 1; index >= 0; index--) {
        const open = editing()?.list === list.name && editing()?.row === index;
        if (!open && blank(list.fields, listItems(list.name)[index] ?? {})) removeItem(list.name, index);
      }
    return Object.fromEntries(filled);
  };
  /** Shows a problem at its field (or under the head without one) and moves the focus there; the bar stays. */
  const refuse = (answer: { message: string; field?: string }) => {
    setRefusal(answer);
    if (answer.field) queueMicrotask(() => focusField(answer.field!));
    return false as const;
  };
  /** Codes a second try can mend by itself; everything else needs the person and stands at its place. */
  const transient = (error: unknown) => !(error instanceof RecordsApiError) || error.status >= 500 || error.code === "BASE_RESTORING";
  /**
   * What a write sends, after the checks the page makes itself: what was typed and reads as a value is taken, what is
   * no value or missing stands at its field. False when a problem stands.
   */
  const prepare = (): Values | false => {
    setTriedSave(true);
    // a moment that refuses its text, or has only its day or its time, says why itself and has the focus
    if (!moments.check()) return false;
    // what was typed and still reads as a value is taken as if the field had been left
    for (const [key, text] of Object.entries(typed())) {
      const [list, index, column] = key.split(":");
      const entry = field(list ?? "");
      if (index !== undefined && entry?.type === "list") {
        gridColumns(entry)
          .find((candidate) => candidate.id === column)
          ?.set?.(Number(index), text);
      } else if (entry && numeric(entry)) {
        const parsed = parseFor(entry, text);
        if (!parsed || parsed.ok) {
          commit(key, () => draft.set(key, parsed?.value ?? null));
        }
      } else if (entry?.type === "date") {
        const day = parseDay(text, locale());
        if (day || !text.trim()) {
          commit(key, () => draft.set(key, day ?? null));
        }
      }
    }
    const wrong = Object.keys(typed())[0];
    if (wrong) return refuse({ message: t().fixTyped, field: wrong.split(":")[0] });
    // input in the phone's row dialog is no value yet: it stays an unsaved change
    const current: Values = { ...draft.value(), ...filledRows(), [ROW]: null };
    const listProblem = props.table.fields.flatMap((entry) =>
      entry.type === "list" ? listProblems(entry).map((problem) => ({ ...problem, list: entry.name })) : [],
    )[0];
    if (listProblem) return refuse({ message: listProblem.text, field: listProblem.list });
    // the base refuses a missing required value without naming its field: the page names it before sending
    const missing = props.table.fields.find(
      (entry) =>
        entry.required &&
        writable(entry) &&
        (current[entry.name] === null ||
          current[entry.name] === undefined ||
          current[entry.name] === "" ||
          (Array.isArray(current[entry.name]) && (current[entry.name] as unknown[]).length === 0)),
    );
    if (missing) return refuse({ message: t().requiredMissing({ field: labelOf(missing) }), field: missing.name });
    return current;
  };
  /** A written record is the page's record; the draft takes what is stored against what was sent. */
  const written = (saved: Row, sent: Values) => {
    setRefusal(undefined);
    setTriedSave(false);
    setLeft(new Set<string>());
    setRow(saved);
    // a field changed while the write ran keeps its change
    draft.saved(valuesOf(props.table, saved), sent);
  };
  /**
   * After a write of this page the server's reading shows it at once: its history and what the base computed. Changes
   * made meanwhile keep the page waiting, as the base's live changes do, until they are saved or gone.
   */
  const reread = () => {
    if (!unsaved()) void refreshCurrentPath();
  };
  /**
   * One write at a time: the bar and the phone's foot both save, and a second press while the first write runs waits
   * for it instead of writing again (a new record would otherwise be created twice). What changed meanwhile stays in
   * the draft for the next save.
   */
  let writing: ReturnType<typeof write> | undefined;
  const save = () => (writing ??= write().finally(() => (writing = undefined)));
  const write = async () => {
    if (!(await filesStored())) return false;
    const current = prepare();
    if (!current) return false;
    try {
      const before = row();
      const saved = before
        ? await recordsApi.update(props.base.id, props.table.id, String(before.id), before.revision as number, outgoing(current))
        : await recordsApi.create(props.base.id, props.table.id, outgoing(current));
      written(saved, current);
      if (!before) {
        // the new record is stored; a change in between changes this record, never makes a second one. Without such a
        // change the page opens the record's own address; with one it only takes the address, so nothing typed is lost
        const address = v2Paths.record(props.base.id, props.table.id, String(saved.id));
        if (unsaved()) navigate(address, { scroll: "manual", replace: true });
        else queueMicrotask(() => void swapPage(address, { replace: true }));
      } else reread();
      // the draft is up to date already: the bar only closes, or stays for the changes made meanwhile
      return false;
    } catch (error) {
      const answer = refused(error);
      if (transient(error)) throw new Error(answer.message);
      return refuse(answer);
    }
  };
  /** The whole history in its dialog ("Alle N"). */
  const [allHistory, setAllHistory] = createSignal(false);
  const remove = mutation.create<void, void>({
    onBefore: async (_none, { cancel }) => {
      if (
        !(await Dialog.confirm({
          title: t().deleteQuestion({ name: title() }),
          description: t().deleteDetail,
          confirm: t().deleteRecord,
          danger: true,
        }))
      )
        return cancel();
    },
    mutation: async () => {
      const current = row();
      if (current) await recordsApi.remove(props.base.id, props.table.id, String(current.id), current.revision as number);
    },
    onSuccess: () => void swapPage(v2Paths.table(props.base.id, props.table.id), { replace: true }),
    onError: (error) => setRefusal(refused(error)),
  });
  // ── finalising (mockup 5B): one write saves what changed and finalises at the number the dialog showed
  const empty = (value: unknown) => value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
  /** The dialog: the fields still missing a value, or the number the record takes (and whether it changed meanwhile). */
  const [finalising, setFinalising] = createSignal<{ missing: string[]; number?: string; changed?: boolean; failed?: boolean }>();
  /** What the record is in one line for the dialog: its title and its facts. */
  const summary = () => [title(), ...facts().map(factText)].filter((part) => part !== "").join(" · ");
  const fieldList = (labels: string[]) => new Intl.ListFormat(locale(), { type: "conjunction" }).format(labels);
  const readNumber = async (changed = false) => {
    setFinalising((open) => open && { missing: open.missing });
    try {
      const number = await recordsApi.nextNumber(props.base.id, props.table.id);
      setFinalising((open) => open && { ...open, number, changed });
    } catch {
      setFinalising((open) => open && { ...open, failed: true });
    }
  };
  /** Opens the dialog once the values pass the page's own checks; the fields the table requires to finalise are named. */
  const askFinalise = mutation.create<void, void>({
    mutation: async () => {
      if (!(await filesStored())) return;
      const current = prepare();
      if (!current) return;
      const values = previewRow(props.table, { ...(row() ?? {}), ...current });
      const missing = (props.table.finalise?.requires ?? [])
        .map((name) => field(name))
        .filter((entry): entry is EngineField => entry !== undefined && empty(values[entry.name]))
        .map(labelOf);
      setFinalising({ missing });
      if (!missing.length) void readNumber();
    },
  });
  const finalise = mutation.create<{ saved: Row; sent: Values }, string>({
    mutation: async (number) => {
      // a save that still runs writes first: finalising goes on from the revision it stores
      await writing?.catch(() => undefined);
      const current = draft.value();
      const before = row()!;
      const saved = await recordsApi.update(
        props.base.id,
        props.table.id,
        String(before.id),
        before.revision as number,
        outgoing(current),
        { expectNumber: number },
      );
      return { saved, sent: current };
    },
    onSuccess: ({ saved, sent }) => {
      setFinalising(undefined);
      written(saved, sent);
      reread();
    },
    onError: (error) => {
      // another record took the number meanwhile: the dialog shows the one it takes now, and asks again
      if (error instanceof RecordsApiError && error.code === "NUMBER_CHANGED") return void readNumber(true);
      setFinalising(undefined);
      refuse(refused(error));
    },
  });
  /**
   * The phone's foot saves as the bar does: a refusal stands in the head, a save that did not reach the base says so
   * there too, and the draft keeps every change.
   */
  const saveNow = mutation.create<void, void>({
    mutation: async () => void (await save()),
    onError: () => setRefusal({ message: t().saveFailed }),
  });
  /** A reversal is a new draft that cancels the finalised record; the page opens it. */
  const reverse = mutation.create<Row, void>({
    mutation: async () => {
      const current = row()!;
      return recordsApi.reverse(props.base.id, props.table.id, String(current.id), current.revision as number);
    },
    onSuccess: (draftRow) => void swapPage(v2Paths.record(props.base.id, props.table.id, String(draftRow.id))),
    onError: (error) =>
      setRefusal(error instanceof RecordsApiError && error.code !== "REVERSAL" ? refused(error) : { message: t().reverseFailed }),
  });
  /** A finalised record that may be reversed: not itself a reversal, in a table with a reversal rule. */
  const reversible = () => final() && props.table.reversal && props.table.canWrite && empty(row()?.reverses_id);
  /** A finalised record's name leads with its number. */
  const numberOf = () => {
    const sequence = props.table.finalise?.sequence;
    const value = sequence ? row()?.[sequence] : undefined;
    return final() && typeof value === "string" ? value : undefined;
  };
  /** When the record was made or finalised, in its head: "heute 09:58" today, "am 30.11.2026, 10:00" another day. */
  const madeAt = (iso: string) => {
    const at = new Date(iso);
    const day = (moment: Date) => moment.toLocaleDateString("en-CA", { timeZone: props.timeZone });
    return day(at) === day(new Date())
      ? t().todayAt({ time: at.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", timeZone: props.timeZone }) })
      : t().onDay({ at: dateText(iso, locale(), true, props.timeZone) });
  };
  /** The stored record's first date, as its field shows it: it follows the title of a record without a number. */
  const dated = () => {
    const stored = row();
    const entry = stored ? props.table.fields.find((candidate) => candidate.type === "date" && stored[candidate.name]) : undefined;
    return stored && entry?.type === "date" ? dateText(stored[entry.name], words().locale, entry.time, words().timeZone) : undefined;
  };
  /**
   * The record's name in its head: a finalised record's number, then its title (mockup 5B "RE-2026-00215 · Mia
   * Lindqvist"); a record without a number, its title and its first date (mockup cloud/grids-v2-gesamt v3, "Mia
   * Lindqvist · 30.11.2026").
   */
  const heading = () => (numberOf() ? `${numberOf()} · ${title()}` : [title(), dated()].filter(Boolean).join(" · "));

  /** Focuses the first control inside `place` that a person can see and use; false when there is none. */
  const focusIn = (place: string) => {
    const controls = document.querySelectorAll<HTMLElement>(`${place} :is(input, textarea, button, [tabindex]):not([disabled])`);
    const target = [...controls].find((control) => control.getClientRects().length > 0);
    target?.focus();
    return target !== undefined;
  };
  /**
   * Moves the focus to a field: its input, or the first control of its value (a reference, people, a file). In a list
   * to the cell with the first problem; on the phone, where the grid is hidden, its row opens and says it there.
   */
  const focusField = (name: string) => {
    const entry = field(name);
    const place = `[data-gv-field="${name}"]`;
    const problem = entry?.type === "list" ? listProblems(entry)[0] : undefined;
    if (entry?.type === "list" && problem) {
      const column = entry.fields.findIndex((candidate) => candidate.name === problem.column);
      if (focusIn(`${place} td[data-row="${problem.row}"][data-column="${column}"]`)) return;
      return openRow(name, problem.row);
    }
    const input = document.getElementById(`gv-f-${name}`);
    if (input) input.focus();
    else focusIn(place);
  };
  const by = (id: unknown) =>
    typeof id === "string" ? personName(id, { people: named(), deletedPerson: t().deletedPerson, deletedGroup: t().deletedGroup }) : "";

  const Value = (cell: { field: EngineField }) => {
    const name = cell.field.name;
    const value = () => draft.value()[name];
    const invalid = () => !!typedError(cell.field) || refusal()?.field === name;
    return (
      <Switch fallback={<dd class="gv-cv">{valueText(cell.field, preview()[name], words()) || "–"}</dd>}>
        <Match when={cell.field.type === "sequence"}>
          <dd class={preview()[name] ? "gv-mono" : "gv-muted"}>{preview()[name] ? String(preview()[name]) : t().numberOnFinalise}</dd>
        </Match>
        <Match when={cell.field.type === "file"}>
          <FileValue field={cell.field} />
        </Match>
        <Match when={!writable(cell.field)}>
          <dd class="gv-cv">{valueText(cell.field, preview()[name], words()) || "–"}</dd>
        </Match>
        <Match when={cell.field.type === "text" || numeric(cell.field)}>
          <dd class="gv-scalar">
            <Input
              id={`gv-f-${name}`}
              variant="subtle"
              disabled={locked()}
              placeholder="–"
              inputMode={numeric(cell.field) ? "decimal" : undefined}
              maxLength={cell.field.type === "text" ? cell.field.maxLength : undefined}
              invalid={invalid()}
              describedBy={problemOf(cell.field) ? `gv-e-${name}` : undefined}
              value={
                typed()[name] ?? (numeric(cell.field) ? numberText(cell.field, value(), locale()) : ((value() as string | null) ?? ""))
              }
              onInput={(text) => {
                answered(name);
                if (cell.field.type === "text") draft.set(name, text === "" ? null : text);
                // a number counts as a change while it is typed; it becomes a value when the field is left
                else setTypedFor(name, text);
              }}
              onCommit={(text) => {
                if (!numeric(cell.field)) return;
                const parsed = parseFor(cell.field, text);
                leave(name);
                if (parsed && !parsed.ok) return setTypedFor(name, text);
                commit(name, () => draft.set(name, parsed?.value ?? null));
              }}
            />
          </dd>
        </Match>
        <Match when={cell.field.type === "longtext"}>
          <dd class="gv-scalar">
            <MarkdownEditor
              id={`gv-f-${name}`}
              variant="subtle"
              placeholder="–"
              error={problemOf(cell.field)}
              value={(value() as string | null) ?? ""}
              disabled={locked()}
              onValueChange={(text) => change(name, text === "" ? null : text)}
            />
          </dd>
        </Match>
        <Match when={cell.field.type === "date" && !(cell.field as { time?: boolean }).time}>
          <dd class="gv-scalar">
            <Input
              id={`gv-f-${name}`}
              variant="subtle"
              disabled={locked()}
              placeholder="–"
              invalid={invalid()}
              describedBy={problemOf(cell.field) ? `gv-e-${name}` : undefined}
              value={typed()[name] ?? showDay((value() as string | null) ?? "", locale())}
              // a day counts as a change while it is typed; it becomes a value when the field is left
              onInput={(text) => {
                answered(name);
                setTypedFor(name, text);
              }}
              onCommit={(text) => {
                const day = parseDay(text, locale());
                leave(name);
                if (!day && text.trim()) return setTypedFor(name, text);
                commit(name, () => draft.set(name, day ?? null));
              }}
            />
          </dd>
        </Match>
        <Match when={cell.field.type === "date" && locked()}>
          <dd>{valueText(cell.field, value(), words()) || "–"}</dd>
        </Match>
        <Match when={cell.field.type === "date"}>
          <dd data-gv-field={name}>
            <moments.Fields name={name}>
              <Field>
                <DateTimeInput
                  ref={(moment) => {
                    momentFields.add(moment);
                    onCleanup(() => momentFields.delete(moment));
                  }}
                  label={labelOf(cell.field)}
                  timeZone={props.timeZone}
                  value={typeof value() === "string" ? wallOf(value() as string, props.timeZone) : ""}
                  onInput={(wall) => change(name, wall ? isoOf(wall, props.timeZone) : null)}
                />
              </Field>
            </moments.Fields>
          </dd>
        </Match>
        <Match when={cell.field.type === "boolean"}>
          <dd data-gv-field={name}>
            <Check
              label={labelOf(cell.field)}
              labelHidden
              checked={value() === true}
              disabled={locked()}
              onChange={(on) => change(name, on)}
            />
          </dd>
        </Match>
        {/* a locked record shows a coloured choice as the table does, as a chip in its colour */}
        <Match when={locked() && choiceColor(cell.field, value())}>
          {(color) => (
            <dd>
              <Chip tag color={color()}>
                {String(value())}
              </Chip>
            </dd>
          )}
        </Match>
        <Match when={cell.field.type === "select"}>
          <dd class="gv-scalar">
            <Select
              id={`gv-f-${name}`}
              variant="subtle"
              label={labelOf(cell.field)}
              options={choices(cell.field.type === "select" ? cell.field.options : [])}
              value={(value() as string | null) ?? ""}
              disabled={locked()}
              onChange={(choice) => change(name, choice || null)}
            />
          </dd>
        </Match>
        <Match when={cell.field.type === "reference" && cell.field}>
          {(reference) => <ReferenceValue field={reference() as Extract<EngineField, { type: "reference" }>} />}
        </Match>
        <Match when={cell.field.type === "person" && cell.field}>
          {(person) => <PersonValue field={person() as Extract<EngineField, { type: "person" }>} />}
        </Match>
        <Match when={cell.field.type === "list" && cell.field}>
          {(list) => <ListValue field={list() as Extract<EngineField, { type: "list" }>} />}
        </Match>
      </Switch>
    );
  };

  /**
   * A file field: the stored file as a chip that downloads it, a file chosen since as its name until the record is
   * saved; "Datei hinzufügen" stores the bytes in the base at once and the save sets the field. A file that was refused
   * stays as its name with the way to send it again; its "×" goes back to the field's value.
   */
  const FileValue = (cell: { field: EngineField }) => {
    const name = cell.field.name;
    const pending = () => uploads()[name];
    const choose = async () => {
      const file = await showFileDialog({}).catch(() => undefined);
      if (file) upload(name, file);
    };
    const value = () => draft.value()[name];
    const shown = () => pending()?.file.name ?? fileName(value());
    // a stored file downloads from its record; one chosen since is not stored in the record yet
    const stored = () => !pending() && row() !== null && value() !== null && value() === draft.stored()[name];
    return (
      <dd data-gv-field={name}>
        <Show when={shown()}>
          {(file) => (
            // the file and its "×" stand together, also where the line wraps
            <span class="gv-fpick">
              <Show
                when={stored()}
                fallback={
                  <span class="gv-fchip">
                    <i class="ti ti-file" aria-hidden="true" />
                    {file()}
                  </span>
                }
              >
                <a class="gv-fchip" href={recordsApi.download(props.base.id, props.table.id, String(row()?.id), name)} download={file()}>
                  <i class="ti ti-file-download" aria-hidden="true" />
                  {file()}
                </a>
              </Show>
              <Show when={!locked()}>
                <Button
                  danger
                  variant="ghost"
                  icon="x"
                  label={t().removeFile({ field: labelOf(cell.field) })}
                  onClick={() => (pending() ? setUpload(name) : change(name, null))}
                />
              </Show>
            </span>
          )}
        </Show>
        <Show
          when={!locked()}
          fallback={
            <Show when={!shown()}>
              <span class="gv-muted">–</span>
            </Show>
          }
        >
          <Show when={pending()?.refusal ? pending()?.file : undefined}>
            {(file) => (
              <Button variant="ghost" flush icon="refresh" onClick={() => upload(name, file())}>
                {t().retry}
              </Button>
            )}
          </Show>
          <Button variant="ghost" flush icon="upload" busy={pending() !== undefined && !pending()?.refusal} onClick={() => void choose()}>
            {shown() ? t().replaceFile : t().addFile}
          </Button>
        </Show>
      </dd>
    );
  };

  /** A reference: the record it points to with its face, and a search of the target table to point elsewhere. */
  const ReferenceValue = (cell: { field: Extract<EngineField, { type: "reference" }> }) => {
    const [open, setOpen] = createSignal(false);
    /** No picker: the record is locked, or the field is set by Grids (the original of a reversal). */
    const fixed = () => locked() || !writable(cell.field);
    // the titles the search found, so a pick shows its record's title at once
    const found = new Map<string, string>();
    const current = () => {
      const value = draft.value()[cell.field.name];
      return typeof value === "number" ? (referenceTitles()[cell.field.name]?.[String(value)] ?? `#${value}`) : undefined;
    };
    const target = () => ({ table: cell.field.table, ...props.table.tables[cell.field.table] });
    // the search of the target table, the same behind both buttons
    const search = () => (
      <Lookup
        label={labelOf(cell.field)}
        placeholder={t().findRecord}
        single
        value={typeof draft.value()[cell.field.name] === "number" ? [String(draft.value()[cell.field.name])] : []}
        known={Object.entries(referenceTitles()[cell.field.name] ?? {}).map(([value, label]) => ({
          value,
          label,
          face: { avatar: { name: label } },
        }))}
        load={async (search, context) => {
          const items = await recordsApi.titles(props.base.id, target(), search, context.limit, context.signal);
          for (const item of items) found.set(item.value, item.label);
          // the face the chosen record has in the field
          return { items: items.map((item) => ({ ...item, face: { avatar: { name: item.label } } })) };
        }}
        onChange={([picked]) => {
          if (picked) {
            const title = found.get(picked) ?? `#${picked}`;
            setPickedTitles((known) => ({ ...known, [cell.field.name]: { ...known[cell.field.name], [picked]: title } }));
          }
          change(cell.field.name, picked ? Number(picked) : null);
          setOpen(false);
        }}
      />
    );
    return (
      <dd class="gv-refv" data-fixed={fixed() ? "" : undefined} data-gv-field={cell.field.name}>
        <Show when={current()}>
          {(name) => (
            <>
              <span class="gv-refv-face">
                <Avatar name={name()} decorative />
              </span>
              <span class="gv-ref">{name()}</span>
            </>
          )}
        </Show>
        <Show when={!fixed()}>
          <Show
            when={current()}
            fallback={
              <Popover
                variant="ghost"
                flush
                icon="plus"
                title={labelOf(cell.field)}
                open={open()}
                onOpenChange={setOpen}
                content={search()}
              >
                {t().chooseReference({ field: labelOf(cell.field) })}
              </Popover>
            }
          >
            <span class="gv-refv-edit">
              <Popover
                variant="ghost"
                label={t().changeReference({ field: labelOf(cell.field) })}
                icon="pencil"
                title={labelOf(cell.field)}
                open={open()}
                onOpenChange={setOpen}
                content={search()}
              />
            </span>
          </Show>
        </Show>
        <Show when={fixed() && !current()}>
          <span class="gv-muted">–</span>
        </Show>
      </dd>
    );
  };

  /** A person field: the people and groups it names; the platform's picker adds and removes them. */
  const PersonValue = (cell: { field: Extract<EngineField, { type: "person" }> }) => {
    const picked = (): PickedPrincipal[] =>
      personIdsOf(draft.value()[cell.field.name]).flatMap((id) => {
        const principal = principalOf(id);
        const person = named()[id];
        return principal
          ? [{ principal, display: { displayName: by(id), ...(person?.avatarHash ? { avatarHash: person.avatarHash } : {}) } }]
          : [];
      });
    const [open, setOpen] = createSignal(false);
    const ids = () => personIdsOf(draft.value()[cell.field.name]);
    // the platform's picker adds and removes them, in a popover: the record reads as the mockup's, people with faces
    const picker = () => (
      <PrincipalPicker
        label={labelOf(cell.field)}
        target={{ type: "grids.base", id: props.base.id }}
        single={!cell.field.multiple}
        value={picked()}
        allowAuthenticated={false}
        onChange={(next) => {
          // the picker knows the names of what it picked: the page keeps them, so a new pick is named at once
          setPickedPeople((current) => ({
            ...current,
            ...Object.fromEntries(
              next.flatMap((entry) => {
                const id = idOf(entry.principal);
                return id
                  ? [
                      [
                        id,
                        {
                          id,
                          name: entry.display.displayName,
                          kind: entry.principal.type === "group" ? "group" : entry.principal.type === "user" ? "user" : "service_account",
                        },
                      ],
                    ]
                  : [];
              }),
            ),
          }));
          const ids = next.flatMap((entry) => idOf(entry.principal) ?? []);
          change(cell.field.name, cell.field.multiple ? ids : (ids[0] ?? null));
        }}
      />
    );
    return (
      <dd data-gv-field={cell.field.name}>
        <For each={ids()} fallback={locked() ? <span class="gv-muted">–</span> : undefined}>
          {(id) => (
            <span class="gv-pp" data-gone={named()[id] && named()[id]!.name !== id ? undefined : ""}>
              <Avatar name={by(id)} decorative />
              {by(id)}
            </span>
          )}
        </For>
        <Show when={!locked()}>
          <Show
            when={ids().length}
            fallback={
              <Popover
                variant="ghost"
                flush
                icon="plus"
                title={labelOf(cell.field)}
                open={open()}
                onOpenChange={setOpen}
                content={picker()}
              >
                {t().chooseReference({ field: labelOf(cell.field) })}
              </Popover>
            }
          >
            <Popover
              variant="ghost"
              label={t().changeReference({ field: labelOf(cell.field) })}
              icon="pencil"
              title={labelOf(cell.field)}
              open={open()}
              onOpenChange={setOpen}
              content={picker()}
            />
          </Show>
        </Show>
      </dd>
    );
  };

  const ListValue = (cell: { field: Extract<EngineField, { type: "list" }> }) => {
    const columns = () => gridColumns(cell.field);
    const problems = () => listProblems(cell.field);
    const nameColumn = () => cell.field.fields.find((column) => column.type === "text");
    const amountColumn = () => [...cell.field.fields].reverse().find((column) => numeric(column));
    return (
      <dd class="gv-blk" data-gv-field={cell.field.name}>
        <ListEditor
          t={v()}
          readOnly={locked()}
          label={labelOf(cell.field)}
          columns={columns()}
          rows={listItems(cell.field.name).length}
          errors={new Set(problems().map((problem) => `${problem.row}:${problem.column}`))}
          error={problems()[0]?.text}
          onAdd={() => addItem(cell.field.name)}
          onRemove={(index) => removeItem(cell.field.name, index)}
          onOpenRow={(index) => openRow(cell.field.name, index)}
          phone={(index) => {
            const show = (id: string | undefined) =>
              id
                ? (columns()
                    .find((column) => column.id === id)
                    ?.show(index) ?? "")
                : "";
            return {
              name: show(nameColumn()?.name),
              amount: show(amountColumn()?.name),
              meta: columns()
                .filter((column) => column.id !== nameColumn()?.name && column.id !== amountColumn()?.name)
                .map((column) => column.show(index))
                .filter((text) => text && text !== "–")
                .join(" · "),
            };
          }}
        />
      </dd>
    );
  };

  // the record's "…": in its head on a wide screen, beside the search of the shell's bar on the phone
  const recordMenu = () => ({
    label: t().recordActions,
    items: [{ label: t().toTable({ table: props.table.name }), icon: "table", href: v2Paths.table(props.base.id, props.table.id) }],
  });

  return (
    <GridsV2Frame
      base={props.base}
      bases={props.bases}
      current={props.table.id}
      menu={recordMenu()}
      live={
        props.liveCursor === undefined || fresh()
          ? undefined
          : {
              cursor: props.liveCursor,
              records: props.table.id,
              // the page shows the server's state again; unsaved changes keep it waiting until they are saved or gone
              refresh: async () => void (await refreshCurrentPath()),
            }
      }
    >
      <Pane
        label={heading()}
        scrollKey={`grids-record-${props.table.id}-${row()?.id ?? "neu"}`}
        // the record's tall head scrolls away with the column and leaves its line: name, facts and deeds (#5379)
        headScrolls
        head={
          <RecordHead
            name={heading()}
            mark={{ icon: "table", color: GRIDS_ACCENT }}
            meta={
              final() && row()?.finalised_at && named()[String(row()!.finalised_by)]
                ? t().finalisedBy({
                    record: props.table.recordName,
                    at: madeAt(String(row()!.finalised_at)),
                    by: by(row()!.finalised_by),
                  })
                : row()
                  ? t().createdBy({
                      record: props.table.recordName,
                      at: madeAt(String(row()!.created_at)),
                      by: by(row()!.created_by),
                    })
                  : props.table.name
            }
            facts={fresh() ? undefined : headFacts()}
            // a rule of the table that names no field stands in the head (mockup 5C); a field's problem at the field;
            // a finalised record says it is locked and how it is corrected (mockup 5B)
            note={
              refusal() && !refusal()?.field
                ? { tone: "bad", icon: "alert-circle", title: t().notSaved, text: refusal()!.message }
                : final()
                  ? { tone: "note", icon: "lock", title: t().locked, text: reversible() ? t().lockedReverse : t().lockedFinal }
                  : undefined
            }
            actions={
              <>
                <Show when={!fresh() && !locked()}>
                  <Button danger icon="trash" busy={remove.loading()} onClick={() => void remove.mutate()}>
                    {t().deleteRecord}
                  </Button>
                  {/* the record's main action (mockup v3); on the phone it stands in the foot instead */}
                  <Show when={props.table.finalise}>
                    <Button variant="primary" icon="lock" wideOnly busy={askFinalise.loading()} onClick={() => void askFinalise.mutate()}>
                      {t().finalise}
                    </Button>
                  </Show>
                </Show>
                <Show when={reversible()}>
                  <Button icon="arrow-back-up" busy={reverse.loading()} onClick={() => void reverse.mutate()}>
                    {t().reverse}
                  </Button>
                </Show>
                <Menu hosted label={recordMenu().label} items={recordMenu().items} />
              </>
            }
          />
        }
        // on the phone the save and the main action stand fixed at the window's bottom (mockup v3, 390)
        footPhoneOnly
        footFixed
        foot={
          <Show when={!locked()}>
            <Button busy={saveNow.loading()} disabled={!unsaved()} onClick={() => void saveNow.mutate()}>
              {t().save}
            </Button>
            <Show when={!fresh() && props.table.finalise}>
              <Button variant="primary" icon="lock" busy={askFinalise.loading()} onClick={() => void askFinalise.mutate()}>
                {t().finalise}
              </Button>
            </Show>
          </Show>
        }
      >
        <Pane.Split>
          <Pane label={v().fields}>
            <Canvas label={heading()}>
              <div class="gv-rec">
                <div class="gv-dmain">
                  <dl class="gv-fl">
                    {/* the original of a reversal shows only on the reversal itself */}
                    <For each={props.table.fields.filter((entry) => entry.name !== "reverses_id" || !empty(preview()[entry.name]))}>
                      {(entry) => (
                        <>
                          <dt>
                            <label for={`gv-f-${entry.name}`}>{labelOf(entry)}</label>
                          </dt>
                          <Value field={entry} />
                          <Show when={(entry.type !== "longtext" || !writable(entry)) && problemOf(entry)}>
                            {(problem) => (
                              <dd id={`gv-e-${entry.name}`} class="gv-ferr" role="alert">
                                <i class="ti ti-alert-circle" aria-hidden="true" />
                                {problem()}
                              </dd>
                            )}
                          </Show>
                        </>
                      )}
                    </For>
                  </dl>
                </div>
              </div>
            </Canvas>
          </Pane>
          <Show when={!fresh()}>
            <Pane label={t().history} width={{ min: 260, default: 340 }} side>
              <Canvas label={t().history}>
                <aside class="gv-dside" aria-label={t().history}>
                  <h2>
                    {t().history}
                    <Show when={props.changes > props.history.length}>
                      <Button variant="text" onClick={() => setAllHistory(true)}>
                        {t().allHistory({ count: props.changes })}
                      </Button>
                    </Show>
                  </h2>
                  <Digest
                    label={t().history}
                    timeline
                    activity={props.history.map((entry) => recordActivity(entry, props.table, t(), words()))}
                  />
                </aside>
              </Canvas>
            </Pane>
          </Show>
        </Pane.Split>
        <Show when={row()}>
          {(stored) => (
            <HistoryDialog
              base={props.base.id}
              table={props.table}
              record={stored().id as number}
              count={props.changes}
              timeZone={props.timeZone}
              open={allHistory()}
              onOpenChange={setAllHistory}
            />
          )}
        </Show>
        <Dialog
          title={t().finaliseQuestion({ record: props.table.recordName })}
          meta={summary()}
          open={finalising() !== undefined}
          onOpenChange={(open) => {
            if (!open && !finalise.loading()) setFinalising(undefined);
          }}
          foot={
            <>
              <Button onClick={() => setFinalising(undefined)} disabled={finalise.loading()}>
                {finalising()?.missing.length ? t().close : t().cancel}
              </Button>
              <Show when={!finalising()?.missing.length}>
                <Button
                  variant="primary"
                  disabled={!finalising()?.number}
                  busy={finalise.loading()}
                  onClick={() => {
                    const number = finalising()?.number;
                    if (number) void finalise.mutate(number);
                  }}
                >
                  {t().finalise}
                </Button>
              </Show>
            </>
          }
        >
          <Switch>
            <Match when={finalising()?.missing.length}>
              <Text type="body">{t().finaliseMissing({ fields: fieldList(finalising()!.missing) })}</Text>
            </Match>
            <Match when={finalising()?.failed}>
              <Notice tone="bad" actions={[{ label: t().retry, onClick: () => void readNumber() }]}>
                {t().nextNumberFailed}
              </Notice>
            </Match>
            <Match when={finalising()}>
              {(open) => (
                <>
                  <Show when={open().changed}>
                    <Notice tone="warn">{t().numberChanged}</Notice>
                  </Show>
                  {/* the number stands on a line of its own, "…" while it loads: the sentences never wrap differently, and the
                      dialog keeps its size */}
                  <Text type="body">{t().finaliseNumber}</Text>
                  <Text type="body" weight="strong">
                    {open().number ?? "…"}
                  </Text>
                  <Text type="body">{props.table.reversal ? t().finaliseThenReverse : t().finaliseThenLocked}</Text>
                </>
              )}
            </Match>
          </Switch>
        </Dialog>
        <Dialog
          title={v().editRow({ row: (editing()?.row ?? 0) + 1 })}
          open={editing() !== undefined}
          onOpenChange={(open) => {
            if (!open) closeRow();
          }}
          foot={
            <>
              <Button
                danger
                icon="trash"
                onClick={() => {
                  const open = editing();
                  if (open) removeItem(open.list, open.row);
                  closeRow();
                }}
              >
                {v().removeRow({ row: "" })}
              </Button>
              <Button variant="primary" onClick={applyRow}>
                {v().done}
              </Button>
            </>
          }
        >
          <Show when={editingList()}>
            {(list) => (
              <For each={gridColumns(list()).filter((entry) => !entry.computed)}>
                {(entry) => (
                  <Field label={entry.name} error={rowProblem(list(), entry)}>
                    <Show
                      when={entry.options}
                      fallback={
                        <Input
                          value={rowText()[entry.id] ?? ""}
                          inputMode={entry.number ? "decimal" : undefined}
                          onInput={(text) => typeInRow(entry.id, text)}
                        />
                      }
                    >
                      {(options) => (
                        <Select
                          options={choices(options())}
                          value={rowText()[entry.id] ?? ""}
                          onChange={(choice) => typeInRow(entry.id, choice)}
                        />
                      )}
                    </Show>
                  </Field>
                )}
              </For>
            )}
          </Show>
        </Dialog>
        <Show when={!locked()}>
          <UnsavedBar changes={{ count: unsaved, save, discard }} />
        </Show>
      </Pane>
    </GridsV2Frame>
  );
}
