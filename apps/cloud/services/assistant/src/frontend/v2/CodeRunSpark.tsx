import { For, Show } from "solid-js";
import { type CodeListDay, runTotals } from "../code-list-v4";

/** Runs of 30 days as bars (failed red, none a hairline) and their numbers below, as v4's `.spark` draws them. */
export function CodeRunSpark(props: {
  days: CodeListDay[];
  label: (counts: { runs: number; failed: number }) => string;
  runs: (counts: { count: number }) => string;
  failures: (counts: { count: number }) => string;
}) {
  const totals = () => runTotals(props.days);
  const top = () => Math.max(1, ...props.days.map((day) => day.succeeded + day.failed));
  return (
    <>
      <span class="cp-spark" role="img" aria-label={props.label({ runs: totals().runs, failed: totals().failed })}>
        <For each={props.days}>
          {(day) => {
            const all = day.succeeded + day.failed;
            return (
              <i
                data-tone={day.failed ? "bad" : all ? undefined : "none"}
                style={{ height: `${all ? Math.max(Math.round((all / top()) * 14), 3) : 1}px` }}
              />
            );
          }}
        </For>
      </span>
      <div class="cp-l2">
        {props.runs({ count: totals().runs })}
        <Show when={totals().failed}>
          {" · "}
          <span class="cp-why">{props.failures({ count: totals().failed })}</span>
        </Show>
      </div>
    </>
  );
}
