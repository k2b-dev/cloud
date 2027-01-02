import type { AgentThread, AgentThreadsOverview } from "@k2b/cloud/contracts/agent-threads";
import { Link } from "@k2b/ssr/nav";
import type { OnNavigate } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import type { ThreadWords } from "./thread-messages";
import { dayWords, headWords, type ThreadClock, timeWords } from "./thread-words";

// The drawn parts of the list of an agent's threads, ported from its approved pictures. Styles:
// `styles/agent-threads.port.css`.

const BARS = { height: 34, width: 5, step: 8, least: 2 };

const Bars = (props: { days: AgentThreadsOverview["days"]; t: ThreadWords; clock: ThreadClock }) => {
  const most = () => Math.max(1, ...props.days.map(({ threads }) => threads));
  const width = () => props.days.length * BARS.step - (BARS.step - BARS.width);
  return (
    <figure class="at-days">
      <svg viewBox={`0 0 ${width()} ${BARS.height}`} preserveAspectRatio="none" role="img" aria-label={props.t.days}>
        <For each={props.days}>
          {(day, index) => {
            const height = () => Math.max(BARS.least, Math.round((day.threads / most()) * BARS.height));
            return (
              <rect x={index() * BARS.step} y={BARS.height - height()} width={BARS.width} height={height()} rx="1">
                <title>{props.t.dayCount({ day: dayWords(day.day, props.clock), count: day.threads })}</title>
              </rect>
            );
          }}
        </For>
      </svg>
      <figcaption>{props.t.daysShort}</figcaption>
    </figure>
  );
};

/** What happened today, and the bars of the last working days. Without any thread, it says what will stand in the list. */
export const ThreadsHead = (props: { overview: AgentThreadsOverview; t: ThreadWords; clock: ThreadClock }) => {
  const words = () => headWords(props.overview, props.t, props.clock);
  return (
    <header class="at-head" data-port>
      <div class="at-head-words">
        <h1>{words().title}</h1>
        <p>{words().line}</p>
      </div>
      <Show when={props.overview.counts.all > 0}>
        <Bars days={props.overview.days} t={props.t} clock={props.clock} />
      </Show>
    </header>
  );
};

/**
 * One thread: what it is about, what it says now, and when it changed. The link is the whole row. The menu of a thread gets
 * its place behind the link, inside the row.
 */
export const ThreadRow = (props: {
  thread: AgentThread;
  href: string;
  onNavigate: OnNavigate;
  current: boolean;
  t: ThreadWords;
  clock: ThreadClock;
}) => (
  <div class="at-row" data-port data-state={props.thread.state} data-open={props.current ? "" : undefined}>
    <Link class="at-link" href={props.href} onNavigate={props.onNavigate} aria-current={props.current ? "true" : undefined}>
      <i class="at-dot" aria-hidden="true" />
      <span class="at-title">{props.thread.title}</span>
      <span class="at-about">{props.thread.about}</span>
      <span class="at-text">{props.thread.text ?? props.t.state(props.thread)}</span>
      <time class="at-time" datetime={props.thread.changedAt}>
        {timeWords(props.thread, props.t, props.clock)}
      </time>
    </Link>
  </div>
);

/** The shape of a row that is on its way. */
export const ThreadRowLoading = () => (
  <div class="at-row" data-port>
    <span class="at-link">
      <i class="at-dot" />
      <span class="at-wait" />
    </span>
  </div>
);
