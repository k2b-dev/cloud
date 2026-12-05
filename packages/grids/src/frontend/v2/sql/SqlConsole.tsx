import { openPanel } from "@k2b/cloud/browser/panel";
import { downloadFileFromContent } from "@k2b/stdlib/browser";
import {
  Button,
  Canvas,
  Dialog,
  Field,
  Icon,
  Input,
  Kbd,
  Mark,
  Menu,
  type MenuEntry,
  Popover,
  Tabs,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { batch, createMemo, createSignal, For, type JSX, Match, onCleanup, Show, Switch } from "solid-js";
import GridsV2Frame, { SQL } from "../_frame/GridsV2Frame";
import type { BaseLink, BaseView } from "../bases/api";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import { v2Messages } from "../messages";
import type { FieldType } from "../model";
import { GRIDS_ACCENT, v2Paths } from "../paths";
import { SqlCallError, sqlApi } from "./api";
import { sqlMessages } from "./messages";
import {
  csvOf,
  ROWS_SHOWN,
  type SavedSql,
  type SqlConsoleData,
  type SqlFieldInfo,
  type SqlOutcome,
  type SqlRun,
  type SqlTableInfo,
} from "./model";
import SqlEditor from "./SqlEditor";

export type SqlConsoleProps = { base: BaseView; bases: readonly BaseLink[]; data: SqlConsoleData };

type Side = "tables" | "saved" | "history";
type Shown = SqlOutcome | { outcome: "running"; since: number } | { outcome: "failed"; message: string } | null;

const FIELDS_SHOWN = 10;

/** When something was, as a list says it, in the person's time zone: the time today, "gestern", a weekday and day this year, else the date. */
const whenText = (iso: string, now: string, timeZone: string, locale: string, yesterday: string): string => {
  const dayOf = (date: Date) =>
    Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date));
  const at = new Date(iso);
  const days = Math.round((dayOf(new Date(now)) - dayOf(at)) / 86_400_000);
  if (days === 0) return at.toLocaleTimeString(locale, { timeZone, hour: "2-digit", minute: "2-digit" });
  if (days === 1) return yesterday;
  const year = (date: Date) => new Intl.DateTimeFormat("en", { timeZone, year: "numeric" }).format(date);
  if (days > 1 && year(at) === year(new Date(now)))
    return at.toLocaleDateString(locale, { timeZone, weekday: "short", day: "2-digit", month: "2-digit" });
  return at.toLocaleDateString(locale, { timeZone, day: "2-digit", month: "2-digit", year: "numeric" });
};

/** A text value that reads better in figures of one width: dates, times, numbers with a prefix such as "RE-2026-00171". */
const monoText = (value: string) => /^\d{4}-\d{2}-\d{2}/.test(value) || /^[A-Z]{1,5}-\d/.test(value);

/** The first line of a query that is not a comment, for the list of runs. */
const firstLine = (sql: string) =>
  sql
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("--")) ?? sql.trim();

/** The name a query gives itself in a first comment line, such as "-- Umsatz je Monat". */
const nameFromComment = (sql: string) => /^\s*--\s*(.+)/.exec(sql)?.[1]?.trim().slice(0, 120) ?? "";

/**
 * A base's SQL console (mockup cloud-dev/grids-v2-gesamt v3, sql.html): the query in an editor over the result, and
 * beside them the base's tables, the person's saved queries and their last runs. It reads only; the server keeps the
 * runs and the saved queries per person, so a reload starts from the open saved query or the last run.
 */
export default function SqlConsole(props: SqlConsoleProps) {
  const locale = useLocale();
  const t = () => sqlMessages.resolve([locale()]).t;
  const v = () => v2Messages.resolve([locale()]).t;
  const toast = useToast();
  const yesterday = () => t().yesterday;

  const [text, setText] = createSignal(props.data.text);
  const [saved, setSaved] = createSignal<SavedSql[]>(props.data.saved.items);
  const [savedTotal, setSavedTotal] = createSignal(props.data.saved.total);
  const [savedNext, setSavedNext] = createSignal(props.data.saved.next);
  const [runs, setRuns] = createSignal<SqlRun[]>(props.data.runs.items);
  const [runsNext, setRunsNext] = createSignal(props.data.runs.next);
  const [openId, setOpenId] = createSignal<string | null>(props.data.open);
  const [fresh, setFresh] = createSignal<string | null>(null);
  const [shown, setShown] = createSignal<Shown>(null);
  const [side, setSide] = createSignal<Side>("tables");
  const [phoneSide, setPhoneSide] = createSignal<Side | null>(null);
  const [naming, setNaming] = createSignal(false);
  const [name, setName] = createSignal("");
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [renamed, setRenamed] = createSignal("");
  const [now, setNow] = createSignal(Date.now());
  let area: HTMLTextAreaElement | undefined;
  let running: AbortController | undefined;

  const open = createMemo(() => saved().find((item) => item.id === openId()) ?? null);
  const changed = () => !!open() && open()!.sql !== text();
  const problem = () => {
    const s = shown();
    return s?.outcome === "error" ? s.problem : null;
  };

  // the address names the open saved query, so a reload opens it again
  const remember = (id: string | null) => {
    setOpenId(id);
    history.replaceState(history.state, "", v2Paths.sql(props.data.baseId, id ?? undefined));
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

  const run = async () => {
    if (running) return;
    const controller = new AbortController();
    running = controller;
    const since = Date.now();
    setShown({ outcome: "running", since });
    const ticker = setInterval(() => setNow(Date.now()), 100);
    try {
      const outcome = await sqlApi.run(props.data.baseId, text(), controller.signal);
      setShown(outcome);
      sqlApi.runs(props.data.baseId).then(
        (page) =>
          batch(() => {
            setRuns(page.items);
            setRunsNext(page.next);
          }),
        () => undefined,
      );
    } catch (error) {
      if (controller.signal.aborted) setShown(null);
      else
        setShown({
          outcome: "failed",
          message: error instanceof SqlCallError && error.status === 503 ? t().busy : t().runFailed,
        });
    } finally {
      clearInterval(ticker);
      running = undefined;
    }
  };
  const stop = () => running?.abort();
  onCleanup(stop);

  const rowsOfShown = () => {
    const s = shown();
    return s?.outcome === "rows" ? s.rows.length : null;
  };

  const save = async () => {
    const current = open();
    try {
      if (current && changed()) {
        const next = await sqlApi.change(props.data.baseId, current.id, { sql: text(), rows: rowsOfShown() });
        setSaved((all) => [next, ...all.filter((item) => item.id !== next.id)]);
        return;
      }
      const made = await sqlApi.save(props.data.baseId, { name: name().trim(), sql: text(), rows: rowsOfShown() });
      batch(() => {
        setSaved((all) => [made, ...all]);
        setSavedTotal((n) => n + 1);
        setFresh(made.id);
        setNaming(false);
        setSide("saved");
      });
      remember(made.id);
    } catch (error) {
      toast(error instanceof SqlCallError && error.status === 409 ? t().full : t().saveFailed, { status: "bad" });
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
      setSaved((all) => all.filter((one) => one.id !== item.id));
      setSavedTotal((n) => n - 1);
    });
    if (openId() === item.id) remember(null);
    toast(t().deleted({ name: item.name }), {
      undo: async () => {
        const back = await sqlApi.save(props.data.baseId, { name: item.name, sql: item.sql, rows: item.rows });
        batch(() => {
          setSaved((all) => [back, ...all]);
          setSavedTotal((n) => n + 1);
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
          setSavedTotal(page.total);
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

  const load = (sql: string, id: string | null) => {
    batch(() => {
      setText(sql);
      setShown(null);
      setPhoneSide(null);
    });
    remember(id);
  };

  const insertName = (word: string) => {
    const at = area?.selectionStart ?? text().length;
    const end = area?.selectionEnd ?? at;
    setText(`${text().slice(0, at)}${word}${text().slice(end)}`);
    setPhoneSide(null);
    queueMicrotask(() => {
      area?.focus();
      area?.setSelectionRange(at + word.length, at + word.length);
    });
  };

  const goTo = (line: number, column: number) => {
    const lines = text().split("\n");
    const start = lines.slice(0, line - 1).reduce((sum, one) => sum + one.length + 1, 0);
    const offset = start + [...(lines[line - 1] ?? "")].slice(0, column - 1).join("").length;
    area?.focus();
    area?.setSelectionRange(offset, offset);
    return offset;
  };

  const useSuggestion = (p: { line?: number; column?: number; name?: string; suggestion?: string }) => {
    if (!p.line || !p.column || !p.name || !p.suggestion) return;
    const offset = goTo(p.line, p.column);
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

  const ask = () => {
    const assistant = props.data.assistant;
    if (assistant) openPanel(assistant.provider);
  };

  const qname = () => (
    <span class="qname" classList={{ draft: !open() || changed() }}>
      <Show when={open()} fallback={<Icon name="star" />}>
        <Icon name="star-filled" />
      </Show>
      <span class="qname-text">{open()?.name ?? t().newQuery}</span>
      <Show when={changed()}>
        <span class="qname-changed"> · {t().changed}</span>
      </Show>
    </span>
  );

  const saveButton = () => (
    <Show
      when={open()}
      fallback={
        <Popover
          icon="star"
          title={t().saveTitle}
          open={naming()}
          onOpenChange={(next) => {
            if (next) setName(nameFromComment(text()));
            setNaming(next);
          }}
          content={
            <form
              class="sq-save"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <Field label={t().name}>
                <Input value={name()} onInput={setName} />
              </Field>
              <div class="sq-save-foot">
                <Button onClick={() => setNaming(false)}>{t().cancel}</Button>
                <Button variant="primary" type="submit" disabled={!name().trim()}>
                  {t().save}
                </Button>
              </div>
            </form>
          }
        >
          {t().save}
        </Popover>
      }
    >
      <Show when={changed()}>
        <Button icon="star" onClick={() => void save()}>
          {t().saveChange}
        </Button>
      </Show>
    </Show>
  );

  const runButton = () => (
    <Show
      when={shown()?.outcome === "running"}
      fallback={
        <Button variant="primary" icon="player-play" onClick={() => void run()}>
          {t().run}
          <span class="sq-wide sq-keys">
            <Kbd keys="mod+enter" />
          </span>
        </Button>
      }
    >
      <Button icon="player-stop" onClick={stop}>
        {t().stop}
      </Button>
    </Show>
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

  const result = (): JSX.Element => (
    <Switch
      fallback={
        <>
          <div class="sq-meta">
            <span class="sp" />
            <span class="quiet">{t().limits}</span>
          </div>
          <div class="sq-empty">
            <span class="sq-big">
              <Mark icon="terminal-2" color={GRIDS_ACCENT} />
            </span>
            <h4>{t().emptyTitle}</h4>
            <p>{t().emptyText}</p>
          </div>
        </>
      }
    >
      <Match when={shown()?.outcome === "running" && (shown() as { since: number })}>
        {(state) => (
          <>
            <div class="sq-meta">
              <span class="sq-running" role="status">
                <span class="spin" aria-hidden="true" />
                {t().running({ seconds: seconds(state().since) })}
              </span>
              <span class="sp" />
              <span class="quiet">{t().limits}</span>
            </div>
            <div class="sq-tbl" aria-hidden="true">
              <table class="sq-skel">
                <tbody>
                  <For each={[96, 80, 110, 72]}>
                    {(width) => (
                      <tr>
                        <td class="idx" />
                        <td>
                          <span style={{ width: `${width}px` }} />
                        </td>
                        <td>
                          <span style={{ width: `${width + 24}px` }} />
                        </td>
                        <td class="num">
                          <span style={{ width: "48px" }} />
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
          <div class="sq-err" role="alert">
            <Icon name="alert-circle" />
            <div>
              <b>{state().message}</b>{" "}
              <button type="button" class="lnk" onClick={() => void run()}>
                {t().run}
              </button>
            </div>
          </div>
        )}
      </Match>
      <Match when={shown()?.outcome === "error" && (shown() as Extract<SqlOutcome, { outcome: "error" }>)}>
        {(state) => (
          <>
            <div class="sq-meta">
              <span>{t().notRun({ ms: state().ms })}</span>
              <span class="sp" />
              <span class="quiet">{t().limits}</span>
            </div>
            <div class="sq-err" role="alert">
              <Icon name="alert-circle" />
              <div>
                <b>{t().problem(state().problem)}</b>
                <Show when={state().problem.suggestion}>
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
                          onClick={() => goTo(state().problem.line ?? 1, state().problem.column ?? 1)}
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
            <div class="sq-meta">
              <span>
                <b>{state().rows.length.toLocaleString(locale())}</b>{" "}
                {(state().truncated ? t().cutMeta : t().resultMeta)({ rows: state().rows.length, ms: state().ms, bytes: state().bytes })}
              </span>
              <span class="sp" />
              <Show when={scaledHint()}>{(hint) => <span class="quiet sq-wide">{hint()}</span>}</Show>
              <button type="button" class="chip" onClick={csv}>
                <Icon name="file-type-csv" />
                {t().csv}
              </button>
            </div>
            <Show when={state().truncated}>
              {(cut) => (
                <div class="sq-cap" role="status">
                  <Icon name="alert-triangle" />
                  <span>
                    <b>{cut() === "bytes" ? t().cutBytes({ rows: state().rows.length }) : t().cutTime({ rows: state().rows.length })}</b>{" "}
                    {t().cutHint} {t().exportBase}.
                  </span>
                </div>
              )}
            </Show>
            {/* a keyboard reaches the table to scroll it sideways and down */}
            <div class="sq-tbl" tabIndex={0} role="region" aria-label={t().resultTable}>
              <table>
                <thead>
                  <tr>
                    <th class="idx sq-wide">#</th>
                    <For each={state().columns}>
                      {(column) => (
                        <th
                          title={column.name.length > 40 ? column.name : undefined}
                          classList={{ num: column.type === "INTEGER" || column.type === "REAL" }}
                        >
                          {column.name}{" "}
                          <Show when={column.type}>
                            <span class="ty sq-wide">{column.type}</span>
                          </Show>
                        </th>
                      )}
                    </For>
                  </tr>
                </thead>
                <tbody>
                  <For each={state().rows.slice(0, ROWS_SHOWN)}>
                    {(row, index) => (
                      <tr>
                        <td class="idx sq-wide">{index() + 1}</td>
                        <For each={row}>
                          {(value) => (
                            <td
                              title={typeof value === "string" && value.length > 60 ? value : undefined}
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
                  </For>
                  <Show when={state().rows.length > ROWS_SHOWN}>
                    <tr class="more">
                      <td class="idx sq-wide" />
                      <td colSpan={state().columns.length}>
                        {t().moreRows({ count: state().rows.length - ROWS_SHOWN, cut: !!state().truncated })}
                      </td>
                    </tr>
                  </Show>
                </tbody>
              </table>
            </div>
          </>
        )}
      </Match>
    </Switch>
  );

  // --- the side: tables, saved queries, history -------------------------------------------------------------------

  const [find, setFind] = createSignal("");
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set(props.data.tables[0] ? [props.data.tables[0].name] : []));
  const [whole, setWhole] = createSignal<ReadonlySet<string>>(new Set());
  const found = createMemo(() => {
    const q = find().trim().toLowerCase();
    if (!q) return props.data.tables;
    return props.data.tables.filter(
      (table) => table.name.includes(q) || table.label.toLowerCase().includes(q) || table.fields.some((f) => f.name.includes(q)),
    );
  });
  const toggle = (name: string) =>
    setExpanded((all) => {
      const next = new Set(all);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const tablesPane = () => (
    <div class="sq-pane">
      <div class="sq-find">
        <Input type="search" icon="search" placeholder={t().findTable} value={find()} onInput={setFind} />
      </div>
      <div class="sq-tree">
        <For each={found()}>
          {(table: SqlTableInfo) => {
            const isOpen = () => expanded().has(table.name) || !!find().trim();
            const fields = () => {
              const q = find().trim().toLowerCase();
              const all =
                q && !table.name.includes(q) && !table.label.toLowerCase().includes(q)
                  ? table.fields.filter((f) => f.name.includes(q))
                  : table.fields;
              return whole().has(table.name) ? all : all.slice(0, FIELDS_SHOWN);
            };
            const rest = () => (whole().has(table.name) || find().trim() ? 0 : Math.max(0, table.fields.length - FIELDS_SHOWN));
            return (
              <div class="grp">
                <div class="tb">
                  <button type="button" class="chev" aria-expanded={isOpen()} aria-label={table.label} onClick={() => toggle(table.name)}>
                    <Icon name={isOpen() ? "chevron-down" : "chevron-right"} />
                  </button>
                  <button type="button" class="tb-name" onClick={() => insertName(table.name)}>
                    <Mark icon="table" color={GRIDS_ACCENT} />
                    <span class="lbl">{table.label}</span>
                    <span class="mono">{table.name}</span>
                  </button>
                </div>
                <Show when={isOpen()}>
                  <For each={fields()}>
                    {(field) => (
                      <button type="button" class="fl" classList={{ pk: field.kind === "id" }} onClick={() => insertName(field.name)}>
                        <span class="mono">{field.name}</span>
                        <span class="ty">{typeOf(field)}</span>
                      </button>
                    )}
                  </For>
                  <Show when={rest() > 0}>
                    <button type="button" class="fl quiet" onClick={() => setWhole((all) => new Set([...all, table.name]))}>
                      {t().more({ count: rest() })}
                    </button>
                  </Show>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
      <div class="sq-acc">
        <b>
          <Icon name="eye" />
          {t().readOnlyTitle}
        </b>
        {t().readOnlyText({ base: props.data.baseName, tables: props.data.tables.length })}
      </div>
    </div>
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
          <div class="sv-empty">
            <span class="sq-mid">
              <Mark icon="star" color="#d97706" />
            </span>
            <b>{t().savedEmptyTitle}</b>
            <p>{t().savedEmptyText}</p>
          </div>
        }
      >
        <For each={saved()}>
          {(item) => (
            <Show
              when={renaming() === item.id}
              fallback={
                <div class="h sv" classList={{ on: item.id === openId(), fresh: item.id === fresh() }}>
                  <button type="button" class="sv-open" onClick={() => load(item.sql, item.id)}>
                    <span class="q nm" title={item.name.length > 60 ? item.name : undefined}>
                      {item.name}
                    </span>
                    <span class="w">
                      {t().savedMeta({
                        when:
                          item.id === fresh()
                            ? t().justSaved
                            : whenText(item.updatedAt, props.data.now, props.data.timeZone, locale(), yesterday()),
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
                  if (event.key === "Escape") setRenaming(null);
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
        <div class="sq-acc">
          <b>
            <Icon name="lock" />
            {t().savedOnlyYou}
          </b>
        </div>
      </Show>
    </div>
  );

  const historyPane = () => (
    <div class="sq-hist">
      <Show when={runs().length > 0} fallback={<p class="sq-none">{t().historyEmpty}</p>}>
        <For each={runs()}>
          {(item) => (
            <button type="button" class="h" classList={{ on: item.sql === text() }} onClick={() => load(item.sql, null)}>
              <span class="q">{firstLine(item.sql)}</span>
              <span class="w at">{whenText(item.at, props.data.now, props.data.timeZone, locale(), yesterday())}</span>
              <span class="w" classList={{ bad: item.summary.outcome === "error" }}>
                {item.summary.outcome === "rows"
                  ? t().runRows({ rows: item.summary.rows, ms: item.summary.ms, cut: item.summary.truncated })
                  : t().runError({ line: item.summary.line })}
              </span>
            </button>
          )}
        </For>
        <Show when={runsNext() !== null}>
          <div class="sq-more">
            <Button variant="ghost" icon="chevron-down" onClick={() => void more("runs")}>
              {t().loadMore}
            </Button>
          </div>
        </Show>
      </Show>
      <div class="sq-acc">
        <b>
          <Icon name="history" />
          {t().historyTitle}
        </b>
        {t().historyText}
      </div>
    </div>
  );

  const pane = (which: Side) => (which === "tables" ? tablesPane() : which === "saved" ? savedPane() : historyPane());
  const sideTitle = (which: Side) => (which === "tables" ? t().tables : which === "saved" ? t().saved : t().history);

  const phoneMenu = (): MenuEntry[] => [
    { label: t().tables, icon: "table", onClick: () => setPhoneSide("tables") },
    { label: t().saved, icon: "star", onClick: () => setPhoneSide("saved") },
    { label: t().history, icon: "history", onClick: () => setPhoneSide("history") },
    ...(props.data.assistant ? [{ label: t().askWith({ name: props.data.assistant.label }), icon: "sparkles", onClick: ask }] : []),
  ];

  return (
    <GridsV2Frame
      base={frameBase(props.base, basesMessages.resolve([locale()]).t.tables)}
      bases={props.bases}
      current={SQL}
      menu={{ label: t().title, items: phoneMenu() }}
    >
      <Canvas label={t().title} height="fill">
        <div class="sq">
          <div class="sq-main">
            <div class="sq-bar">
              {qname()}
              <span class="sp" />
              <Show when={props.data.assistant}>
                {(assistant) => (
                  <span class="k2-ui sq-ai sq-wide" data-k2b-primary="ai">
                    <Button icon="sparkles" onClick={ask}>
                      <span class="sq-ai-name">{t().askWith({ name: assistant().label })}</span>
                    </Button>
                  </span>
                )}
              </Show>
              {saveButton()}
              <span class="sq-wide">{runButton()}</span>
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
              readOnly={t().readOnly}
              place={t().place}
              completionsTitle={(table) => t().completions({ table })}
              completionKeys={t().completionKeys}
              typeOf={typeOf}
              tableWord={t().table}
              onRun={() => void run()}
              ref={(element) => {
                area = element;
              }}
            />
            <div class="sq-res">{result()}</div>
            <div class="sq-runbar">{runButton()}</div>
          </div>
          <aside class="sq-side" aria-label={t().sideTabs}>
            <div class="sq-seg">
              <Tabs
                label={t().sideTabs}
                items={[
                  { label: t().tables, count: props.data.tables.length, current: side() === "tables", onClick: () => setSide("tables") },
                  { label: t().saved, count: savedTotal(), current: side() === "saved", onClick: () => setSide("saved") },
                  { label: t().history, current: side() === "history", onClick: () => setSide("history") },
                ]}
              />
            </div>
            {pane(side())}
          </aside>
        </div>
      </Canvas>
      <Dialog
        title={phoneSide() ? sideTitle(phoneSide()!) : ""}
        meta={phoneSide() === "saved" ? t().savedOnlyYou : undefined}
        open={phoneSide() !== null}
        onOpenChange={(next) => {
          if (!next) setPhoneSide(null);
        }}
        foot={null}
      >
        <div class="sq-sheet">
          <Show when={phoneSide()}>{(which) => pane(which())}</Show>
        </div>
      </Dialog>
    </GridsV2Frame>
  );
}
