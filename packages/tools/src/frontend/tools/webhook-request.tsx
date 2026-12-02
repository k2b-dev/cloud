import type { Column, OnNavigate } from "@k2b/ui/v2";
import {
  Bar,
  Button,
  Cells,
  Chip,
  Empty,
  Facts,
  Loading,
  Notice,
  Pane,
  Prose,
  RecordHead,
  Section,
  Table,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { methodColors } from "../tools-colors";
import type { WebhookMessages } from "./webhook-messages";
import type { WebhookLog } from "./webhook-queries";

/**
 * How a time reads in a row of the list: "09:42" today (the list is newest first, so "heute" would repeat in every
 * row), else the short date and the time ("25.11., 09:42"; with the year when it is not this year).
 */
export const rowTimeReader = (locale: string, timeZone: string, now: string) => {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const clock = new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit" });
  const short = new Intl.DateTimeFormat(locale, { timeZone, day: "2-digit", month: "2-digit" });
  const full = new Intl.DateTimeFormat(locale, { timeZone, day: "2-digit", month: "2-digit", year: "numeric" });
  const today = day.format(new Date(now));
  const year = today.slice(0, 4);
  return (value: string) => {
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) return value;
    const date = day.format(at);
    if (date === today) return clock.format(at);
    return `${(date.startsWith(year) ? short : full).format(at)}, ${clock.format(at)}`;
  };
};

/** How a time reads in a sentence: "heute, 09:42" today, else the date and the time, in the person's zone. */
export const timeReader = (locale: string, timeZone: string, now: string, t: WebhookMessages) => {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const clock = new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit" });
  const date = new Intl.DateTimeFormat(locale, { timeZone, day: "2-digit", month: "2-digit", year: "numeric" });
  const today = day.format(new Date(now));
  return (value: string) => {
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) return value;
    return day.format(at) === today ? t.today({ time: clock.format(at) }) : `${date.format(at)}, ${clock.format(at)}`;
  };
};

export const MethodChip = (props: { method: string }) => (
  <Chip tag color={methodColors[props.method]}>
    {props.method}
  </Chip>
);

/** The answer as state: a received request is logged; a sent one shows its status code, or the failure. */
export const StatusChip = (props: { log: WebhookLog; t: WebhookMessages }) => (
  <Show when={!props.log.error} fallback={<Chip status="bad">{props.t.statusError}</Chip>}>
    <Show when={props.log.responseStatus} fallback={<Chip status="ok">{props.t.statusLogged}</Chip>}>
      {(code) => <Chip status={code() >= 500 ? "bad" : code() >= 300 ? "warn" : "ok"}>{String(code())}</Chip>}
    </Show>
  </Show>
);

export const targetOf = (log: WebhookLog) => log.path || log.url;
/** How long the answer took: "96 ms", "2,1 s". */
export const durationOf = (log: WebhookLog, locale: string) => {
  if (log.durationMs === null) return "–";
  if (log.durationMs < 1000) return `${log.durationMs} ms`;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(log.durationMs / 1000)} s`;
};
/** The answer as state, colour and word: the code with what it means, or the failure in words. */
export const AnswerState = (props: { log: WebhookLog; t: WebhookMessages }) => (
  <Show when={!props.log.error} fallback={<Chip status="bad">{props.t.noAnswer}</Chip>}>
    <Show when={props.log.responseStatus} fallback={<Chip status="ok">{props.t.statusLogged}</Chip>}>
      {(code) => (
        <Chip status={code() >= 500 ? "bad" : code() >= 400 ? "bad" : code() >= 300 ? "warn" : "ok"}>
          {`${code()} ${code() >= 500 ? props.t.answerUnavailable : code() >= 400 ? props.t.answerRefused : code() === 204 ? props.t.answerEmpty : props.t.answerOk}`}
        </Chip>
      )}
    </Show>
  </Show>
);
const kindAndSize = (log: WebhookLog) =>
  [log.requestContentType?.split(";")[0], log.requestBody ? `${new TextEncoder().encode(log.requestBody).length} B` : null]
    .filter(Boolean)
    .join(" · ") || "–";
export const hostOf = (log: WebhookLog) => (URL.canParse(log.url) ? new URL(log.url).host : log.url);
const hostAndDuration = (log: WebhookLog) => {
  const host = URL.canParse(log.url) ? new URL(log.url).host : log.url;
  return log.durationMs === null ? host : `${host} · ${log.durationMs} ms`;
};
/** Bytes of a body as a person reads them: "38 B", "1,2 KB". */
export const sizeOf = (log: WebhookLog, locale: string) => {
  if (!log.requestBody) return "–";
  const bytes = new TextEncoder().encode(log.requestBody).length;
  if (bytes < 1024) return `${bytes} B`;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / 1024)} KB`;
};
/** What a request is about in one line: the event a service names (type, topic, event, action), else its body or query. */
export const summaryOf = (log: WebhookLog) => {
  const parsed = parseJsonLike(log.requestBody);
  if (parsed.ok && parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value)) {
    const fields = new Map<string, unknown>(Object.entries(parsed.value));
    for (const key of ["type", "topic", "event", "action", "event_type"]) {
      const value = fields.get(key);
      if (typeof value === "string" && value) return value;
    }
  }
  // services that name their event in a header (Shopify, GitHub, GitLab)
  for (const [name, value] of Object.entries(log.requestHeaders ?? {})) if (/^x-[a-z-]*(topic|event)$/i.test(name) && value) return value;
  if (log.requestBody) return shortBody(log.requestBody);
  return log.query || "–";
};
export const shortBody = (value: string | null) => {
  if (!value) return "–";
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > 140 ? `${compact.slice(0, 140)}…` : compact;
};

/**
 * The requests of the open view, newest first. The service returns the newest 100 per address; the table keeps only
 * the rows in view once the v2 table windows its rows (#4211), so a longer log stays light.
 */
export const RequestTable = (props: {
  label: string;
  rows: WebhookLog[];
  current: string | null;
  t: WebhookMessages;
  when: (value: string) => string;
  /** The time of a row: the clock alone today. */
  rowWhen: (value: string) => string;
  href: (id: string) => string;
  onOpen: (id: string) => OnNavigate;
  empty: { icon: string; text: string; action?: { label: string; icon: string; href: string } };
  /** The result on its way is not on screen: as many placeholders as rows stood there. */
  waiting?: number;
  /** Received requests name their endpoint (each was logged, so they need no state); sent ones show the answer. */
  endpointOf?: (log: WebhookLog) => string;
  /** The endpoint's mark beside its name. */
  markOf?: (log: WebhookLog) => { icon: string; color?: string };
  locale: string;
}) => {
  // a request of an earlier year reads "22.10.2025, 12:30" (or "10/22/2025, 12:30 PM")
  const years = createMemo(() => props.rows.some((row) => props.rowWhen(row.createdAt).length > 13));
  const columns = (): Column<WebhookLog>[] => {
    const time: Column<WebhookLog> = {
      title: props.t.colTime,
      // room for "25.11., 09:30"; today reads "09:42"
      width: years() ? { min: 160, default: 192 } : { min: 112, default: 136 },
      cell: (row) => props.rowWhen(row.createdAt),
    };
    const method: Column<WebhookLog> = {
      title: props.t.colMethod,
      width: { min: 88, default: 92 },
      cell: (row) => <MethodChip method={row.method} />,
    };
    // what the request is about takes what is left and gives way first; its whole body stands in the open request
    const body: Column<WebhookLog> = { title: props.t.colBody, cell: (row) => summaryOf(row), drop: true };
    const endpointOf = props.endpointOf;
    if (endpointOf)
      return [
        time,
        method,
        {
          title: props.t.filterEndpoint,
          width: { min: 160, default: 220 },
          mark: (row) => props.markOf?.(row) ?? { icon: "webhook" },
          cell: (row) => endpointOf(row),
        },
        ...(props.current
          ? []
          : [
              body,
              {
                title: props.t.colSize,
                width: { min: 72, default: 80 },
                align: "end" as const,
                cell: (row: WebhookLog) => sizeOf(row, props.locale),
                drop: true,
              },
            ]),
      ];
    return [
      time,
      method,
      // where it went takes what is left: the host and its path are the request's name
      { title: props.t.colTarget, cell: (row) => ({ lines: [hostOf(row), targetOf(row)] }) },
      { title: props.t.colStatus, width: { min: 160, default: 184 }, cell: (row) => <AnswerState log={row} t={props.t} /> },
      {
        title: props.t.colDuration,
        width: { min: 72, default: 80 },
        align: "end",
        cell: (row) => durationOf(row, props.locale),
        drop: true,
      },
    ];
  };
  return (
    <Table
      label={props.label}
      rows={props.rows}
      // a sent request has two lines (its host and its path)
      loading={props.waiting ? { rows: props.waiting, lines: props.endpointOf ? 1 : 2 } : undefined}
      rowKey={(row) => row.id}
      current={props.current ?? undefined}
      open={(row) => ({ href: props.href(row.id), onNavigate: props.onOpen(row.id) })}
      empty={props.empty}
      // k2b-ui gap: a phone row's second line is not cut to one line; a long unbreakable text (a JSON body) wraps under
      // the marks. Until it is, the second line stays short: the content type and size, or the host and duration.
      phone={(row) => ({
        lines: [props.endpointOf?.(row) ?? targetOf(row), props.endpointOf ? kindAndSize(row) : hostAndDuration(row)],
        time: props.rowWhen(row.createdAt),
        marks: props.endpointOf ? <MethodChip method={row.method} /> : <StatusChip log={row} t={props.t} />,
      })}
      columns={columns()}
    />
  );
};

const parseJsonLike = (value: unknown): { ok: true; value: unknown } | { ok: false; value: string } => {
  if (value === null || value === undefined) return { ok: false, value: "" };
  if (typeof value !== "string") return { ok: true, value };
  let current: unknown = value.trim();
  // a body may hold JSON as a JSON string; read it at most twice
  for (let round = 0; round < 2; round++) {
    if (typeof current !== "string") return { ok: true, value: current };
    const trimmed = current.trim();
    if (!trimmed || !["{", "[", '"'].includes(trimmed[0] ?? "")) break;
    try {
      current = JSON.parse(trimmed);
    } catch {
      break;
    }
  }
  return typeof current === "string" ? { ok: false, value: current } : { ok: true, value: current };
};
const rawText = (value: unknown) =>
  value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value, null, 2);
const valueText = (value: unknown) =>
  value === null || value === undefined ? "null" : typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
/** Raw text as a code block whose fence is longer than any run of backticks inside it. */
const codeBlock = (text: string) => {
  const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((run) => run[0].length + 1)));
  return `${fence}\n${text}\n${fence}`;
};

/** Nested fields as dot paths ("data.object.id"), three levels deep; deeper values stay JSON. */
const flatten = (value: unknown, prefix = "", depth = 0): (readonly [string, unknown])[] => {
  const name = (key: string) => (prefix ? `${prefix}.${key}` : key);
  if (Array.isArray(value) && depth < 3) return value.flatMap((item, index) => flatten(item, name(String(index)), depth + 1));
  if (value && typeof value === "object" && depth < 3)
    return Object.entries(value).flatMap(([key, item]) => flatten(item, name(key), depth + 1));
  return [[prefix || "value", value] as const];
};

/** A body or the headers of a request: its fields as facts, or the raw text; both can be copied. */
const Part = (props: { title: string; count?: string; value: unknown; t: WebhookMessages; copy: (text: string) => void }) => {
  const [raw, setRaw] = createSignal(false);
  const parsed = () => parseJsonLike(props.value);
  const fields = () => {
    const data = parsed();
    if (!data.ok) return [];
    return flatten(data.value);
  };
  const text = () => rawText(props.value);
  return (
    <Section
      title={props.title}
      count={props.count}
      actions={
        text()
          ? parsed().ok
            ? [
                { label: raw() ? props.t.fields : props.t.raw, icon: raw() ? "list-details" : "code", onClick: () => setRaw(!raw()) },
                { label: props.t.copy, icon: "copy", onClick: () => props.copy(text()) },
              ]
            : [{ label: props.t.copy, icon: "copy", onClick: () => props.copy(text()) }]
          : undefined
      }
    >
      <Show
        when={text()}
        fallback={
          <Text type="meta" muted>
            {props.t.noBody}
          </Text>
        }
      >
        <Show when={parsed().ok && !raw() && fields().length > 0} fallback={<Prose markdown={codeBlock(text())} />}>
          <Facts
            items={fields().map(([label, value]) => ({
              label,
              value: valueText(value),
              mono: typeof value === "object" && value !== null,
            }))}
          />
        </Show>
      </Show>
    </Section>
  );
};

/** The open request beside the list: what came or went, its answer, both bodies and both header sets. */
export const RequestPane = (props: {
  log: WebhookLog | undefined;
  /** The list is on its way, so the request may still come. */
  waiting: boolean;
  /** A read beside the request failed, such as its endpoints: said here, with the next try. */
  notice?: { text: string; onRetry: () => void };
  t: WebhookMessages;
  when: (value: string) => string;
  listLabel: string;
  closeHref: string;
  onClose: OnNavigate;
  /** The endpoint's mark before the request's name. */
  mark?: { icon: string; color?: string };
  locale: string;
}) => {
  const toast = useToast();
  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).then(
      () => toast(props.t.copied, { status: "ok" }),
      () => toast(props.t.copyFailed, { status: "bad" }),
    );
  // what the request is about names it: the event a service sends, or where a sent request went
  const title = () => (props.log ? (props.log.direction === "incoming" ? summaryOf(props.log) : hostOf(props.log)) : props.t.requests);
  const headerCount = (headers: Record<string, string> | null) => String(Object.keys(headers ?? {}).length);
  return (
    <Pane
      detail
      label={title()}
      back={{ label: props.listLabel, href: props.closeHref, onNavigate: props.onClose }}
      head={
        <Bar
          start={
            <Show when={props.log} fallback={<Text type="lead">{title()}</Text>}>
              {(log) => (
                <RecordHead
                  name={title()}
                  mark={
                    log().direction === "incoming"
                      ? (props.mark ?? { icon: "webhook" })
                      : { icon: "send", color: methodColors[log().method] }
                  }
                  // only the time: the endpoint stands in the marked row, the filter and the address below, and a
                  // second identifier would be cut beside a long event name (k2b-ui gap: ids are cut without "…")
                  ids={[{ icon: "clock", value: props.when(log().createdAt) }]}
                />
              )}
            </Show>
          }
          end={
            <>
              <Show when={props.log}>
                {(log) => (
                  <Button variant="ghost" icon="braces" label={props.t.copyJson} onClick={() => copy(JSON.stringify(log(), null, 2))} />
                )}
              </Show>
              <Button variant="ghost" icon="x" label={props.t.close} href={props.closeHref} onNavigate={props.onClose} />
            </>
          }
        />
      }
    >
      <Show when={props.notice}>
        {(notice) => (
          <Notice tone="bad" actions={[{ label: props.t.retry, icon: "refresh", onClick: notice().onRetry }]}>
            {notice().text}
          </Notice>
        )}
      </Show>
      <Show
        when={props.log}
        fallback={
          <Show when={props.waiting} fallback={<Empty icon="file-off" text={props.t.requestGone} />}>
            <Loading rows={6} />
          </Show>
        }
      >
        {(log) => (
          <>
            <Cells>
              <Cells.Cell icon="arrows-exchange" label={props.t.methodLabel} value={<MethodChip method={log().method} />} />
              <Cells.Cell icon="circle-check" label={props.t.answerLabel} value={<AnswerState log={log()} t={props.t} />} />
              <Cells.Cell
                icon={log().direction === "incoming" ? "file" : "clock"}
                label={log().direction === "incoming" ? props.t.sizeLabel : props.t.colDuration}
                value={log().direction === "incoming" ? sizeOf(log(), props.locale) : durationOf(log(), props.locale)}
              />
            </Cells>
            <Show when={log().error}>
              {(reason) => (
                <Notice tone="bad" title={props.t.noAnswer}>
                  {reason()}
                </Notice>
              )}
            </Show>
            <Part
              title={props.t.contentLabel}
              count={log().requestContentType?.split(";")[0]}
              value={log().requestBody}
              t={props.t}
              copy={copy}
            />
            <Show when={log().direction === "outgoing"}>
              <Part title={props.t.responseBody} value={log().responseBody} t={props.t} copy={copy} />
            </Show>
            <Part
              title={props.t.headersCount}
              count={headerCount(log().requestHeaders)}
              value={log().requestHeaders}
              t={props.t}
              copy={copy}
            />
            <Show when={log().direction === "outgoing"}>
              <Part
                title={props.t.responseHeaders}
                count={headerCount(log().responseHeaders)}
                value={log().responseHeaders}
                t={props.t}
                copy={copy}
              />
            </Show>
            <Section title={props.t.addressLabel}>
              <Facts
                items={[
                  { label: props.t.pathLabel, value: log().url, mono: true, copy: log().url },
                  { label: props.t.queryLabel, value: log().query || props.t.noQuery, mono: Boolean(log().query) },
                ]}
              />
            </Section>
          </>
        )}
      </Show>
    </Pane>
  );
};
