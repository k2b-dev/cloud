import { Band, Bar, closeSide, Dialog, Digest, Empty, Illustration, Input, List, Pane, Row, Tabs, Text, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { usePulseMessages } from "../use-messages";
import type { SqlConsoleController } from "../workspace/sql-console-controller";
import { sqlTables } from "../workspace/sql-tables";
import { useScreenMessages } from "./messages";

const tables = Object.entries(sqlTables).map(([name, columns]) => ({ name, fields: Object.entries(columns) }));

export function SqlNavigator(props: {
  controller: SqlConsoleController;
  insert: (field: string) => void;
  focusEditor: () => void;
  timeZone?: string;
}) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const locale = useLocale();
  const [history, setHistory] = createSignal(false);
  const [search, setSearch] = createSignal("");
  const [expanded, setExpanded] = createSignal(new Set(["events"]));
  const [collapsedMatches, setCollapsedMatches] = createSignal(new Set<string>());
  const term = () => search().trim().toLowerCase();
  const isOpen = (name: string) => (term() ? !collapsedMatches().has(name) : expanded().has(name));
  const expand = (name: string, open: boolean) => {
    if (term())
      setCollapsedMatches((folded) => {
        const next = new Set(folded);
        if (open) next.delete(name);
        else next.add(name);
        return next;
      });
    else
      setExpanded((expanded) => {
        const next = new Set(expanded);
        if (open) next.add(name);
        else next.delete(name);
        return next;
      });
  };
  const matches = createMemo(() =>
    tables.filter((table) => table.name.includes(term()) || table.fields.some(([field]) => field.includes(term()))),
  );
  const clock = createMemo(() => new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", timeZone: props.timeZone }));
  // Touch does not necessarily focus the pressed row. Each tab supplies its own mounted element.
  let fieldSearch: HTMLInputElement | HTMLTextAreaElement | undefined;
  let historyHint: HTMLSpanElement | undefined;
  const running = () => props.controller.state().kind === "running";
  const entries = createMemo(() =>
    props.controller.history().map((run) => ({
      id: run.id,
      text: (
        <Text mono title={run.sql}>
          {run.sql.replace(/\s+/g, " ").trim().slice(0, 120)}
        </Text>
      ),
      time: clock().format(run.at),
      at: new Date(run.at).toISOString(),
      icon: { ok: "check", error: "alert-circle", cancelled: "player-stop", running: "clock" }[run.status],
      iconLabel: { ok: t().sqlRan, error: t().sqlError, cancelled: t().sqlCancelled, running: t().sqlRunning }[run.status],
      tone: run.status === "error" ? ("bad" as const) : undefined,
      onOpen: running()
        ? undefined
        : async () => {
            if (
              props.controller.hasDraft() &&
              !(await Dialog.confirm({ title: t().sqlReplaceDraft, confirm: t().sqlReplace, cancel: t().cancel }))
            )
              return;
            if (historyHint) closeSide(historyHint);
            props.controller.recall(run);
            props.focusEditor();
          },
    })),
  );
  return (
    <Pane
      side
      width={{ min: 256, default: 310 }}
      label={t().sqlNavigator}
      persistIndex={0}
      head={
        <Bar
          start={
            <Tabs
              label={t().sqlNavigator}
              items={[
                { label: t().sqlCatalog, icon: "table", current: !history(), onClick: () => setHistory(false) },
                { label: words().historyTitle, icon: "history", current: history(), onClick: () => setHistory(true) },
              ]}
            />
          }
        />
      }
    >
      <Show
        when={!history()}
        fallback={
          <Show when={entries().length} fallback={<Empty illustration={<Illustration name="welcome" />} text={t().sqlHistoryEmpty} />}>
            <Digest timeline label={words().historyTitle} activity={entries()} />
            <Band>
              <Text muted type="meta">
                <span ref={historyHint}>{t().sqlHistoryHint}</span>
              </Text>
            </Band>
          </Show>
        }
      >
        <Band>
          <Input
            type="search"
            ref={(element) => {
              fieldSearch = element;
            }}
            value={search()}
            label={t().sqlFieldSearch}
            placeholder={t().sqlFieldSearch}
            onInput={(value) => {
              setSearch(value);
              setCollapsedMatches(new Set<string>());
            }}
          />
        </Band>
        <Show when={matches().length} fallback={<Empty illustration={<Illustration name="search" />} text={t().sqlNoMatches} />}>
          <List label={t().sqlCatalog} onExpandedChange={expand}>
            <For each={matches()}>
              {(table) => {
                const open = () => isOpen(table.name);
                const fields = createMemo(() =>
                  table.name.includes(term()) ? table.fields : table.fields.filter(([name]) => name.includes(term())),
                );
                return (
                  <>
                    <Row
                      level={1}
                      value={table.name}
                      lines={[table.name]}
                      strong
                      expanded={open()}
                      icon="table"
                      onOpen={() => expand(table.name, !open())}
                    />
                    <Show when={open()}>
                      <For each={fields()}>
                        {([name, type]) => (
                          <Row
                            level={2}
                            value={table.name + "." + name}
                            lines={[<Text mono>{name}</Text>]}
                            time={
                              <Text type="meta" muted title={type}>
                                {type.replace(/^DateTime64\(.+\)$/, "DateTime64").replace(/^LowCardinality\((.+)\)$/, "$1")}
                              </Text>
                            }
                            onOpen={
                              running()
                                ? undefined
                                : () => {
                                    if (fieldSearch) closeSide(fieldSearch);
                                    props.insert(name);
                                  }
                            }
                          />
                        )}
                      </For>
                    </Show>
                  </>
                );
              }}
            </For>
          </List>
        </Show>
      </Show>
    </Pane>
  );
}
