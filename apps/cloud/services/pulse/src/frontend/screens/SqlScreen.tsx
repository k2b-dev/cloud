import { navigate, swapPage } from "@k2b/ssr/nav";
import { downloadFileFromContent, isComposingKey } from "@k2b/stdlib/browser";
import { AutocompleteEditor, Chart, highlightSql, useLocale } from "@k2b/ui";
import {
  Band,
  Bar,
  Button,
  Canvas,
  Empty,
  Field,
  Illustration,
  Inline,
  Input,
  Kbd,
  Notice,
  Pane,
  Popover,
  Section,
  Table,
  Text,
  usePhone,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { PulseNav } from "../../contracts";
import { sqlCsvLines } from "../../sql-result-csv";
import { usePulseMessages } from "../use-messages";
import { buildPulseWorkspaceHref, readWorkspacePathState, type WorkspaceRouteState } from "../workspace/routes";
import { createSqlConsoleController, type SqlStatusBand, sqlConsoleInitialState } from "../workspace/sql-console-controller";
import { readSqlDraftHistory, sqlDraftHistoryState } from "../workspace/sql-draft-history";
import { sqlResultChart } from "../workspace/sql-result-chart";
import type { PulseWorkspaceProps } from "../workspace/types";
import BaseFrame from "./BaseFrame";
import { useScreenMessages } from "./messages";
import { SqlNavigator } from "./SqlNavigator";
import { PulseChartTone } from "./sources-drawings";

const NUMERIC = /^(?:U?Int\d+|Float\d+|Decimal(?:\d+)?(?:\([^)]*\))?)$/;

export type SqlScreenProps = {
  /** The sidebar's bases. */
  nav: PulseNav;
  baseId: string;
  baseName: string;
  sourceCount: number;
  route: WorkspaceRouteState;
  snapshot: PulseWorkspaceProps["initialSql"];
  widths?: readonly (number | null)[];
  timeZone?: string;
};

/**
 * The SQL console of a base on v2: the editor (a rich component of its own) in a canvas, its parameters as fields,
 * the run bar with the page's one primary "Run", then the outcome: diagnoses as notices, the chart and the table.
 * The draft lives in the address and the history entry, so reload and back keep it.
 */
export default function SqlScreen(props: SqlScreenProps) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const locale = useLocale();
  const phone = usePhone();
  const [mounted, setMounted] = createSignal(false);
  const compact = () => mounted() && phone();
  const base = () => ({ id: props.baseId, name: props.baseName });
  const [linkTooLong, setLinkTooLong] = createSignal(false);
  const parameterInputs = new Map<string, HTMLInputElement | HTMLTextAreaElement>();
  const focusParameter = (name: string) => {
    const input = parameterInputs.get(name);
    input?.focus({ preventScroll: true });
    input?.scrollIntoView({ block: "nearest" });
  };
  const c = createSqlConsoleController({
    base: base(),
    initial: sqlConsoleInitialState(props.route, props.snapshot),
    onRouteChange: (state) => {
      // Editing is not navigation: the editor, its caret and a running query stay.
      const settings = readWorkspacePathState(window.location.href, props.baseId).settings;
      const route = { ...state, settings };
      const href = buildPulseWorkspaceHref({ baseId: props.baseId, state: route });
      setLinkTooLong(state.sql !== undefined && !new URL(href, window.location.origin).searchParams.has("sql"));
      navigate(href, { scroll: "manual", replace: true, state: sqlDraftHistoryState(window.history.state, props.baseId, route) });
    },
    onAssistantLaunched: (launch) => void swapPage(launch.href),
    focusParameter,
  });
  onMount(() => {
    setMounted(true);
    const draft = readSqlDraftHistory(window.history.state, props.baseId, window.location.href);
    if (!draft) return;
    if (draft.sql !== undefined) c.setSql(draft.sql);
    for (const [name, value] of Object.entries(draft.params ?? {})) c.setParameter(name, value);
  });
  const running = () => c.state().kind === "running";
  const runOrCancel = () => {
    void (running() ? c.cancel() : c.run());
  };
  const band = () => c.statusBand();
  const missing = createMemo(c.missingParameter);
  const result = () => (c.state().kind === "ok" ? c.lastResult() : null);
  const rowKeys = createMemo(() => new Map((result()?.rows ?? []).map((row, index) => [row, String(index)])));
  // The last result's chart stays while a new run is under way, so nothing below it moves.
  const chart = createMemo(() => {
    const value = c.state().kind === "ok" || running() ? c.lastResult() : null;
    return value ? sqlResultChart(value, locale()) : null;
  });
  const drawn = () => {
    const value = chart();
    return value?.kind === "chart" ? value : null;
  };
  const count = (value: number) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(value);
  const decimal = (value: number) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(value);
  const runDiagnosis = () => {
    const state = c.state();
    // Missing has its own notice below; quota owns the reset time.
    return state.kind === "error" && !(state.code === "PARAMETER_MISSING" && missing()) && !(state.code === "QUOTA" && c.quotaBlocked())
      ? c.runErrorBand()
      : null;
  };
  const diagnoses = () =>
    [
      running() ? null : runDiagnosis(),
      running() ? null : c.quotaBand(),
      c.assistantState() === "failed" ? c.assistantBand() : null,
      c.quotaBlocked() ? null : c.limitsErrorBand(),
    ].filter((entry): entry is SqlStatusBand => entry !== null);
  const recoveryDisabled = (action: NonNullable<SqlStatusBand["action"]>) => {
    if (action.kind === "retry") return !c.canRun();
    if (action.kind === "retry-limits") return c.limitsLoading();
    if (action.kind === "retry-assistant") return c.assistantState() === "launching";
    return false;
  };
  /** The result's one statement: how many rows and what it cost, the state of the run, or what is ready. */
  const summary = () => {
    const value = result();
    if (band().kind === "ok" && value)
      return `${t().sqlResultRows({ count: value.rowCount, formatted: count(value.rowCount) })} · ${decimal(value.stats.elapsedMs)} ms`;
    if (running()) return `${band().title ?? band().message} · ${c.runningElapsedText()}`;
    // before the first run the empty state below says what to do; the summary stays silent
    if (c.state().kind === "empty" && band().kind === "neutral") return undefined;
    return band().title && band().message !== band().title ? `${band().title} · ${band().message}` : (band().title ?? band().message);
  };
  // The console shows what the query returned, so numbers keep their raw digits (IDs, years, ports).
  const cellText = (value: unknown) =>
    value === null || value === undefined ? "NULL" : typeof value === "object" ? JSON.stringify(value) : String(value);
  const columns = createMemo(() => {
    const { columns: list, rows } = result() ?? { columns: [], rows: [] };
    // A column is as wide as its name and its longest value ask for. The values stop at an even share of the room beside
    // the navigator (815 px in a window of 1440), so long ones do not push the last columns out of sight.
    const share = Math.floor(815 / list.length);
    return list.map((column, index) => {
      const numeric = NUMERIC.test(column.type.replace(/^Nullable\((.*)\)$/, "$1"));
      const longest = rows.reduce((length, row) => Math.max(length, cellText(row[index]).length), 0);
      // figures of equal width are wider than letters
      const values = Math.min(share, Math.ceil(longest * (numeric ? 9 : 7.5) + 32));
      return {
        title: column.name,
        width: { min: 78, default: Math.max(120, Math.min(320, column.name.length * 9 + 40), values) },
        align: numeric ? ("end" as const) : ("start" as const),
        cell: (row: unknown[]) => cellText(row[index]),
      };
    });
  });
  let editor: HTMLTextAreaElement | undefined;
  const focusEditor = () => editor?.focus({ preventScroll: true });
  const insert = (field: string) => {
    if (!editor || running()) return;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    c.setSql(c.sql().slice(0, start) + field + c.sql().slice(end));
    focusEditor();
    editor.setSelectionRange(start + field.length, start + field.length);
  };
  const csv = () => {
    const value = result();
    if (value) downloadFileFromContent("\uFEFF" + [...sqlCsvLines(value)].join("\r\n"), "pulse.csv", "text/csv;charset=utf-8");
  };
  const [chartOpen, setChartOpen] = createSignal(false);
  return (
    <BaseFrame
      nav={props.nav}
      baseName={props.baseName}
      baseId={props.baseId}
      view="sql"
      sourceCount={props.sourceCount}
      end={
        <Button
          icon="sparkles"
          label={t().sqlAskAssistant}
          busy={c.assistantState() === "launching"}
          onClick={() => void c.launchAssistant()}
        />
      }
    >
      <Pane.Split persist={{ key: "pulse-sql", widths: props.widths, max: 560 }}>
        <Pane
          label={words().sql}
          head={
            <Bar
              start={
                <Inline>
                  <Text icon="code" weight="strong">
                    {words().sql}
                  </Text>
                  <Show when={!compact()}>
                    <Text muted>{props.baseName}</Text>
                  </Show>
                </Inline>
              }
              end={
                <>
                  <Button icon="table" label={t().sqlNavigator} opensSide />
                  <Button
                    variant={running() ? "secondary" : "primary"}
                    icon={compact() ? undefined : running() ? "player-stop" : "player-play"}
                    disabled={!running() && !c.canRun()}
                    onClick={runOrCancel}
                  >
                    {running() ? t().sqlCancel : t().sqlRun}
                  </Button>
                  <Show when={!compact()}>
                    <Kbd keys="mod+enter" />
                  </Show>
                </>
              }
            />
          }
          scrollKey="pulse-sql"
          foot={
            <Bar
              start={
                <Text type="meta" muted>
                  {t().sqlReadOnly}
                </Text>
              }
              end={
                <>
                  <Show when={c.limits()}>
                    {(limits) => (
                      <Text type="meta" muted>
                        {t().sqlReadLimit({ rows: count(limits().maxRows) })}
                      </Text>
                    )}
                  </Show>
                  <Popover
                    icon="info-circle"
                    label={t().settingsSqlLimits}
                    title={t().settingsSqlLimits}
                    content={
                      <Inline>
                        <Show when={result()}>
                          {(value) => (
                            <Text type="meta" muted>
                              {t().sqlReadBytes({ read: decimal(value().stats.readBytes / 1024 ** 2) })}
                            </Text>
                          )}
                        </Show>
                        <Text type="meta" tone={c.inputBytesOverLimit() ? "bad" : undefined} muted={!c.inputBytesOverLimit()}>
                          {c.inputBytes()}
                        </Text>
                        <Text type="meta" tone={c.inputParametersOverLimit() ? "bad" : undefined} muted={!c.inputParametersOverLimit()}>
                          {c.inputParameters()}
                        </Text>
                        <For each={c.limitSegments()}>
                          {(segment) => (
                            <Text type="meta" muted={!limitTone(segment.kind)} tone={limitTone(segment.kind)}>
                              {segment.text}
                            </Text>
                          )}
                        </For>
                      </Inline>
                    }
                  />
                </>
              }
            />
          }
        >
          <Canvas label="SQL" height={Math.min(18, Math.max(8, c.sql().split("\n").length + 1)) * 20 + 24}>
            <AutocompleteEditor
              aria-label="SQL"
              textareaRef={(element) => {
                editor = element;
              }}
              value={c.sql}
              onValueChange={c.setSql}
              highlight={highlightSql}
              variant="embedded"
              fill
              lineNumbers
              markedLine={(() => {
                const state = c.state();
                return state.kind === "error" ? state.details.line : undefined;
              })()}
              readOnly={running()}
              onSubmit={runOrCancel}
              placeholder="SELECT …"
            />
          </Canvas>
          <Show when={c.parameterNames().length > 0}>
            <Band>
              <Field.Row>
                <For each={c.parameterNames()}>
                  {(name) => {
                    onCleanup(() => parameterInputs.delete(name));
                    return (
                      <Field name={`param-${name}`} label={`:${name}`} error={missing()?.name === name ? missing()?.message : undefined}>
                        <Input
                          value={c.parameterValues()[name] ?? ""}
                          placeholder={t().sqlParameterFocus}
                          disabled={running()}
                          ref={(element) => parameterInputs.set(name, element)}
                          onInput={(value) => c.setParameter(name, value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !isComposingKey(event)) {
                              event.preventDefault();
                              runOrCancel();
                            }
                          }}
                        />
                      </Field>
                    );
                  }}
                </For>
              </Field.Row>
            </Band>
          </Show>
          <Show when={missing()}>
            {(entry) => (
              <Notice
                tone="bad"
                icon="forms"
                title={t().sqlNotStarted}
                actions={[{ label: t().sqlParameterFocus, icon: "forms", onClick: () => focusParameter(entry().name) }]}
              >
                {entry().message}
              </Notice>
            )}
          </Show>
          <For each={diagnoses()}>
            {(diagnosis) => (
              <Notice
                tone={(diagnosis.diagnosis?.kind ?? diagnosis.kind) === "error" ? "bad" : "warn"}
                icon="alert-circle"
                title={diagnosis.diagnosis?.title ?? diagnosis.title ?? diagnosis.message}
                actions={
                  diagnosis.action && !["cancel", "focus-parameter"].includes(diagnosis.action.kind)
                    ? [
                        {
                          label: diagnosis.action.label,
                          icon: "refresh",
                          disabled: recoveryDisabled(diagnosis.action),
                          onClick: () => void diagnosis.action?.run(),
                        },
                      ]
                    : undefined
                }
              >
                {diagnosis.diagnosis?.message ?? (diagnosis.title && diagnosis.message !== diagnosis.title ? diagnosis.message : "")}
              </Notice>
            )}
          </For>
          <Show when={linkTooLong()}>
            <Notice tone="warn" icon="link">
              {t().sqlLinkTooLong}
            </Notice>
          </Show>
          <Bar
            start={
              <Inline>
                <Text weight="strong">{words().result}</Text>
                <Text type="meta" muted>
                  {summary()}
                </Text>
              </Inline>
            }
            end={
              <>
                <Show when={drawn()}>
                  <Button
                    variant="ghost"
                    icon="chart-line"
                    label={words().chart}
                    pressed={chartOpen()}
                    onClick={() => setChartOpen((value) => !value)}
                  />
                </Show>
                <Show when={result()}>
                  <Button variant="ghost" icon="file-type-csv" label={t().sqlCsv} onClick={csv} />
                </Show>
              </>
            }
          />
          <Show when={chartOpen() && drawn()}>
            {(value) => (
              <Section
                icon="chart-line"
                title={words().chart}
                summary={
                  value().truncated
                    ? `${t().sqlChartCut({
                        seriesShown: count(value().cut.seriesShown),
                        seriesTotal: count(value().cut.seriesTotal),
                        pointsShown: count(value().cut.pointsShown),
                        pointsTotal: count(value().cut.pointsTotal),
                      })} · ${t().sqlChartCutHint}`
                    : // a chart that shows everything needs no words about its limits
                      undefined
                }
              >
                <Canvas label={words().chart} height={240}>
                  {/* the first series in Pulse's colour: the chart belongs to the app that owns the data */}
                  <PulseChartTone>
                    <Chart {...value().chart} legendPlacement="top-start" style={{ height: "100%" }} />
                  </PulseChartTone>
                </Canvas>
              </Section>
            )}
          </Show>
          <Show
            when={result() || running()}
            fallback={
              <Show when={diagnoses().length === 0 && !missing()}>
                <Empty illustration={<Illustration name="preview" />} text={t().sqlEmptyHint} />
              </Show>
            }
          >
            <Table
              label={t().sqlResultTable}
              rows={result()?.rows ?? []}
              virtual={{ lines: 1 }}
              rowKey={(row) => rowKeys().get(row) ?? ""}
              sticky
              loading={running() ? { rows: Math.min(8, Math.max(3, result()?.rows.length ?? 5)) } : undefined}
              empty={{ illustration: <Illustration name="welcome" />, text: t().sqlNoRows }}
              columns={columns()}
            />
          </Show>
          <Show when={result()?.truncated}>
            <Notice tone="warn">{t().sqlTableCut({ rows: count(result()?.rowCount ?? 0) })}</Notice>
          </Show>
        </Pane>
        <SqlNavigator controller={c} insert={insert} focusEditor={focusEditor} timeZone={props.timeZone} />
      </Pane.Split>
    </BaseFrame>
  );

  /** The limit a failed or cut run hit stands out: red when it stopped the run, orange when it cut or queued it. */
  function limitTone(kind: string): "bad" | "warn" | undefined {
    const state = c.state();
    const code = state.kind === "error" ? state.code : "";
    if (
      (kind === "memory" && code === "MEMORY_LIMIT") ||
      (kind === "time" && code === "TIME_LIMIT") ||
      (kind === "result" && code === "RESULT_TOO_LARGE")
    )
      return "bad";
    if (
      (kind === "result" && state.kind === "ok" && c.lastResult()?.truncated) ||
      (kind === "queue" && ["BUSY", "QUEUE_FULL"].includes(code)) ||
      (kind === "quota" && c.quotaBlocked())
    )
      return "warn";
    return undefined;
  }
}
