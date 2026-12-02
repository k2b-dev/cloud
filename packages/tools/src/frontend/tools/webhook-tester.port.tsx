import { Link } from "@k2b/ssr/nav";
import { Button, Empty, Menu, type MenuEntry, Notice, type OnNavigate, SegmentedControl } from "@k2b/ui/v2";
import { children, createMemo, createSignal, For, Index, type JSX, Show } from "solid-js";
import { methodColors } from "../tools-colors";
import type { WebhookMessages } from "./webhook-messages";
import type { Endpoint, WebhookLog } from "./webhook-queries";
import { durationOf, flatten, parseJsonLike, pathOf, rawText, sizeOf, summaryOf } from "./webhook-request";

/**
 * PORT of the approved mockup cloud-dev/u2-tools-mockup v1, screens webhooks, webhooks-open and webhooks-sent
 * (MOCKUP-PORT STANDARD): the mockup's own markup, styled by `styles/webhook-tester.port.css` under `.wht`. Menus, the
 * segmented choice and the failures come from @k2b/ui; everything here is layout.
 */

type Sign = { icon: string; color?: string };

/** The method as a small code on a tint of its colour. */
const Method = (props: { method: string }) => (
  <span class="wht-meth" style={{ "--wht-m": methodColors[props.method] }}>
    {props.method}
  </span>
);

const Mark = (props: { sign: Sign; size?: "24" | "40" }) => (
  <span class="wht-mark" data-size={props.size} style={{ "--wht-c": props.sign.color }} aria-hidden="true">
    <i class={`ti ti-${props.sign.icon}`} />
  </span>
);

/** The answer as a dot with its code and its word; colour only for what went wrong. */
const Answer = (props: { log: WebhookLog; t: WebhookMessages; locale: string }) => {
  const code = () => props.log.responseStatus;
  const bad = () => (code() === null ? Boolean(props.log.error) : (code() ?? 0) >= 400);
  const word = () => {
    const value = code();
    if (value === null) {
      if (!props.log.error) return props.t.statusLogged;
      // a target that was refused at once gave no answer; one that kept the server waiting says how long
      return (props.log.durationMs ?? 0) >= 1000 ? props.t.noAnswerAfter({ time: durationOf(props.log, props.locale) }) : props.t.noAnswer;
    }
    if (value >= 502 && value <= 504) return props.t.answerUnreachable;
    if (value >= 500) return props.t.answerUnavailable;
    if (value >= 400) return props.t.answerRefused;
    if (value >= 300) return props.t.answerRedirect;
    return value === 204 ? props.t.answerEmpty : props.t.answerOk;
  };
  return (
    <span class="wht-state" data-bad={bad() ? "" : undefined} data-coded={code() === null ? undefined : ""}>
      <span class="wht-dot" data-tone={bad() ? "bad" : (code() ?? 200) >= 300 ? "warn" : "ok"} aria-hidden="true" />
      <Show when={code()}>{(value) => <span class="wht-code">{value()}</span>}</Show>
      <span class="wht-word">{word()}</span>
    </span>
  );
};

/** A set filter as its sentence, with the way to drop it. */
export type WebhookStatement = { field: string; value: string; href: string; onNavigate: OnNavigate };

const Statement = (props: { statement: WebhookStatement; t: WebhookMessages }) => (
  <span class="wht-stmt">
    <span>{props.statement.field}</span>
    <span class="wht-op">{props.t.filterIs}</span>
    <b title={props.statement.value}>{props.statement.value}</b>
    <Link
      class="wht-x"
      href={props.statement.href}
      onNavigate={(event) => props.statement.onNavigate(event)}
      aria-label={props.t.removeFilter({ field: props.statement.field })}
    >
      <i class="ti ti-x" aria-hidden="true" />
    </Link>
  </span>
);

/** "24 Anfragen": the figure stands out, its word is quiet. */
const Count = (props: { text: string }) => {
  const parts = () => /^([\d., ]+)(\s.*)$/.exec(props.text);
  return (
    <Show when={parts()} fallback={props.text}>
      {(match) => (
        <>
          <b class="wht-n">{match()[1]}</b>
          {match()[2]}
        </>
      )}
    </Show>
  );
};

/** The one statement of the list, then its facts and the way to read it again. */
const StatusLine = (props: {
  lead: string;
  bad?: boolean;
  from?: string;
  /** Said where the pane has room, after a thin line. */
  facts?: string;
  count?: string;
  note?: string;
  statements: readonly WebhookStatement[];
  t: WebhookMessages;
  refresh: JSX.Element;
}) => (
  <div class="wht-line" data-slot="statement">
    <span class="wht-lead" data-bad={props.bad ? "" : undefined}>
      {props.lead}
    </span>
    <Show when={props.from}>{(from) => <span class="wht-from">{from()}</span>}</Show>
    <Show when={props.facts}>
      {(facts) => (
        <>
          <span class="wht-sep" aria-hidden="true" />
          <span class="wht-count">{facts()}</span>
        </>
      )}
    </Show>
    <Show when={props.count}>
      {(count) => (
        <>
          <Show when={props.from}>
            <span class="wht-sep" aria-hidden="true" />
          </Show>
          <span class="wht-count">
            <Count text={count()} />
          </span>
        </>
      )}
    </Show>
    <span class="wht-sp" />
    <Show when={props.statements.length > 0} fallback={<Show when={props.note}>{(note) => <span class="wht-hint">{note()}</span>}</Show>}>
      <span class="wht-stmts">
        <For each={props.statements}>{(statement) => <Statement statement={statement} t={props.t} />}</For>
      </span>
    </Show>
    <span class="wht-refresh">{props.refresh}</span>
  </div>
);

/** An endpoint of the strip: its sign and name, its address to copy, what it got. */
export type WebhookEndpointCell = {
  name: string;
  sign: Sign;
  address: string;
  meta: string;
  current: boolean;
  href: string;
  onNavigate: OnNavigate;
  copy: () => void;
  menuLabel: string;
  menu: readonly MenuEntry[];
};

const EndpointCell = (props: { cell: WebhookEndpointCell; t: WebhookMessages }) => (
  <li class="wht-ep" data-current={props.cell.current ? "" : undefined}>
    <div class="wht-top">
      <Mark sign={props.cell.sign} size="24" />
      <Link
        class="wht-name"
        href={props.cell.href}
        onNavigate={(event) => props.cell.onNavigate(event)}
        aria-current={props.cell.current ? "true" : undefined}
        title={props.cell.name}
      >
        {props.cell.name}
      </Link>
      <span class="wht-more">
        <Menu label={props.cell.menuLabel} items={props.cell.menu} />
      </span>
    </div>
    <div class="wht-bot">
      <span class="wht-addr">{props.cell.address}</span>
      <button type="button" class="wht-ib" aria-label={props.t.copyUrl} title={props.t.copyUrl} onClick={() => props.cell.copy()}>
        <i class="ti ti-copy" aria-hidden="true" />
      </button>
    </div>
    <div class="wht-meta">{props.cell.meta}</div>
  </li>
);

const EndpointStrip = (props: {
  endpoints: readonly Endpoint[];
  cell: (endpoint: Endpoint) => WebhookEndpointCell;
  waiting: boolean;
  t: WebhookMessages;
}) => (
  <ul class="wht-eps" aria-label={props.t.endpoints}>
    <Show
      when={!props.waiting}
      fallback={
        <Index each={[0, 1, 2, 3]}>
          {() => (
            <li class="wht-ep" data-loading="" aria-hidden="true">
              <span class="wht-sk" data-w="name" />
              <span class="wht-sk" data-w="address" />
              <span class="wht-sk" data-w="meta" />
            </li>
          )}
        </Index>
      }
    >
      <For each={props.endpoints}>
        {(endpoint) => {
          const cell = createMemo(() => props.cell(endpoint));
          return <EndpointCell cell={cell()} t={props.t} />;
        }}
      </For>
    </Show>
  </ul>
);

/** What a request's row says beside the request itself. */
export type WebhookRow = { name: string; sign: Sign; time: string; full: string };

/** Placeholders in the shape of the rows; what comes takes exactly their place. */
const LoadingRow = () => (
  <tr data-loading="" aria-hidden="true">
    <Index each={[0, 1, 2, 3, 4]}>
      {() => (
        <td>
          <span class="wht-sk" />
        </td>
      )}
    </Index>
  </tr>
);

type TableProps = {
  label: string;
  mode: "receive" | "send";
  rows: readonly WebhookLog[];
  row: (log: WebhookLog) => WebhookRow;
  waiting: number;
  current: string | null;
  /** With a request open only its time, method and where it came in stand. */
  compact: boolean;
  locale: string;
  t: WebhookMessages;
  href: (id: string) => string;
  onOpen: (id: string) => OnNavigate;
};

const RequestRow = (props: { log: WebhookLog; table: TableProps }) => {
  const row = createMemo(() => props.table.row(props.log));
  const link = (text: string) => (
    <Link
      class="wht-open"
      href={props.table.href(props.log.id)}
      onNavigate={props.table.onOpen(props.log.id)}
      aria-label={`${text}, ${props.log.method}, ${row().full}`}
    >
      {text}
    </Link>
  );
  return (
    <tr role="row" aria-current={props.log.id === props.table.current ? "true" : undefined}>
      <td role="cell" class="wht-time" title={row().full}>
        {row().time}
      </td>
      <td role="cell" class="wht-method">
        <Method method={props.log.method} />
      </td>
      <td role="cell" class="wht-what">
        <Show
          when={props.table.mode === "send"}
          fallback={
            <span class="wht-cust">
              <Mark sign={row().sign} />
              {link(row().name)}
            </span>
          }
        >
          <span class="wht-target">
            {link(row().name)}
            <span class="wht-path">{pathOf(props.log)}</span>
          </span>
        </Show>
      </td>
      <Show
        when={props.table.mode === "send"}
        fallback={
          <>
            <td role="cell" class="wht-body">
              {summaryOf(props.log)}
            </td>
            <td role="cell" class="wht-num">
              {sizeOf(props.log, props.table.locale)}
            </td>
          </>
        }
      >
        <td role="cell" class="wht-answer">
          <Answer log={props.log} t={props.table.t} locale={props.table.locale} />
        </td>
        <td role="cell" class="wht-num">
          {durationOf(props.log, props.table.locale)}
        </td>
      </Show>
    </tr>
  );
};

/** The requests of a view, newest first: a table, and on a narrow pane two lines per request. */
const RequestTable = (props: TableProps) => {
  // a request of an earlier year names it ("22.10.2025"); the rows on their way keep the columns that stood there
  const years = createMemo<boolean>(
    (last) => (props.waiting > 0 ? last : props.rows.some((log) => /\d{4}/.test(props.row(log).time))),
    false,
  );
  return (
    <table
      role="table"
      class="wht-t"
      data-mode={props.mode}
      data-years={years() ? "" : undefined}
      data-compact={props.mode === "receive" && props.compact ? "" : undefined}
      aria-label={props.label}
      aria-busy={props.waiting > 0 ? "true" : undefined}
    >
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader" scope="col">
            {props.t.colTime}
          </th>
          <th role="columnheader" scope="col">
            {props.t.colMethod}
          </th>
          <Show
            when={props.mode === "send"}
            fallback={
              <>
                <th role="columnheader" scope="col">
                  {props.t.filterEndpoint}
                </th>
                <th role="columnheader" scope="col">
                  {props.t.colBody}
                </th>
                <th role="columnheader" scope="col" data-num="">
                  {props.t.colSize}
                </th>
              </>
            }
          >
            <th role="columnheader" scope="col">
              {props.t.colTarget}
            </th>
            <th role="columnheader" scope="col">
              {props.t.answerLabel}
            </th>
            <th role="columnheader" scope="col" data-num="">
              {props.t.colDuration}
            </th>
          </Show>
        </tr>
      </thead>
      <tbody role="rowgroup">
        <Show when={props.waiting === 0} fallback={<Index each={Array.from({ length: props.waiting })}>{() => <LoadingRow />}</Index>}>
          <For each={props.rows}>{(log) => <RequestRow log={log} table={props} />}</For>
        </Show>
      </tbody>
    </table>
  );
};

/** The whole list of a view: the statement, the endpoints, the requests and what is kept of them. */
export const WebhookList = (
  props: TableProps & {
    line: { lead: string; bad?: boolean; from?: string; facts?: string; count?: string; note?: string };
    /** The set filters, at the end of the statement. */
    statements: readonly WebhookStatement[];
    /** Reads the list again, at the end of its statement. */
    refresh: JSX.Element;
    /** What could not be refreshed, above the list. */
    strip?: JSX.Element;
    /** The person's endpoints; none on the sent view and beside an open request. */
    endpoints?: readonly Endpoint[];
    cell?: (endpoint: Endpoint) => WebhookEndpointCell;
    endpointsWaiting?: boolean;
    /** In place of the strip: no endpoints yet, or they could not be read. */
    endpointsState?: JSX.Element;
    /** In place of the table: nothing there, or nothing could be read. */
    state?: JSX.Element;
    scrollKey: string;
  },
) => {
  // made once, read from here: the server reads a condition more than once
  const endpointsState = children(() => props.endpointsState);
  const state = children(() => props.state);
  return (
    <div class="wht" data-port="">
      <div class="wht-in" data-scroll-preserve={`${props.scrollKey}-phone`}>
        {props.strip}
        <StatusLine {...props.line} statements={props.statements} t={props.t} refresh={props.refresh} />
        <Show
          when={endpointsState()}
          fallback={
            <Show when={props.endpoints && props.cell}>
              {(cell) => (
                <EndpointStrip
                  endpoints={props.endpoints ?? []}
                  cell={(endpoint) => cell()(endpoint)}
                  waiting={props.endpointsWaiting ?? false}
                  t={props.t}
                />
              )}
            </Show>
          }
        >
          <div class="wht-box">{endpointsState()}</div>
        </Show>
        <div class="wht-scroll" data-scroll-preserve={props.scrollKey}>
          <Show when={props.waiting > 0}>
            <span class="wht-sr" role="status">
              {props.t.loadingRequests}
            </span>
          </Show>
          <Show when={state()} fallback={<RequestTable {...props} />}>
            {state()}
          </Show>
          <p class="wht-kept">{props.t.dataNotice}</p>
        </div>
      </div>
    </div>
  );
};

/** A value as JSON writes it, in its colour. */
const Value = (props: { value: unknown }) => (
  <Show when={typeof props.value === "string"} fallback={<span class="wht-vn">{JSON.stringify(props.value)}</span>}>
    <span class="wht-vs">{`"${String(props.value)}"`}</span>
  </Show>
);

const CopyButton = (props: { label: string; onClick: () => void }) => (
  <button type="button" class="wht-ib" data-size="26" aria-label={props.label} title={props.label} onClick={props.onClick}>
    <i class="ti ti-copy" aria-hidden="true" />
  </button>
);

/** A body or the headers of a request: its fields in two columns or the raw text, and the way to copy it. */
const Part = (props: {
  title: string;
  meta?: string;
  value: unknown;
  t: WebhookMessages;
  copy: (text: string) => void;
  fields?: boolean;
}) => {
  const [raw, setRaw] = createSignal(false);
  const parsed = () => parseJsonLike(props.value);
  const text = () => rawText(props.value);
  const rows = () => {
    const data = parsed();
    return data.ok ? flatten(data.value) : [];
  };
  const showsFields = () => parsed().ok && rows().length > 0 && !raw();
  return (
    <section class="wht-part">
      <h3>
        {props.title}
        <Show when={props.meta}>{(meta) => <em>{meta()}</em>}</Show>
        <span class="wht-end">
          <Show when={props.fields && text() && parsed().ok}>
            <SegmentedControl
              label={props.t.viewAs}
              value={raw() ? "raw" : "fields"}
              onChange={(value) => setRaw(value === "raw")}
              options={[
                { value: "fields", label: props.t.fields },
                { value: "raw", label: props.t.raw },
              ]}
            />
          </Show>
          <Show when={text()}>
            <CopyButton label={props.t.copyPart({ part: props.title })} onClick={() => props.copy(text())} />
          </Show>
        </span>
      </h3>
      <Show when={text()} fallback={<p class="wht-quiet">{props.t.noBody}</p>}>
        <Show when={showsFields()} fallback={<pre class="wht-raw">{text()}</pre>}>
          <dl class="wht-kv">
            <For each={rows()}>
              {([name, value]) => (
                <>
                  <dt title={name}>{name}</dt>
                  <dd>
                    <Show when={props.fields} fallback={String(value)}>
                      <Value value={value} />
                    </Show>
                  </dd>
                </>
              )}
            </For>
          </dl>
        </Show>
      </Show>
    </section>
  );
};

/** The open request beside the list: its tinted head with three facts, then its body, its headers and its address. */
export const WebhookDetail = (props: {
  log: WebhookLog | undefined;
  waiting: boolean;
  notice?: { text: string; onRetry: () => void };
  title: string;
  sign: Sign;
  /** Where it came in (or went) and when. */
  meta: string;
  locale: string;
  t: WebhookMessages;
  closeHref: string;
  onClose: OnNavigate;
  copy: (text: string) => void;
}) => (
  <div class="wht-rq" data-port="">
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
        <Show
          when={props.waiting}
          fallback={
            <Empty icon="file-off" text={props.t.requestGone} action={{ label: props.t.close, icon: "x", href: props.closeHref }} />
          }
        >
          <div class="wht-dhead" data-loading="" aria-hidden="true">
            <span class="wht-sk" data-w="title" />
            <span class="wht-sk" data-w="meta" />
          </div>
          <span class="wht-sr" role="status">
            {props.t.loadingRequests}
          </span>
        </Show>
      }
    >
      {(log) => (
        <>
          <header class="wht-dhead">
            <div class="wht-dtop">
              <Mark sign={props.sign} size="40" />
              <div class="wht-dname">
                <h2 title={props.title}>{props.title}</h2>
                <p>{props.meta}</p>
              </div>
              <span class="wht-dacts">
                <Button
                  variant="secondary"
                  icon="braces"
                  label={props.t.copyJson}
                  onClick={() => props.copy(JSON.stringify(log(), null, 2))}
                />
                <span class="wht-close">
                  <Button variant="ghost" icon="x" label={props.t.close} href={props.closeHref} onNavigate={props.onClose} />
                </span>
              </span>
            </div>
            <dl class="wht-dfacts">
              <div>
                <dt>{props.t.methodLabel}</dt>
                <dd>
                  <Method method={log().method} />
                </dd>
              </div>
              <div>
                <dt>{props.t.answerLabel}</dt>
                <dd>
                  <Answer log={log()} t={props.t} locale={props.locale} />
                </dd>
              </div>
              <div>
                <dt>{log().direction === "incoming" ? props.t.sizeLabel : props.t.colDuration}</dt>
                <dd class="wht-tab">{log().direction === "incoming" ? sizeOf(log(), props.locale) : durationOf(log(), props.locale)}</dd>
              </div>
            </dl>
          </header>
          <div class="wht-parts">
            <Show when={log().error}>
              {(reason) => (
                <Notice tone="bad" title={props.t.noAnswer}>
                  {reason()}
                </Notice>
              )}
            </Show>
            <Part
              title={props.t.contentLabel}
              meta={log().requestContentType?.split(";")[0]}
              value={log().requestBody}
              t={props.t}
              copy={props.copy}
              fields
            />
            <Show when={log().direction === "outgoing"}>
              <Part title={props.t.responseBody} value={log().responseBody} t={props.t} copy={props.copy} fields />
            </Show>
            <Part
              title={props.t.headersCount}
              meta={String(Object.keys(log().requestHeaders ?? {}).length)}
              value={log().requestHeaders}
              t={props.t}
              copy={props.copy}
            />
            <Show when={log().direction === "outgoing"}>
              <Part
                title={props.t.responseHeaders}
                meta={String(Object.keys(log().responseHeaders ?? {}).length)}
                value={log().responseHeaders}
                t={props.t}
                copy={props.copy}
              />
            </Show>
            <section class="wht-part">
              <h3>
                {props.t.addressLabel}
                <span class="wht-end">
                  <CopyButton label={props.t.copyPart({ part: props.t.addressLabel })} onClick={() => props.copy(log().url)} />
                </span>
              </h3>
              <dl class="wht-kv" data-plain="">
                <dt>{props.t.pathLabel}</dt>
                <dd class="wht-mono">{log().direction === "outgoing" ? log().url : log().path || log().url}</dd>
                <dt>{props.t.queryLabel}</dt>
                <dd class={log().query ? "wht-mono" : "wht-quiet"}>{log().query || props.t.noQuery}</dd>
              </dl>
            </section>
          </div>
        </>
      )}
    </Show>
  </div>
);
