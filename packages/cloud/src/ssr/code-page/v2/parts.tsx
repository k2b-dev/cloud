import { dates } from "@k2b/stdlib";
import { Button, type ShowToast } from "@k2b/ui/v2";
import { Show } from "solid-js";
import type { CodePageRun } from "../data";
import type { CodeProjectText } from "./CodeProject";
import type { CodeProjectMessages } from "./messages";

/** Copies a value and says so in a toast; a refused clipboard says that too. */
export const copyText = async (value: string, toast: ShowToast, v: CodeProjectMessages) => {
  try {
    await navigator.clipboard.writeText(value);
    toast(v.copied, { status: "ok" });
  } catch {
    toast(v.copyFailed, { status: "bad" });
  }
};

/** An empty or failed place: a round sign, one line in bold, one quiet sentence, at most one deed. */
export function Empty(props: {
  icon: string;
  title: string;
  text: string | null;
  tone?: "bad";
  retry?: { label: string; onClick: () => void };
  /** A way on from here, such as the versions while Files shows none. */
  link?: { label: string; href: string; icon: string };
}) {
  return (
    <div class="cp-empty" data-tone={props.tone}>
      <span class="cp-ic" aria-hidden="true">
        <i class={`ti ti-${props.icon}`} />
      </span>
      <p class="cp-t1">{props.title}</p>
      <Show when={props.text}>
        <p class="cp-t2">{props.text}</p>
      </Show>
      <Show when={props.retry}>
        {(retry) => (
          <Button icon="refresh" onClick={() => retry().onClick()}>
            {retry().label}
          </Button>
        )}
      </Show>
      <Show when={props.link}>
        {(link) => (
          <Button icon={link().icon} href={link().href}>
            {link().label}
          </Button>
        )}
      </Show>
    </div>
  );
}

/** A run's state as the dot's tone: a dot alone for success, red for failure, the app's tone while it runs. */
export const runTone = (state: CodePageRun["state"]) =>
  state === "succeeded" ? undefined : state === "failed" || state === "cancelled" ? "bad" : state === "skipped" ? "none" : "run";

/** The word beside the dot; success says nothing, the dot is enough. */
export const runWord = (state: CodePageRun["state"], v: CodeProjectMessages): string =>
  state === "failed"
    ? v.runFailed
    : state === "cancelled"
      ? v.runCancelled
      : state === "skipped"
        ? v.runSkipped
        : state === "queued"
          ? v.runQueued
          : state === "running"
            ? v.runRunning
            : "";

/** The full word of a state, for the detail and for assistive technology. */
export const runStateWord = (state: CodePageRun["state"], v: CodeProjectMessages): string =>
  state === "succeeded" ? v.runDone : runWord(state, v);

/** "Zeitplan", "Seite", "Ereignis", "von Hand". */
export const triggerWord = (trigger: CodePageRun["trigger"], v: CodeProjectMessages): string =>
  ({ schedule: v.triggerSchedule, path: v.triggerPath, event: v.triggerEvent, manual: v.triggerManual })[trigger];

/** How long a run took, "4,2 s" or "1 min 5 s"; empty while it has not ended. */
export const runDuration = (run: Pick<CodePageRun, "startedAt" | "endedAt">, locale: string): string => {
  if (!run.startedAt || !run.endedAt) return "";
  const ms = Math.max(0, Date.parse(run.endedAt) - Date.parse(run.startedAt));
  if (ms < 60_000) return `${(ms / 1000).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
  const minutes = Math.floor(ms / 60_000);
  return `${minutes} min ${Math.round((ms % 60_000) / 1000)} s`;
};

/**
 * Whether a moment fell on the page's today or yesterday in its time zone: by calendar days, never by 24 hours, since
 * the day of a clock change has 23 or 25 of them.
 */
export const relativeDay = (iso: string, now: string, timeZone: string): "today" | "yesterday" | null => {
  const context = { timeZone };
  const key = dates.formatDateKey(iso, context);
  if (key === dates.formatDateKey(now, context)) return "today";
  return key === dates.formatDateKey(dates.addDays(new Date(now), -1, context), context) ? "yesterday" : null;
};

/** "29.11. 8:00": a run's day and time, short, as every row writes it. */
export const runWhen = (iso: string, text: CodeProjectText) => `${text.day(iso)} ${text.time(iso)}`;

/** One run as a 32 px row in the Runs list (the overview's last runs have rows of their own, `.cp-orr`). */
export function RunRow(props: { run: CodePageRun; href: string; current?: boolean; text: CodeProjectText }) {
  const v = props.text.v;
  const word = () => runWord(props.run.state, v());
  return (
    <a
      class="cp-rrow"
      href={props.href}
      aria-current={props.current ? "true" : undefined}
      aria-label={[
        runWhen(props.run.createdAt, props.text),
        triggerWord(props.run.trigger, v()),
        runStateWord(props.run.state, v()),
        runDuration(props.run, props.text.locale()),
      ]
        .filter(Boolean)
        .join(", ")}
    >
      <span class="cp-dot" data-tone={runTone(props.run.state)} aria-hidden="true" />
      <span class="cp-rt">{runWhen(props.run.createdAt, props.text)}</span>
      <span class="cp-rg">{triggerWord(props.run.trigger, v())}</span>
      <span class="cp-rw">{props.run.state === "failed" || props.run.state === "cancelled" ? word() : ""}</span>
      <span class="cp-rd">{runDuration(props.run, props.text.locale())}</span>
    </a>
  );
}

/**
 * "heute 8:00", "gestern 8:00", "02.12. 8:00": a moment as the mockup writes the newest failure and each last run, by
 * calendar day in the page's time zone.
 */
export const dayTime = (iso: string, dates: { now: string; timeZone?: string }, text: CodeProjectText) => {
  const v = text.v();
  const near = relativeDay(iso, dates.now, dates.timeZone ?? "UTC");
  const day = near === "today" ? v.chartToday : near === "yesterday" ? v.yesterday : text.day(iso);
  return `${day} ${text.time(iso)}`;
};
