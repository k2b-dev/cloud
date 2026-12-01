import { Skeleton, useLocale } from "@k2b/ui";
import { Button, Canvas, Empty, Failed, Pane } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { nextCodeRun } from "../../code-summary";
import CodeDay from "../CodeDay";
import { type CodeOverviewItem, cardStatus, needsPerson } from "../code-overview";
import {
  type CodeOverviewProps,
  cardDescription,
  cardLastText,
  codeHref,
  createCodeOverview,
  dayOrTime,
  viewText,
} from "../code-overview-view";
import { assistantV2Messages } from "./assistant-v2-messages";
import { AppRunTicks, AppState } from "./port-parts";

/** Each Code's mark: the symbol of what starts it, in Gustav's tone (B: never grey without a reason). */
const markIcon = (item: CodeOverviewItem) => {
  const automations = item.automations ?? [];
  const kind = automations.length === 1 ? automations[0]!.kind : null;
  return kind === "schedule"
    ? "clock"
    : kind === "event"
      ? "bolt"
      : kind === "manual"
        ? "hand-finger"
        : kind === "route"
          ? "world-www"
          : "code";
};

/**
 * My apps & automations on v2, ported from the approved mockup (cloud-dev/v2-assistant-mockup v2, screen 2: gustav.css
 * `.statement`, `.chips`, `.day`, `.ticks`; taste.css `.tbl`, `.cellnm`, `.badge`, `.dot`): how many runs today in
 * Gustav's tone with the exceptions beside it as the chips that filter, the day line, then one row per app with its
 * mark, its schedule and last run, its last runs, its state and its next run. The same state as v1
 * (`createCodeOverview`): the filter in the address, live runs, further pages. Styles: `styles/apps.port.css`.
 * Deviation from the mockup: "Last 14 days" needs runs by day, which Core does not read per app; the column shows the
 * app's last runs (at most `CODE_CARD_RUNS`, its card's read) instead.
 */
// HEAD RULE: no head holds "Im Chat erstellen"; it stands beside the exceptions, and in the empty state as its action.
export default function AssistantAppsV2(props: CodeOverviewProps) {
  const locale = useLocale();
  const t = () => viewText(locale());
  const v2 = () => assistantV2Messages.resolve([locale()]).t;
  // The exception chips always stand, so they always filter, also with fewer than FILTER_FROM apps.
  const o = createCodeOverview(props, 0);
  const runsToday = () => {
    const line = o.line();
    return line ? line.succeeded + line.failed + line.running + line.planned + line.grouped : null;
  };
  /** One meaning per column: when the Code runs next, else "–". */
  const next = (item: CodeOverviewItem) => {
    const at = cardStatus(item) === "on" ? nextCodeRun(item) : null;
    return at ? dayOrTime(at, t(), locale(), props.timeZone, o.now()) : "–";
  };
  const meta = (item: CodeOverviewItem) =>
    `${cardDescription(item, t(), locale())} · ${cardLastText(item, cardStatus(item), t(), locale(), props.timeZone, o.now()) ?? t().codeRunUnknown}`;
  const needingYou = () => o.items().filter((item) => needsPerson(cardStatus(item)));
  const running = () => o.items().filter((item) => cardStatus(item) === "running");
  const toggle = (filter: "attention" | "paused") => o.choose(o.filter() === filter ? "all" : filter);

  return (
    <Pane label={t().myCode}>
      <Canvas label={t().myCode} height="fill">
        <div class="ga">
          <Show
            when={o.page() !== null}
            fallback={<Failed text={`${t().codeLoadFailed} ${t().codeLoadFailedHint}`} onRetry={() => void o.load()} />}
          >
            <Show when={o.page()}>
              <div class="ga-statement">
                <div class="ga-lead">
                  <Show when={runsToday() !== null} fallback={<Skeleton class="ga-hero-skeleton" />}>
                    <span class="ga-hero">{(runsToday() ?? 0).toLocaleString(locale())}</span>
                  </Show>
                  <small>{v2().appsRunsTodayOf({ count: o.counts().all })}</small>
                </div>
                <div class="ga-chips">
                  {/* The exceptions, never the norm: what needs the person and what is paused filter the list too (native
                    listeners, so a chip filters wherever the screen is mounted, also beside another document). */}
                  <Show when={needingYou().length > 0 || o.filter() === "attention"}>
                    <button
                      type="button"
                      class="ga-chip"
                      data-tone="bad"
                      aria-pressed={o.filter() === "attention"}
                      on:click={() => toggle("attention")}
                    >
                      <i class="ti ti-alert-circle" aria-hidden="true" />
                      {t().appsExceptionNeedsYou({ count: needingYou().length })}
                    </button>
                  </Show>
                  <Show when={running().length > 0}>
                    <span class="ga-chip" data-tone="ai">
                      <span class="ga-spin" aria-hidden="true" />
                      {t().appsExceptionRunning({ count: running().length })}
                    </span>
                  </Show>
                  <Show when={o.counts().paused > 0 || o.filter() === "paused"}>
                    <button
                      type="button"
                      class="ga-chip"
                      data-tone="warn"
                      aria-pressed={o.filter() === "paused"}
                      on:click={() => toggle("paused")}
                    >
                      <i class="ti ti-player-pause" aria-hidden="true" />
                      {t().appsExceptionPaused({ count: o.counts().paused })}
                    </button>
                  </Show>
                  <Show when={!o.empty()}>
                    <button type="button" class="ga-btn" onClick={() => props.onCreateInChat()}>
                      <i class="ti ti-sparkles" aria-hidden="true" />
                      {t().codeCreateInChat}
                    </button>
                  </Show>
                </div>
              </div>
            </Show>
            <Show
              when={!o.empty()}
              // The explanations belong to the empty state, not to every day (B: only what counts).
              fallback={
                <Empty
                  icon="code"
                  text={`${t().codeEmpty} ${t().codeEmptyHint} ${t().codeRunsAsYou}`}
                  action={{ label: t().codeCreateInChat, icon: "sparkles", onClick: () => props.onCreateInChat() }}
                />
              }
            >
              <div class="ga-day">
                <CodeDay
                  bare
                  line={o.page() === undefined ? undefined : o.line()}
                  bounds={o.dayBounds()}
                  titles={o.titles()}
                  timeZone={props.timeZone}
                  onRetry={() => void o.completeExtras(true)}
                />
              </div>
              <Show when={o.page() !== undefined} fallback={<p class="ga-none">{v2().appsLoading}</p>}>
                <Show
                  when={o.visible().length > 0}
                  fallback={
                    <p class="ga-none">
                      {t().appsFilterEmpty}{" "}
                      <button type="button" class="ga-link" onClick={() => o.choose("all")}>
                        {t().appsFilterAll({ count: o.counts().all })}
                      </button>
                    </p>
                  }
                >
                  <table class="ga-tbl">
                    <thead>
                      <tr>
                        <th scope="col">{t().appsColumnName}</th>
                        <th scope="col" class="ga-w1 ga-wide">
                          {v2().appsLastRuns}
                        </th>
                        <th scope="col" class="ga-w1">
                          {t().appsColumnState}
                        </th>
                        <th scope="col" class="ga-w1 ga-num ga-wide">
                          {t().appsColumnNext}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={o.visible()}>
                        {(item) => (
                          <tr data-status={cardStatus(item)}>
                            <td>
                              <a class="ga-cellnm" href={codeHref(item.id)}>
                                <span class="ga-mark" aria-hidden="true">
                                  <i class={`ti ti-${markIcon(item)}`} />
                                </span>
                                <span class="ga-names">
                                  <b>{item.title}</b>
                                  <span class="ga-meta">{meta(item)}</span>
                                </span>
                              </a>
                            </td>
                            <td class="ga-wide">
                              <AppRunTicks item={item} />
                            </td>
                            <td>
                              <AppState status={cardStatus(item)} pauseReason={item.pauseReason} />
                            </td>
                            <td class="ga-num ga-wide">{next(item)}</td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </Show>
              </Show>
              <Show when={o.page()?.nextCursor}>
                {/* Further apps after the last row; a failed page offers the same again. */}
                <div class="ga-more">
                  <Button
                    variant="text"
                    icon={o.more() === "failed" ? "refresh" : "chevron-down"}
                    busy={o.more() === "loading"}
                    onClick={() => void o.loadMore()}
                  >
                    {o.more() === "failed" ? t().codeLoadMoreFailed : t().codeLoadMore}
                  </Button>
                </div>
              </Show>
            </Show>
          </Show>
        </div>
      </Canvas>
    </Pane>
  );
}
