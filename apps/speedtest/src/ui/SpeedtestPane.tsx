import { Button, Canvas, Code, Menu, Notice, Pane, SegmentedControl, useToast } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import type { Mode } from "../engine";
import { formatRunningReading, formatSpeedTestReading } from "./format";
import { SpeedtestView } from "./speedtest.port";
import { type CliVariant, createSpeedtest, type Speedtest, type SpeedtestProps } from "./speedtest-state";

export { speedTestMessages } from "./messages";
export { type CliVariant, createSpeedtest, type Speedtest, speedtestSnippet } from "./speedtest-state";

const RUNTIMES: readonly { value: CliVariant; label: string }[] = [
  { value: "cloud", label: "Cloud CLI" },
  { value: "node", label: "Node" },
  { value: "bun", label: "Bun" },
];

const startLabel = (s: Speedtest) =>
  s.running() ? s.t().stop : s.state() === "done" || s.state() === "error" ? s.t().runAgain : s.t().startTest;
const canStart = (s: Speedtest) => s.running() || !(s.disabled() || !s.online() || s.waiting() > 0);
const toggle = (s: Speedtest) => (s.running() ? s.stop() : void s.run());

/**
 * The start of a measurement, for a host that has a head of its own: "Test starten", "Stoppen" while it runs,
 * "Erneut testen" after it. `floats` repeats it for the phone (the host gives the Workspace `speedtestAction`).
 */
export const SpeedtestStart = (props: { speedtest: Speedtest; floats?: boolean }) => (
  <Button
    variant={props.speedtest.running() ? undefined : "primary"}
    floats={props.floats}
    icon={props.speedtest.running() ? "player-stop" : "player-play"}
    disabled={!canStart(props.speedtest)}
    onClick={() => toggle(props.speedtest)}
  >
    {startLabel(props.speedtest)}
  </Button>
);

/** The start as the Workspace's main action, which floats on the phone. */
export const speedtestAction = (s: Speedtest) => ({
  label: startLabel(s),
  icon: s.running() ? "player-stop" : "player-play",
  disabled: !canStart(s),
  onClick: () => toggle(s),
});

/**
 * A measurement on v2, drawn as the approved mockup (`speedtest.port.tsx`): the statement of what happens now, the
 * gauge with the duration, the measurement's facts and notes, the four figures, the course over time and the same
 * measurement for the terminal. A host with a head of its own passes `speedtest` (from `createSpeedtest`) and shows
 * `SpeedtestStart` there; otherwise the start stands at the end of the statement.
 */
export default function SpeedtestPane(
  props: SpeedtestProps & {
    speedtest?: Speedtest;
    label?: string;
    intro?: string;
    footer?: JSX.Element;
    /** What the host says about the server's limit, under the reason of a test that the limit refused. */
    limitNote?: string;
  },
) {
  const s = props.speedtest ?? createSpeedtest(props);
  const t = s.t;
  const toast = useToast();
  const reading = (value: number | null) => formatSpeedTestReading(value, s.locale());
  const seconds = (ms: number) => new Intl.NumberFormat(s.locale(), { maximumFractionDigits: 1 }).format(ms / 1_000);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      s.setCopyFailed(false);
      toast(t().copied, { status: "ok" });
    } catch {
      s.setCopyFailed(true);
      // the reason and the way out stand in the notice (copyFailed); the toast names the outcome
      toast(t().copyFailedTitle, { status: "bad" });
    }
  };
  const lead = () => {
    const result = s.result();
    if (s.state() === "done" && result && !s.copyFailed()) return t().doneAfter({ seconds: seconds(result.duration_ms) });
    return s.phaseLabel();
  };
  const modeLabel = () => (s.mode() === "quick" ? t().quick : t().accurate);
  const measuredAt = () => {
    const result = s.result();
    if (!result) return t().pending;
    const at = new Date(result.timestamp);
    if (Number.isNaN(at.getTime())) return t().pending;
    const time = new Intl.DateTimeFormat(s.locale(), { hour: "2-digit", minute: "2-digit" }).format(at);
    return at.toDateString() === new Date().toDateString()
      ? t().todayAt({ time })
      : `${new Intl.DateTimeFormat(s.locale(), { day: "2-digit", month: "2-digit" }).format(at)}, ${time}`;
  };
  /** A reason stands above the measurement: a failure, a limit, the operator's switch, no network, a failed copy. */
  // a stop the person chose is no reason: the statement says it, and nothing moves
  const reason = () => s.copyFailed() || s.disabled() || !s.online() || s.state() === "error";
  /** A failure is wrong; a limit, an offline device or the operator's switch is a wait or a fact. */
  const wrong = () => s.copyFailed() || (s.state() === "error" && !s.limited() && !s.disabled() && s.online());
  return (
    <Pane label={props.label ?? t().measurement}>
      {/* MOCKUP PORT (cloud-dev/u2-tools-mockup v1, screen speedtest; speedtest.port.css) */}
      <Canvas label={props.label ?? t().measurement} height="fill">
        <SpeedtestView
          notice={
            <Show when={reason()}>
              <Notice tone={wrong() ? "bad" : "note"} title={s.copyFailed() ? t().copyFailedTitle : s.phaseLabel()}>
                {s.status()}
                <Show when={s.limited() && props.limitNote}>{(note) => <p>{note()}</p>}</Show>
              </Notice>
            </Show>
          }
          lead={lead()}
          // while it runs the time left stands beside the phase, also on the phone, where the note at the end leaves
          left={s.running() ? t().remaining({ seconds: s.remaining() }) : undefined}
          serverLabel={t().server}
          server={s.server()}
          note={t().atMost({ mode: modeLabel() })}
          start={props.speedtest ? undefined : <SpeedtestStart speedtest={s} />}
          gauge={{ speed: s.speed(), text: s.reading(), label: s.readingLabel() }}
          running={(value) => formatRunningReading(value, s.locale())}
          // only a running or finished measurement moves; what a stop, a failure or a new start shows stands at once
          glide={s.running() ? s.state() !== "ping" : s.state() === "done"}
          mode={
            <SegmentedControl
              label={t().duration}
              wide
              value={s.mode()}
              onChange={(value) => s.setMode(value as Mode)}
              disabled={s.running()}
              options={[
                { value: "quick", label: t().quick },
                { value: "accurate", label: t().accurate },
              ]}
            />
          }
          modeNote={s.mode() === "quick" ? t().quickDescription : t().accurateDescription}
          facts={{
            title: t().measurement,
            items: [
              { label: t().server, value: s.server() },
              { label: t().measuredAt, value: measuredAt() },
              // the rate stands from the start, so the facts keep their height when a result comes
              {
                label: t().rate,
                value: !s.result()
                  ? t().pending
                  : s.result()?.stable.download && s.result()?.stable.upload
                    ? t().rateSteady
                    : t().rateVaried,
              },
            ],
          }}
          notes={
            <>
              <Show when={props.intro}>{(intro) => <p>{intro()}</p>}</Show>
              <p>{t().dataNotice}</p>
              {props.footer}
            </>
          }
          figures={[
            {
              icon: "download",
              label: "Download",
              value: reading(s.done("download") ? s.download() : null),
              unit: "Mbit/s",
              note: t().downloadNote,
            },
            {
              icon: "upload",
              label: "Upload",
              value: reading(s.done("upload") ? s.upload() : null),
              unit: "Mbit/s",
              note: t().uploadNote,
            },
            {
              icon: "activity",
              label: t().ping,
              value: reading(s.ping()),
              // its unit stays where it is while the digits of a running ping change
              width: s.state() === "ping" ? "4ch" : undefined,
              unit: "ms",
              note: t().jitterValue({ value: reading(s.done("ping") ? (s.progress()?.jitter_ms ?? null) : null) }),
            },
            {
              icon: "activity-heartbeat",
              label: t().loaded,
              value: reading(s.progress()?.loaded_latency_ms ?? null),
              unit: "ms",
              note: t().loadedNote,
            },
          ]}
          course={{
            title: t().throughput,
            hint: t().rampup,
            label: t().throughput,
            empty: t().pending,
            download: s.downloadHistory(),
            upload: s.uploadHistory(),
            seconds: s.historySeconds(),
            ceiling: s.chartCeiling(),
            start: `${reading(0)} s`,
            end: `${reading(s.historySeconds())} s`,
          }}
          terminal={{
            title: t().terminalTitle,
            hint: t().terminalHint,
            code: (
              <Code
                label={t().terminalOutput}
                terminal={{ rows: 9 }}
                copy={{ text: s.snippet(), label: t().command }}
                // a failed copy shows the help to select the text by hand, as a failed copy of the result does; a copy
                // that worked takes it away
                onCopy={(copied) => s.setCopyFailed(!copied)}
              >
                {s.terminal()}
              </Code>
            ),
            actions: (
              <>
                <Button variant="text" onClick={() => s.setJson(!s.json())}>
                  {s.json() ? t().progress : "--json"}
                </Button>
                <Button icon="copy" disabled={!s.result()} label={t().copyResult} onClick={() => void copy(s.finalJson())}>
                  {t().result}
                </Button>
              </>
            ),
            run: (
              <>
                <Menu
                  variant="text"
                  icon="terminal-2"
                  label={t().runtime}
                  items={[
                    {
                      title: t().runtime,
                      choice: s.cliVariant(),
                      onChoose: (value) => s.setCliVariant(value as CliVariant),
                      items: RUNTIMES.map((runtime) => ({ label: runtime.label, value: runtime.value })),
                    },
                  ]}
                >
                  {`${t().runtime} ${RUNTIMES.find((runtime) => runtime.value === s.cliVariant())?.label ?? ""}`}
                </Menu>
              </>
            ),
          }}
        />
      </Canvas>
    </Pane>
  );
}
