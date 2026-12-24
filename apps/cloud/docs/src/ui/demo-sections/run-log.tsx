import { Button, LocaleProvider, RunLog, type RunLogAction, type RunLogProps, type RunStepEntry } from "@k2b/ui";
import { createSignal, For, onCleanup } from "solid-js";
import { DemoCard } from "../DemoCard";
import { DemoGrid } from "./types";

const AT = "2026-11-17T16:42:07Z";
const plan = [
  { label: "Read receipt", icon: "ti ti-file-text", description: "Reads text and line items from the PDF." },
  {
    label: "Search customers",
    icon: "ti ti-user-search",
    description: "Searches the address book for the company, first by customer number, then by name.",
  },
  { label: "Capture data", icon: "ti ti-table-plus", description: "Adds the line items to the project." },
];
const step = (i: number, status: RunStepEntry["status"], message?: string): RunStepEntry => ({
  kind: "step",
  id: `step-${i}`,
  at: AT,
  ...plan[i]!,
  status,
  message,
  startedAt: status === "pending" ? undefined : [AT, "2026-11-17T16:42:10Z", "2026-11-17T16:42:13Z"][i],
  endedAt:
    status === "succeeded" || status === "failed" ? ["2026-11-17T16:42:10Z", "2026-11-17T16:42:13Z", "2026-11-17T16:42:16Z"][i] : undefined,
});
const logs = [
  { kind: "log", id: "log-1", at: AT, level: "info", text: "Received a 2-page PDF" },
  { kind: "log", id: "log-2", at: "2026-11-17T16:42:09Z", level: "info", text: "Read 14 line items" },
  { kind: "log", id: "log-3", at: "2026-11-17T16:42:11Z", level: "warn", text: "Line item 9: quantity unreadable, using 1" },
] as const;
const repeat: RunLogAction = { icon: "ti ti-refresh", label: "Retry", onClick: () => {} };
const actions: RunLogAction[] = [repeat, { icon: "ti ti-pencil", label: "Change", primary: true, href: "#runlog-live" }];
const running: RunLogProps = {
  state: "running",
  duration: 6000,
  meta: "today, 16:42",
  entries: [step(0, "succeeded"), step(1, "running"), step(2, "pending"), ...logs],
};
const succeeded: RunLogProps = {
  ...running,
  state: "succeeded",
  entries: [step(0, "succeeded"), step(1, "succeeded"), step(2, "succeeded"), ...logs],
  actions: [repeat],
};
const failed: RunLogProps = {
  ...running,
  state: "failed",
  duration: 8000,
  entries: [
    step(0, "succeeded"),
    step(1, "failed", "No customer with customer number C-20418 in the address book. Check the customer number and retry the run."),
    step(2, "pending"),
    ...logs,
    { kind: "log", id: "log-4", at: "2026-11-17T16:42:13Z", level: "error", text: "No customer with C-20418 in the address book" },
  ],
  actions,
};

/** Fictional v13 states, shared with the catalog browser harness. RunLog itself never simulates a run. */
export const runLogExamples: readonly { id: string; title: string; props: RunLogProps; primary?: "ai"; locale?: string }[] = [
  {
    id: "idle",
    title: "Not run yet",
    props: {
      state: "idle",
      entries: [],
      meta: "Record receipts",
      actions: [{ icon: "ti ti-player-play", label: "Run", primary: true, onClick: () => {} }],
    },
    primary: "ai",
  },
  { id: "starting", title: "Starting", props: { state: "starting", entries: [], meta: "today, 16:42" }, primary: "ai" },
  {
    id: "idle-plan",
    title: "Before run · plan reserved",
    props: { state: "idle", entries: plan.map((_, i) => step(i, "pending")) },
    primary: "ai",
  },
  {
    id: "starting-plan",
    title: "Starting · plan reserved",
    props: { state: "starting", entries: plan.map((_, i) => step(i, "pending")) },
    primary: "ai",
  },
  { id: "running", title: "Active", props: running, primary: "ai" },
  {
    id: "late-step",
    title: "Step added later",
    props: {
      ...running,
      entries: [...running.entries, { kind: "step", id: "late", at: AT, label: "Print labels", status: "pending" }],
    },
    primary: "ai",
  },
  { id: "succeeded", title: "Done · one action", props: succeeded, primary: "ai" },
  { id: "failed", title: "Failed · several actions", props: failed, primary: "ai" },
  {
    id: "skipped",
    title: "Done · skipped",
    props: {
      ...succeeded,
      entries: [step(0, "succeeded"), step(1, "skipped", "Customer was already on the receipt"), step(2, "succeeded"), ...logs],
    },
    primary: "ai",
  },
  {
    id: "step-states",
    title: "All step states",
    props: {
      ...failed,
      output: "hidden",
      actions: [],
      entries: [
        step(0, "succeeded"),
        step(1, "failed", "Customer number missing"),
        step(2, "running"),
        { kind: "step", id: "skip", at: AT, label: "Check prices", status: "skipped", message: "Not needed, fixed price" },
        { kind: "step", id: "pending", at: AT, label: "Send confirmation", status: "pending" },
      ],
    },
    primary: "ai",
  },
  { id: "output-open", title: "Output open", props: { ...running, output: "open" }, primary: "ai" },
  {
    id: "empty-output-open",
    title: "Output open · still empty",
    props: { ...running, output: "open", entries: plan.map((_, i) => step(i, "pending")) },
    primary: "ai",
  },
  { id: "failed-output-open", title: "Error output open", props: { ...failed, output: "open" }, primary: "ai" },
  {
    id: "many",
    title: "Many steps · earlier output",
    props: {
      ...running,
      output: "open",
      olderCount: 312,
      entries: [
        ...Array.from(
          { length: 13 },
          (_, i): RunStepEntry => ({
            kind: "step",
            id: `lager-${i}`,
            at: AT,
            label: `Reconcile warehouse ${i + 1}`,
            status: i < 10 ? "succeeded" : i === 10 ? "running" : "pending",
          }),
        ),
        ...logs,
      ],
    },
    primary: "ai",
  },
  {
    id: "many-first",
    title: "Many steps · first step running",
    props: {
      ...running,
      entries: Array.from(
        { length: 13 },
        (_, i): RunStepEntry => ({
          kind: "step",
          id: `first-${i}`,
          at: AT,
          label: `Reconcile warehouse ${i + 1}`,
          status: i === 0 ? "running" : "pending",
        }),
      ),
    },
    primary: "ai",
  },
  {
    id: "step-durations",
    title: "Step duration · milliseconds to minutes",
    props: {
      ...succeeded,
      actions: [],
      entries: [
        { ...step(0, "succeeded"), startedAt: AT, endedAt: "2026-11-17T16:42:07.400Z" },
        { ...step(1, "succeeded"), startedAt: AT, endedAt: "2026-11-17T16:42:08.250Z" },
        { ...step(2, "succeeded"), startedAt: AT, endedAt: "2026-11-17T16:43:37Z" },
      ],
    },
    primary: "ai",
  },
  {
    id: "no-steps",
    title: "No steps",
    props: {
      state: "succeeded",
      duration: 1000,
      entries: [{ kind: "log", id: "none", at: AT, level: "info", text: "Nothing to do" }],
      meta: "today, 16:42",
    },
    primary: "ai",
  },
  {
    id: "no-output",
    title: "No output yet",
    props: { ...running, entries: [step(0, "running"), step(1, "pending"), step(2, "pending")] },
    primary: "ai",
  },
  {
    id: "disconnected",
    title: "App: disconnected",
    props: { ...running, meta: "Record receipts · Connection lost, reconnecting …" },
    primary: "ai",
  },
  { id: "reconnected", title: "App: reconnected", props: { ...running, meta: "Record receipts · reconnected" }, primary: "ai" },
  { id: "compact-running", title: "Compact · running", props: { ...running, size: "compact" }, primary: "ai" },
  { id: "compact-done", title: "Compact · done", props: { ...succeeded, size: "compact" }, primary: "ai" },
  { id: "compact-failed", title: "Compact · failed", props: { ...failed, size: "compact" }, primary: "ai" },
  {
    id: "compact-idle",
    title: "Compact · before run",
    props: {
      state: "idle",
      entries: [],
      size: "compact",
      meta: "Record receipts",
      actions: [{ icon: "ti ti-player-play", label: "Run", primary: true, onClick: () => {} }],
    },
    primary: "ai",
  },
  { id: "app-running", title: "App · primary colour", props: { ...running, meta: "Record receipts · today, 16:42 · live" } },
  { id: "app-failed", title: "App · one action", props: { ...failed, actions: [{ ...repeat, primary: true }] } },
  { id: "english", title: "English · inherited locale", props: { ...failed, meta: "today, 16:42" }, locale: "en" },
];

function RunLogLiveDemo() {
  const [value, setValue] = createSignal<RunLogProps>({ state: "idle", entries: [], meta: "Record receipts" });
  const [feedback, setFeedback] = createSignal("");
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  onCleanup(stop);
  const play = (fail: boolean) => {
    stop();
    const frames: RunLogProps[] = [
      { state: "starting", entries: [], meta: "today, 16:42" },
      { ...running, duration: 1000, entries: [step(0, "running"), step(1, "pending"), step(2, "pending")] },
      running,
      fail ? failed : succeeded,
    ];
    let index = 0;
    setValue(frames[index++]!);
    timer = setInterval(() => {
      setValue(frames[index++]!);
      if (index === frames.length) stop();
    }, 1100);
  };
  return (
    <DemoCard
      id="runlog-live"
      chip={{ kind: "component", name: "RunLog", from: "@k2b/ui" }}
      description="Live demo: the example app supplies state, time and entries. The card keeps its height once running."
      code={"<RunLog state={run.state} entries={run.entries} duration={run.duration} meta={run.meta} />"}
    >
      <LocaleProvider locale="en-GB">
        <div data-k2b-primary="ai" class="ui-run-log-demo">
          <div class="ui-run-log-demo__controls">
            <Button size="sm" onClick={() => play(false)}>
              Play run
            </Button>
            <Button size="sm" onClick={() => play(true)}>
              Failed run
            </Button>
            <Button
              size="sm"
              onClick={() => {
                stop();
                setValue({ ...running, meta: "Connection lost, reconnecting …" });
              }}
            >
              Disconnect
            </Button>
          </div>
          <RunLog {...value()} actions={value().state === "failed" ? [{ ...repeat, onClick: () => play(false) }, actions[1]!] : []} />
          <span role="status">{feedback()}</span>
          <Button
            size="sm"
            variant="text"
            onClick={() => {
              stop();
              setValue({ state: "idle", entries: [] });
              setFeedback("Reset");
            }}
          >
            Reset
          </Button>
        </div>
      </LocaleProvider>
    </DemoCard>
  );
}

function RunLogExample(props: { example: (typeof runLogExamples)[number] }) {
  const [older, setOlder] = createSignal(props.example.props.olderCount ?? 0);
  const [loaded, setLoaded] = createSignal(0);
  const [feedback, setFeedback] = createSignal("");
  return (
    <DemoCard
      id={`runlog-${props.example.id}`}
      chip={{ kind: "component", name: "RunLog", from: "@k2b/ui" }}
      description={props.example.title}
      code={`<RunLog state="${props.example.props.state}" entries={entries} size="${props.example.props.size ?? "full"}" output="${props.example.props.output ?? "closed"}" />`}
    >
      <LocaleProvider locale={props.example.locale ?? "en-GB"}>
        <div class="ui-run-log-demo" data-k2b-primary={props.example.primary}>
          <RunLog
            {...props.example.props}
            entries={[
              ...Array.from({ length: loaded() }, (_, i) => ({
                kind: "log" as const,
                id: `older-${i}`,
                at: AT,
                level: "info" as const,
                text: `Earlier output ${i + 1}`,
              })),
              ...props.example.props.entries,
            ]}
            olderCount={older()}
            onLoadOlder={() => {
              setLoaded(older());
              setOlder(0);
              setFeedback("Earlier output loaded");
            }}
            actions={props.example.props.actions?.map((action) =>
              action.href ? action : { ...action, onClick: () => setFeedback(`${action.label} requested`) },
            )}
          />
          <span class="ui-run-log-demo__feedback" role="status">
            {feedback()}
          </span>
        </div>
      </LocaleProvider>
    </DemoCard>
  );
}

export function RunLogDemos() {
  return (
    <DemoGrid columns="one">
      <RunLogLiveDemo />
      <For each={runLogExamples}>{(example) => <RunLogExample example={example} />}</For>
    </DemoGrid>
  );
}
