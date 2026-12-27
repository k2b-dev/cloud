import { navigate } from "@k2b/ssr/nav";
import { downloadFileFromContent } from "@k2b/stdlib/browser";
import {
  Button,
  Dialog,
  Empty,
  Failed,
  Field,
  Icon,
  Illustration,
  Input,
  Kbd,
  Menu,
  type MenuEntry,
  Notice,
  Seam,
  SplitButton,
  Tabs,
  useLocale,
  useToast,
  VirtualTableBody,
} from "@k2b/ui/v2";
import { batch, createMemo, createSignal, createUniqueId, For, type JSX, Match, onCleanup, Show, Switch } from "solid-js";
import { v2Messages } from "../messages";
import type { FieldType } from "../model";
import { v2Paths } from "../paths";
import { SqlCallError, sqlApi } from "./api";
import { sqlMessages } from "./messages";
import {
  csvOf,
  type SavedSql,
  type SqlConsoleData,
  type SqlFieldInfo,
  type SqlOutcome,
  type SqlRun,
  type SqlTableInfo,
  withLineFeeds,
} from "./model";
import SqlEditor, { type SqlEditorHandle } from "./SqlEditor.port";

type Side = "tables" | "saved" | "history";
/** The least width of the side at which its three tabs show, and its default. */
const SIDE_MIN = 300;
/** How many fields that match a search stand under a table before a line offers the others. */
const FIRST_HITS = 5;
/** How long the tables follow a letter before the page gets a frame: each time twice as long, up to the longest. */
const FIRST_SLICE_MS = 40;
const LONGEST_SLICE_MS = 160;
/** What stands under a table's line. */
type TableLines = { open: boolean; fields: SqlFieldInfo[]; more: number };

export type SqlWorkspaceProps = {
  sidebar: number;
  onSidebarChange: (width: number) => void;
  data: SqlConsoleData;
  /** On the phone the side takes the place of the editor while it is open; the screen marks it on the drawing's root. */
  listed: boolean;
  onListed: (listed: boolean) => void;
  /** Opens the assistant's panel. */
  onAsk: () => void;
};
/** What stands under the editor, with the text that was run: once the editor holds another one, it is out of date. */
type Shown = (SqlOutcome | { outcome: "running"; since: number } | { outcome: "failed"; message: string }) & { sql: string };

const timeText = (iso: string, timeZone: string, locale: string) =>
  new Date(iso).toLocaleTimeString(locale, { timeZone, hour: "2-digit", minute: "2-digit" });
/** The day of something in the person's time zone as a list says it: today, yesterday, a weekday and day this year, else the date. */
const dayText = (iso: string, now: string, timeZone: string, locale: string, today: string, yesterday: string): string => {
  const dayOf = (date: Date) =>
    Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date));
  const at = new Date(iso);
  const days = Math.round((dayOf(new Date(now)) - dayOf(at)) / 86_400_000);
  if (days === 0) return today;
  if (days === 1) return yesterday;
  const year = (date: Date) => new Intl.DateTimeFormat("en", { timeZone, year: "numeric" }).format(date);
  if (days > 1 && year(at) === year(new Date(now)))
    return at.toLocaleDateString(locale, { timeZone, weekday: "short", day: "2-digit", month: "2-digit" });
  return at.toLocaleDateString(locale, { timeZone, day: "2-digit", month: "2-digit", year: "numeric" });
};

/** A text value that reads better in figures of one width: dates, times, numbers with a prefix such as "RE-2026-00171". */
const monoText = (value: string) => /^\d{4}-\d{2}-\d{2}/.test(value) || /^[A-Z]{1,5}-\d/.test(value);

/** The first line of a query that is not a comment: how the list of runs names one without a name. */
const firstLine = (sql: string) =>
  sql
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("--")) ?? sql.trim();

/** The name a query gives itself in a first comment line, such as "-- Umsatz je Monat". */
const nameFromComment = (sql: string) => /^\s*--\s*(.+)/.exec(sql)?.[1]?.trim().slice(0, 120) ?? "";

/**
 * The drawing of a base's SQL console: the query in an editor over the result, and beside them the base's tables, the
 * person's saved queries and their last runs (mockup cloud/werkstatt-dezember v6, `?s=sql`; the editor's own area and
 * the words of the query from cloud-dev/grids-v2-gesamt v3, sql.html). It reads only; the server keeps the runs and the
 * saved queries per person, so a reload starts from the open saved query or the last run. The screen
 * (`SqlConsole.tsx`) places it in its Canvas.
 */
export default function SqlWorkspace(props: SqlWorkspaceProps) {
  const locale = useLocale();
  const t = () => sqlMessages.resolve([locale()]).t;
  const v = () => v2Messages.resolve([locale()]).t;
  const toast = useToast();

  // the editor and the server count places in one text: its line ends are line feeds from the start
  const [text, setText] = createSignal(withLineFeeds(props.data.text));
  const [saved, setSaved] = createSignal<SavedSql[]>(props.data.saved.items);
  // where the next page of saved queries begins, counted in the server's order (the last changed first)
  const [savedNext, setSavedNext] = createSignal(props.data.saved.next);
  const [runs, setRuns] = createSignal<SqlRun[]>(props.data.runs.items);
  const [runsNext, setRunsNext] = createSignal(props.data.runs.next);
  const [openId, setOpenId] = createSignal<string | null>(props.data.open?.id ?? null);
  // the open saved query when it stands past the pages read so far; it is in no page yet
  const [beyond, setBeyond] = createSignal<SavedSql | null>(
    props.data.open && !props.data.saved.items.some((item) => item.id === props.data.open!.id) ? props.data.open : null,
  );
  const [fresh, setFresh] = createSignal<string | null>(null);
  const [shown, setShown] = createSignal<Shown | null>(null);
  const [side, setSide] = createSignal<Side>("tables");
  const [naming, setNaming] = createSignal(false);
  const [name, setName] = createSignal("");
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [renamed, setRenamed] = createSignal("");
  const [now, setNow] = createSignal(Date.now());
  // the last run could not be read into the history: the list says so and offers it again
  const [runsStale, setRunsStale] = createSignal(false);
  const [runsLoading, setRunsLoading] = createSignal(false);
  let editor: SqlEditorHandle | undefined;
  let column: HTMLElement | undefined;
  let running: AbortController | undefined;
  // the run whose answer the console waits for; an answer to an older one is dropped
  let runId = 0;
  // the same for the history: of two answers on their way, only the later one counts
  let runsId = 0;
  // the text as it came into the editor; what differs from it was typed here
  let loaded = withLineFeeds(props.data.text);

  const open = createMemo(() => saved().find((item) => item.id === openId()) ?? (beyond()?.id === openId() ? beyond() : null));
  const changed = () => !!open() && withLineFeeds(open()!.sql) !== text();
  // a saved query made or changed goes first in the server's order: the pages read so far grow by one there
  const shiftNext = (by: number) => setSavedNext((next) => (next === null ? null : next + by));
  // the answer belongs to a text the editor no longer holds
  const outdated = () => {
    const s = shown();
    return s !== null && s.outcome !== "running" && s.sql !== text();
  };
  const problem = () => {
    const s = shown();
    return s?.outcome === "error" && !outdated() ? s.problem : null;
  };

  // the address names the open saved query, so a reload opens it again
  const remember = (id: string | null) => {
    setOpenId(id);
    navigate(v2Paths.sql(props.data.baseId, id ?? undefined), { scroll: "manual", replace: true });
  };

  const typeOf = (field: SqlFieldInfo): string => {
    const kind = field.kind;
    const word =
      kind === "id" || kind === "state" || kind === "stamp" || kind === "formula"
        ? t().kind(kind)
        : kind === "reference" && field.target
          ? t().refTo({ table: field.target })
          : v().type((kind === "refsum" ? "sum" : kind) as FieldType);
    const unit = field.json
      ? t().kind("json")
      : field.scale
        ? field.currency && field.scale === 2
          ? t().cents2
          : t().digits({ count: field.scale })
        : undefined;
    return unit ? `${word} · ${unit}` : word;
  };

  const refreshRuns = async () => {
    const id = ++runsId;
    setRunsLoading(true);
    try {
      const page = await sqlApi.runs(props.data.baseId);
      if (id !== runsId) return;
      batch(() => {
        setRuns(page.items);
        setRunsNext(page.next);
        setRunsStale(false);
      });
    } catch {
      if (id === runsId) setRunsStale(true);
    } finally {
      if (id === runsId) setRunsLoading(false);
    }
  };

  const run = async () => {
    if (running) return;
    const controller = new AbortController();
    running = controller;
    const id = ++runId;
    const sql = text();
    setShown({ outcome: "running", since: Date.now(), sql });
    const ticker = setInterval(() => setNow(Date.now()), 100);
    try {
      const outcome = await sqlApi.run(props.data.baseId, sql, controller.signal);
      if (id !== runId) return;
      setShown({ ...outcome, sql });
      void refreshRuns();
    } catch (error) {
      if (id !== runId) return;
      if (controller.signal.aborted) setShown(null);
      else
        setShown({
          outcome: "failed",
          sql,
          message: error instanceof SqlCallError && error.status === 503 ? t().busy : t().runFailed,
        });
    } finally {
      clearInterval(ticker);
      if (running === controller) running = undefined;
    }
  };
  const stop = () => running?.abort();
  // another query comes into the editor: the run of the one before ends, and its answer no longer counts
  const leave = () => {
    running?.abort();
    running = undefined;
    runId++;
  };
  onCleanup(stop);

  const rowsOfShown = () => {
    const s = shown();
    return s?.outcome === "rows" && !outdated() ? s.rows.length : null;
  };

  const [saving, setSaving] = createSignal(false);
  const save = async () => {
    if (saving()) return;
    const current = open();
    setSaving(true);
    try {
      if (current && changed()) {
        const next = await sqlApi.change(props.data.baseId, current.id, { sql: text(), rows: rowsOfShown() });
        batch(() => {
          // a query from past the pages read so far now stands first, in front of them
          if (!saved().some((item) => item.id === next.id)) shiftNext(1);
          setBeyond(null);
          setSaved((all) => [next, ...all.filter((item) => item.id !== next.id)]);
        });
        loaded = withLineFeeds(next.sql);
        return;
      }
      const made = await sqlApi.save(props.data.baseId, { name: name().trim(), sql: text(), rows: rowsOfShown() });
      batch(() => {
        setSaved((all) => [made, ...all]);
        shiftNext(1);
        setFresh(made.id);
        setNaming(false);
        setSide("saved");
      });
      loaded = withLineFeeds(made.sql);
      remember(made.id);
    } catch (error) {
      toast(error instanceof SqlCallError && error.status === 409 ? t().full : t().saveFailed, { status: "bad" });
    } finally {
      setSaving(false);
    }
  };

  const rename = async (item: SavedSql, next: string) => {
    setRenaming(null);
    const trimmed = next.trim();
    if (!trimmed || trimmed === item.name) return;
    try {
      const changedItem = await sqlApi.change(props.data.baseId, item.id, { name: trimmed });
      setSaved((all) => all.map((one) => (one.id === item.id ? changedItem : one)));
    } catch {
      toast(t().saveFailed, { status: "bad" });
    }
  };

  const forget = async (item: SavedSql) => {
    try {
      await sqlApi.forget(props.data.baseId, item.id);
    } catch {
      toast(t().saveFailed, { status: "bad" });
      return;
    }
    batch(() => {
      // one of the pages read so far is gone: the next page begins one earlier, or one entry would be skipped
      if (saved().some((one) => one.id === item.id)) shiftNext(-1);
      setSaved((all) => all.filter((one) => one.id !== item.id));
    });
    if (openId() === item.id) remember(null);
    toast(t().deleted({ name: item.name }), {
      undo: async () => {
        const back = await sqlApi.save(props.data.baseId, { name: item.name, sql: item.sql, rows: item.rows });
        batch(() => {
          setSaved((all) => [back, ...all]);
          shiftNext(1);
        });
      },
    });
  };

  // a list comes in pages within a byte budget: the next page follows on request, without entries already shown
  const more = async (which: "saved" | "runs") => {
    const after = which === "saved" ? savedNext() : runsNext();
    if (after === null) return;
    try {
      if (which === "saved") {
        const page = await sqlApi.saved(props.data.baseId, after);
        batch(() => {
          setSaved((all) => [...all, ...page.items.filter((item) => !all.some((one) => one.id === item.id))]);
          setSavedNext(page.next);
        });
      } else {
        const page = await sqlApi.runs(props.data.baseId, after);
        batch(() => {
          setRuns((all) => [...all, ...page.items.filter((item) => !all.some((one) => one.id === item.id))]);
          setRunsNext(page.next);
        });
      }
    } catch {
      toast(t().moreFailed, { status: "bad" });
    }
  };

  /** What was typed here and stands nowhere else: not run, not saved, so another query in its place would lose it. */
  const unkept = () => {
    const now = text();
    return now.trim() !== "" && now !== loaded && ![...runs(), ...saved()].some((item) => withLineFeeds(item.sql) === now);
  };
  const load = async (sql: string, id: string | null) => {
    const next = withLineFeeds(sql);
    if (
      next !== text() &&
      unkept() &&
      !(await Dialog.confirm({
        title: t().replaceQuestion,
        description: t().replaceText,
        confirm: t().replace,
        cancel: t().cancel,
        danger: true,
      }))
    )
      return;
    leave();
    loaded = next;
    batch(() => {
      setText(next);
      setShown(null);
      props.onListed(false);
    });
    remember(id);
    editor?.focus();
  };

  // a name from the side goes in where the caret stands, as if it were typed
  const insertName = (word: string) => {
    props.onListed(false);
    editor?.insert(word);
  };
  // on the phone the side stands in the place of the editor: the focus goes with it, and back to the button that opened it
  let sideWay: HTMLElement | undefined;
  const openSide = () => {
    props.onListed(true);
    column?.querySelector<HTMLElement>("button[aria-current]")?.focus({ preventScroll: true });
  };
  const closeSide = () => {
    props.onListed(false);
    sideWay?.querySelector("button")?.focus({ preventScroll: true });
  };

  const useSuggestion = (p: { line?: number; column?: number; name?: string; suggestion?: string }) => {
    if (!p.line || !p.column || !p.name || !p.suggestion) return;
    const offset = editor?.goTo(p.line, p.column);
    if (offset === undefined) return;
    const word = text().slice(offset, offset + p.name.length);
    if (word.toLowerCase() !== p.name.toLowerCase()) return;
    setText(text().slice(0, offset) + p.suggestion + text().slice(offset + p.name.length));
    setShown(null);
  };

  const csv = () => {
    const s = shown();
    if (s?.outcome !== "rows") return;
    downloadFileFromContent(`﻿${csvOf(s.columns, s.rows)}`, `${props.data.baseName}.csv`, "text/csv;charset=utf-8");
  };

  const qname = () => (
    <span class="qname" classList={{ draft: !open() || changed() }}>
      {/* a saved query's star is filled: the icon font has no filled glyph, so the shape is drawn */}
      <Show when={open()} fallback={<Icon name="star" />}>
        <svg class="qname-star" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 17.75l-6.172 3.245l1.179 -6.873l-5 -4.867l6.9 -1l3.086 -6.253l3.086 6.253l6.9 1l-5 4.867l1.179 6.873z" />
        </svg>
      </Show>
      <span class="qname-text">{open()?.name ?? t().newQuery}</span>
      <Show when={changed()}>
        <span class="qname-changed"> · {t().changed}</span>
      </Show>
    </span>
  );

  // the other ways beside "Ausführen": the assistant looks at the query, and the query is kept (a new one by a name,
  // the open one with its change; unchanged, there is nothing to keep)
  const moreWays = (): MenuEntry[] => {
    const ways: MenuEntry[] = [];
    const assistant = props.data.assistant;
    if (assistant) ways.push({ label: t().askWith({ name: assistant.label }), icon: "sparkles", accent: "violet", onClick: props.onAsk });
    ways.push(
      open()
        ? {
            label: t().saveChange,
            icon: "star",
            disabled: !changed(),
            description: changed() ? undefined : t().unchanged,
            onClick: () => void save(),
          }
        : {
            label: t().save,
            icon: "star",
            onClick: () => {
              setName(nameFromComment(text()));
              setNaming(true);
            },
          },
    );
    return ways;
  };

  // ⌘↵ or Ctrl+↵ in the editor runs the query as well; while it runs, the main way stops it
  const runButton = () => (
    <SplitButton
      variant={shown()?.outcome === "running" ? "secondary" : "primary"}
      action={
        shown()?.outcome === "running"
          ? { label: t().stop, icon: "player-stop", onClick: stop }
          : { label: t().run, icon: "player-play", onClick: () => void run() }
      }
      items={moreWays()}
      label={t().moreActions}
    />
  );

  const seconds = (since: number) =>
    Math.max(0, (now() - since) / 1000).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  const scaledHint = () => {
    const s = shown();
    if (s?.outcome !== "rows") return null;
    const scaled = s.columns.filter((c) => c.scale);
    if (!scaled.length) return null;
    return scaled.every((c) => c.currency && c.scale === 2) ? t().cents : t().scaled;
  };

  /** The result's line: its name, what it is, and at its end the CSV. */
  const resultHead = (meta: JSX.Element, end?: JSX.Element) => (
    <div class="sq-meta">
      <b>{t().resultTable}</b>
      <span class="sq-facts">{meta}</span>
      {end}
    </div>
  );

  /** What an answer is. One to the text before an edit says so first: where the line is short, its end is cut, never this. */
  const facts = (words: string) => (
    <>
      <Show when={outdated()}>
        <span class="sq-old">{t().outdated}</span>
        {" · "}
      </Show>
      {words}
    </>
  );

  const result = (): JSX.Element => (
    <Switch
      fallback={
        <div class="sq-state">
          <Empty illustration={<Illustration name="welcome" />} text={t().emptyText} />
        </div>
      }
    >
      <Match when={shown()?.outcome === "running" && (shown() as { since: number })}>
        {(state) => (
          <>
            {resultHead(
              <span class="sq-running" role="status">
                <span class="spin" aria-hidden="true" />
                {t().running({ seconds: seconds(state().since) })}
              </span>,
            )}
            <div class="sq-tbl" aria-hidden="true">
              <table class="sq-skel">
                <tbody>
                  <For each={[1, 2, 3, 4]}>
                    {(row) => (
                      <tr class={`r${row}`}>
                        <td class="idx" />
                        <td>
                          <span />
                        </td>
                        <td>
                          <span />
                        </td>
                        <td class="num">
                          <span />
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          </>
        )}
      </Match>
      <Match when={shown()?.outcome === "failed" && (shown() as { message: string })}>
        {(state) => (
          <div class="sq-state">
            <Failed illustration={<Illustration name="error" />} text={state().message} onRetry={() => void run()} />
          </div>
        )}
      </Match>
      <Match when={shown()?.outcome === "error" && (shown() as Extract<SqlOutcome, { outcome: "error" }>)}>
        {(state) => (
          <>
            {resultHead(facts(t().notRun({ ms: state().ms })))}
            <div class="sq-err" role="alert">
              <Icon name="alert-circle" />
              <div>
                <b>{t().problem(state().problem)}</b>
                <Show when={!outdated() && state().problem.suggestion}>
                  {(suggestion) => (
                    <>
                      <br />
                      {t().didYouMean} <code>{suggestion()}</code>?{" "}
                      <button type="button" class="lnk" onClick={() => useSuggestion(state().problem)}>
                        {t().insert}
                      </button>
                      <Show when={state().problem.line}>
                        {" · "}
                        <button
                          type="button"
                          class="lnk sq-wide"
                          onClick={() => editor?.goTo(state().problem.line ?? 1, state().problem.column ?? 1)}
                        >
                          {t().goTo}
                        </button>
                      </Show>
                    </>
                  )}
                </Show>
              </div>
            </div>
          </>
        )}
      </Match>
      <Match when={shown()?.outcome === "rows" && (shown() as Extract<SqlOutcome, { outcome: "rows" }>)}>
        {(state) => (
          <>
            {resultHead(
              facts(
                (state().truncated ? t().cutMeta : t().resultMeta)({ rows: state().rows.length, ms: state().ms, bytes: state().bytes }),
              ),
              <Button variant="ghost" icon="file-type-csv" label={t().csv} onClick={csv} />,
            )}
            <Show when={state().truncated}>
              {(cut) => (
                <Notice
                  tone="warn"
                  title={cut() === "bytes" ? t().cutBytes({ rows: state().rows.length }) : t().cutTime({ rows: state().rows.length })}
                >
                  {t().cutHint} {t().exportBase}.
                </Notice>
              )}
            </Show>
            {/* a keyboard reaches the table to scroll it sideways and down */}
            <div class="sq-tbl" tabIndex={0} role="region" aria-label={t().resultTable}>
              <table aria-rowcount={state().rows.length + 1}>
                <thead>
                  <tr>
                    <th class="idx sq-wide">#</th>
                    <For each={state().columns}>
                      {(column) => (
                        <th title={column.name} classList={{ num: column.type === "INTEGER" || column.type === "REAL" }}>
                          {column.name}{" "}
                          <Show when={column.type}>
                            <span class="ty sq-wide">{column.type}</span>
                          </Show>
                        </th>
                      )}
                    </For>
                  </tr>
                </thead>
                {/* SQL can return identical rows. Their ordinals are permanent within this immutable run. */}
                <VirtualTableBody
                  items={state().rows.map((values, ordinal) => ({ key: `${runId}:${ordinal}`, values }))}
                  rowKey={(row) => row.key}
                  columns={state().columns.length + 1}
                  estimate={() => 40}
                  row={(row, index) => (
                    <tr>
                      <td class="idx sq-wide">{index() + 1}</td>
                      <For each={row().values}>
                        {(value) => (
                          <td
                            title={typeof value === "string" ? value : undefined}
                            classList={{
                              num: typeof value === "number",
                              mono: typeof value === "string" && monoText(value),
                            }}
                          >
                            <Show when={value !== null} fallback={<span class="nul">NULL</span>}>
                              {typeof value === "string" || typeof value === "number" ? String(value) : JSON.stringify(value)}
                            </Show>
                          </td>
                        )}
                      </For>
                    </tr>
                  )}
                />
              </table>
            </div>
          </>
        )}
      </Match>
    </Switch>
  );

  // --- the side: tables, saved queries, history -------------------------------------------------------------------

  const [find, setFind] = createSignal("");
  let findField: HTMLElement | undefined;
  const term = () => find().trim().toLowerCase();
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set(props.data.tables[0] ? [props.data.tables[0].name] : []));
  // the fields a search meant, by table; a table without any was found by its own name
  const hits = createMemo(() => {
    const word = term();
    const all = new Map<string, SqlFieldInfo[]>();
    if (word)
      for (const table of props.data.tables) {
        const fields = table.fields.filter((field) => field.name.includes(word));
        if (fields.length) all.set(table.name, fields);
      }
    return all;
  });
  // a search opens the tables with a field it meant and leaves one found by its name closed; what the person opens or
  // closes meanwhile (`turned`) and where they asked for all fields (`whole`) holds until the next letter
  const [turned, setTurned] = createSignal<ReadonlySet<string>>(new Set());
  const [whole, setWhole] = createSignal<ReadonlySet<string>>(new Set());
  const treeId = createUniqueId();
  // A letter in the search changes lines under every table, and WebKit takes about a millisecond for each element that
  // comes or goes. So the tables up to `reach` follow at once and the others slice by slice, and the page stays free.
  const [reach, setReach] = createSignal(Number.POSITIVE_INFINITY);
  let nextFrame = 0;
  const follow = (slice: number) => {
    const until = performance.now() + slice;
    const all = found().length;
    let done = reach();
    while (done < all) {
      setReach(++done);
      if (performance.now() >= until) break;
    }
    if (done < all) nextFrame = requestAnimationFrame(() => follow(Math.min(slice * 2, LONGEST_SLICE_MS)));
    else setReach(Number.POSITIVE_INFINITY);
  };
  const search = (next: string) => {
    cancelAnimationFrame(nextFrame);
    batch(() => {
      setReach(0);
      setFind(next);
      setTurned(new Set<string>());
      setWhole(new Set<string>());
    });
    follow(FIRST_SLICE_MS);
  };
  // the server renders the console too and has no frames to cancel
  onCleanup(() => {
    if (nextFrame) cancelAnimationFrame(nextFrame);
  });
  const isOpen = (name: string) => (term() ? hits().has(name) !== turned().has(name) : expanded().has(name));
  const toggle = (name: string) =>
    (term() ? setTurned : setExpanded)((all) => {
      const next = new Set(all);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  const named = (table: SqlTableInfo) => table.name.includes(term()) || table.label.toLowerCase().includes(term());
  const found = createMemo(() =>
    term() ? props.data.tables.filter((table) => hits().has(table.name) || named(table)) : props.data.tables,
  );
  /** The full words for a line of a field whose name and type are cut beside each other. */
  const fullOf = (field: SqlFieldInfo, words: string) => (field.name.length + typeOf(field).length > 28 ? words : undefined);

  const tablesPane = () => (
    <Show
      when={props.data.tables.length > 0}
      fallback={
        <div class="sq-state">
          <Empty illustration={<Illustration name="welcome" />} text={t().noTables} />
        </div>
      }
    >
      <div class="sq-find">
        <Input
          type="search"
          label={t().findTable}
          placeholder={t().findTable}
          value={find()}
          ref={(field) => {
            findField = field;
          }}
          onInput={search}
        />
      </div>
      <Show
        when={found().length > 0}
        fallback={
          <div class="sq-state">
            <Empty
              illustration={<Illustration name="search" />}
              text={t().noMatches}
              inlineAction={{
                label: t().clearSearch,
                onClick: () => {
                  search("");
                  // the button leaves with the state: the focus goes on to the field it emptied
                  findField?.focus({ preventScroll: true });
                },
              }}
            />
          </div>
        }
      >
        <div class="sq-tree" aria-busy={reach() < Number.POSITIVE_INFINITY ? "true" : undefined}>
          <For each={found()}>
            {(table: SqlTableInfo, index) => {
              // a search shows the fields it meant, at most a few of them until the person asks for all; a single one
              // more stands in the place of the line that would offer it
              const lines = createMemo<TableLines>(
                (before) => {
                  if (index() >= reach()) return before;
                  const meant = hits().get(table.name) ?? table.fields;
                  const short = hits().has(table.name) && !whole().has(table.name) && meant.length > FIRST_HITS + 1;
                  return {
                    open: isOpen(table.name),
                    fields: short ? meant.slice(0, FIRST_HITS) : meant,
                    more: short ? meant.length - FIRST_HITS : 0,
                  };
                },
                { open: false, fields: [], more: 0 },
              );
              const open = () => lines().open;
              const id = `${treeId}-${table.name}`;
              return (
                <>
                  {/* the line opens and closes the table; its name as SQL writes it goes into the query */}
                  <div class="tb">
                    <button
                      type="button"
                      class="tb-open"
                      aria-expanded={open()}
                      aria-controls={open() ? id : undefined}
                      title={table.label.length > 14 ? table.label : undefined}
                      onClick={() => toggle(table.name)}
                    >
                      <Icon name="table" />
                      <b>{table.label}</b>
                    </button>
                    <button
                      type="button"
                      class="tb-name"
                      title={table.name.length > 14 ? table.name : undefined}
                      aria-label={t().insertName({ name: table.name })}
                      onClick={() => insertName(table.name)}
                    >
                      {table.name}
                    </button>
                    <span class="tb-chev" aria-hidden="true">
                      <Icon name={open() ? "chevron-up" : "chevron-down"} />
                    </span>
                  </div>
                  <Show when={open()}>
                    <div id={id} role="group" aria-label={table.label}>
                      <For each={lines().fields}>
                        {(field) => (
                          <button type="button" class="fl" onClick={() => insertName(field.name)}>
                            <span class="fl-name" title={fullOf(field, field.name)}>
                              {field.name}
                            </span>
                            <span class="fl-type" title={fullOf(field, typeOf(field))}>
                              {typeOf(field)}
                            </span>
                          </button>
                        )}
                      </For>
                      <Show when={lines().more}>
                        <button
                          type="button"
                          class="fl fl-more"
                          onClick={(event) => {
                            const group = event.currentTarget.parentElement;
                            setWhole((all) => new Set(all).add(table.name));
                            // the line leaves: the focus goes on to the first field that came in its place
                            group?.querySelectorAll("button")[FIRST_HITS]?.focus({ preventScroll: true });
                          }}
                        >
                          {t().moreFields({ count: lines().more })}
                        </button>
                      </Show>
                    </div>
                  </Show>
                </>
              );
            }}
          </For>
        </div>
      </Show>
    </Show>
  );

  const savedMenu = (item: SavedSql): MenuEntry[] => [
    {
      label: t().rename,
      icon: "pencil",
      onClick: () => {
        setRenamed(item.name);
        setRenaming(item.id);
      },
    },
    { label: t().delete, icon: "trash", danger: true, onClick: () => void forget(item) },
  ];

  const savedPane = () => (
    <div class="sq-hist">
      <Show
        when={saved().length > 0}
        fallback={
          <div class="sq-state">
            <Empty illustration={<Illustration name="welcome" />} text={t().savedEmpty} />
          </div>
        }
      >
        <For each={saved()}>
          {(item) => (
            <Show
              when={renaming() === item.id}
              fallback={
                <div class="h sv" classList={{ on: item.id === openId(), fresh: item.id === fresh() }}>
                  <button type="button" class="sv-open" onClick={() => void load(item.sql, item.id)}>
                    <span class="nm" title={item.name.length > 60 ? item.name : undefined}>
                      {item.name}
                    </span>
                    <span class="w">
                      {t().savedMeta({
                        when:
                          item.id === fresh()
                            ? t().justSaved
                            : dayText(
                                item.updatedAt,
                                props.data.now,
                                props.data.timeZone,
                                locale(),
                                timeText(item.updatedAt, props.data.timeZone, locale()),
                                t().yesterday,
                              ),
                        rows: item.rows,
                      })}
                    </span>
                  </button>
                  <span class="hm">
                    <Menu label={t().moreFor({ name: item.name })} items={savedMenu(item)} />
                  </span>
                </div>
              }
            >
              <form
                class="h sv edit"
                onSubmit={(event) => {
                  event.preventDefault();
                  void rename(item, renamed());
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return;
                  // it ends the renaming alone: the phone's side stays open
                  event.preventDefault();
                  setRenaming(null);
                }}
              >
                <Field label={t().rename}>
                  <Input value={renamed()} onInput={setRenamed} />
                </Field>
              </form>
            </Show>
          )}
        </For>
        <Show when={savedNext() !== null}>
          <div class="sq-more">
            <Button variant="ghost" icon="chevron-down" onClick={() => void more("saved")}>
              {t().loadMore}
            </Button>
          </div>
        </Show>
        <p class="sq-note">{t().savedOnlyYou}</p>
      </Show>
    </div>
  );

  // the runs by day; one of this visit may be younger than the page
  const days = createMemo(() => {
    const newest = runs()[0]?.at ?? "";
    const now = newest > props.data.now ? newest : props.data.now;
    const groups: { day: string; runs: SqlRun[] }[] = [];
    for (const item of runs()) {
      const day = dayText(item.at, now, props.data.timeZone, locale(), t().today, t().yesterdayTitle);
      const last = groups.at(-1);
      if (last?.day === day) last.runs.push(item);
      else groups.push({ day, runs: [item] });
    }
    return groups;
  });
  // a run is named as its query names itself or as it was saved, else by its first line
  const runName = (sql: string) =>
    nameFromComment(sql) || saved().find((item) => withLineFeeds(item.sql) === withLineFeeds(sql))?.name || firstLine(sql).slice(0, 120);

  const historyPane = () => (
    <div class="sq-hist">
      <Show when={runsStale()}>
        <Notice tone="bad" actions={[{ label: t().retry, busy: runsLoading(), onClick: () => void refreshRuns() }]}>
          {t().runsFailed}
        </Notice>
      </Show>
      <Show
        when={runs().length > 0}
        fallback={
          <div class="sq-state">
            <Empty illustration={<Illustration name="welcome" />} text={t().historyEmpty} />
          </div>
        }
      >
        <For each={days()}>
          {(group) => (
            <div role="group" aria-label={group.day}>
              <div class="sq-day" aria-hidden="true">
                {group.day}
              </div>
              <For each={group.runs}>
                {(item) => {
                  const failed = item.summary.outcome === "error";
                  return (
                    <button
                      type="button"
                      class="h run"
                      classList={{ on: withLineFeeds(item.sql) === text() }}
                      aria-current={withLineFeeds(item.sql) === text() ? "true" : undefined}
                      title={firstLine(item.sql).slice(0, 400)}
                      onClick={() => void load(item.sql, null)}
                    >
                      <Icon name={failed ? "alert-circle" : "history"} tone={failed ? "bad" : undefined} />
                      <span class="run-name">{runName(item.sql)}</span>
                      <time class="w" datetime={item.at}>
                        {timeText(item.at, props.data.timeZone, locale())}
                      </time>
                      <span class="w run-facts">
                        {item.summary.outcome === "rows"
                          ? t().runRows({ rows: item.summary.rows, ms: item.summary.ms, cut: item.summary.truncated })
                          : t().runError({ line: item.summary.line })}
                      </span>
                    </button>
                  );
                }}
              </For>
            </div>
          )}
        </For>
        <Show when={runsNext() !== null}>
          <div class="sq-more">
            <Button variant="ghost" icon="chevron-down" onClick={() => void more("runs")}>
              {t().loadMore}
            </Button>
          </div>
        </Show>
        <p class="sq-note">{t().historyText}</p>
      </Show>
    </div>
  );

  return (
    <>
      <div class="sq-main">
        <div class="sq-bar">
          {qname()}
          <span class="sp" />
          <span class="sq-narrow" ref={sideWay}>
            <Button variant="ghost" icon="table" label={t().sideTabs} onClick={openSide} />
          </span>
          {runButton()}
          <span class="sq-wide sq-keys">
            <Kbd keys="mod+enter" />
          </span>
        </div>
        <SqlEditor
          text={text()}
          onText={(next) => {
            setText(next);
            if (shown()?.outcome === "error") setShown(null);
          }}
          tables={props.data.tables}
          problem={problem()}
          label={t().editor}
          typeOf={typeOf}
          tableWord={t().table}
          fieldsOf={t().fieldsOf}
          names={t().names}
          namesKeys={t().namesKeys}
          onRun={() => void run()}
          ref={(handle) => {
            editor = handle;
          }}
        />
        <div class="sq-res">{result()}</div>
        {/* how the values read, and what a run may bring at most */}
        <div class="sq-foot">
          <span>{scaledHint()}</span>
          <span>{t().limit}</span>
        </div>
      </div>
      <Seam
        label={t().sideTabs}
        after
        min={SIDE_MIN}
        reset={SIDE_MIN}
        value={props.sidebar}
        onChange={props.onSidebarChange}
        max={(row) => Math.max(SIDE_MIN, row.clientWidth - 401)}
      />
      <aside
        class="sq-side"
        aria-label={t().sideTabs}
        ref={column}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !props.listed || event.defaultPrevented) return;
          event.preventDefault();
          closeSide();
        }}
      >
        <div class="sq-seg">
          <Tabs
            label={t().sideTabs}
            items={[
              { label: t().tables, icon: "table", current: side() === "tables", onClick: () => setSide("tables") },
              { label: t().saved, icon: "star", current: side() === "saved", onClick: () => setSide("saved") },
              { label: t().history, icon: "history", current: side() === "history", onClick: () => setSide("history") },
            ]}
          />
          <span class="sq-narrow">
            <Button variant="ghost" icon="x" label={t().backToEditor} onClick={closeSide} />
          </span>
        </div>
        <div class="sq-side-body">
          <Switch>
            <Match when={side() === "tables"}>{tablesPane()}</Match>
            <Match when={side() === "saved"}>{savedPane()}</Match>
            <Match when={side() === "history"}>{historyPane()}</Match>
          </Switch>
        </div>
      </aside>
      <Dialog
        title={t().saveTitle}
        mark={{ icon: "star" }}
        open={naming()}
        onOpenChange={setNaming}
        busy={saving()}
        foot={
          <>
            <Button variant="ghost" disabled={saving()} onClick={() => setNaming(false)}>
              {t().cancel}
            </Button>
            <Button variant="primary" busy={saving()} disabled={!name().trim()} onClick={() => void save()}>
              {t().save}
            </Button>
          </>
        }
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (name().trim()) void save();
          }}
        >
          <Field label={t().name}>
            <Input value={name()} onInput={setName} />
          </Field>
        </form>
      </Dialog>
    </>
  );
}
