import { useLocale } from "@k2b/ui";
import { type Action, Button, Canvas, Failed, Pane } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import { type CodeCardStatus, type CodeOverviewItem, cardStatus } from "../code-overview";
import { type CodeOverviewProps, cardDescription, codeHref, createCodeOverview, dayOrTime, STATE, viewText } from "../code-overview-view";
import { assistantV2Messages } from "./assistant-v2-messages";

/** The state column's tone: a dot alone when all is well, a coloured word only for what needs someone. */
const TONE: Record<CodeCardStatus, "ok" | "warn" | "bad" | undefined> = {
  on: "ok",
  running: "ok",
  chat_missing: "bad",
  failed: "bad",
  access_missing: "bad",
  paused: "warn",
  draft: undefined,
  deleting: undefined,
};

/**
 * Gustav › Code on v2, ported from the approved mockup cloud-dev/code-projekte v21, screen `#list` (`.bar`, `.full`,
 * `table.t` with group rows, `.state`; phone `projPhone`): the count and "Create with Gustav" in one bar, then one row
 * per Code with its description, state, last run and pages. Data and live runs as before (`createCodeOverview`),
 * further pages below the last row. Styles: `@k2b/cloud` `styles/code-project.port.css` (`.cp`).
 * Not built, because Core has no read for it yet (listed in the PR): Code of places the person manages as a second
 * group, the failures of the last 7 days per Code, and the first line of a README as the description.
 */
export default function AssistantAppsV2(
  props: CodeOverviewProps & {
    /** The way back to the chat where no sidebar leads there (the side panel). */
    back?: Action;
    /** Stands in front of the panel's tabs, which stay mounted behind it. */
    detail?: boolean;
    /** The side panel's row of "New chat" and "All chats" under the view, as under the chat. */
    end?: JSX.Element;
  },
) {
  const locale = useLocale();
  const t = () => viewText(locale());
  const v2 = () => assistantV2Messages.resolve([locale()]).t;
  const o = createCodeOverview(props, Number.POSITIVE_INFINITY);
  const last = (item: CodeOverviewItem) => {
    const run = item.extras?.runs?.[0] ?? item.lastRun;
    if (run === undefined) return t().codeRunUnknown;
    if (!run) return t().appsNoRun;
    return dayOrTime(run.endedAt ?? run.createdAt, t(), locale(), props.timeZone, o.now());
  };
  const pages = (item: CodeOverviewItem) =>
    (item.automations ?? [])
      .filter((automation) => automation.kind === "route" && automation.title)
      .map((automation) => automation.title)
      .join(", ");
  const state = (item: CodeOverviewItem) => {
    const status = cardStatus(item);
    return { tone: TONE[status], word: status === "on" ? v2().codeStateOn : STATE[status].word(t(), locale(), item.pauseReason) };
  };
  // Gustav's page is plum already (`data-k2b-primary="ai"` on the page), so its primary needs no scope of its own.
  const create = () => (
    <Button variant="primary" icon="sparkles" onClick={() => props.onCreateInChat()}>
      {t().codeCreateWithGustav}
    </Button>
  );
  return (
    <Pane label={t().myCode} detail={props.detail} back={props.back} wideBack={Boolean(props.back)}>
      <Canvas label={t().myCode} height="fill">
        <div class="cp">
          <Show
            when={o.page() !== null}
            fallback={<Failed text={`${t().codeLoadFailed} ${t().codeLoadFailedHint}`} onRetry={() => void o.load()} />}
          >
            <Show
              when={!o.empty()}
              fallback={
                // The first project: two example sentences that start a chat, so it is clear how to begin without an IDE.
                <div class="cp-empty">
                  <span class="cp-ic" aria-hidden="true">
                    <i class="ti ti-code" />
                  </span>
                  <p class="cp-t1">{v2().codeEmptyTitle}</p>
                  <p class="cp-t2">{v2().codeEmptyText}</p>
                  <div class="cp-sugg">
                    <For each={[v2().codeExample1, v2().codeExample2]}>
                      {(example) => (
                        <button type="button" onClick={() => props.onCreateInChat(example)}>
                          <i class="ti ti-message" aria-hidden="true" />
                          {locale().startsWith("de") ? `„${example}“` : `“${example}”`}
                        </button>
                      )}
                    </For>
                  </div>
                  {create()}
                </div>
              }
            >
              <div class="cp-bar">
                {/* While the list loads it names no number that is not true yet; with further pages it says "+". */}
                <Show when={o.page()}>
                  {(page) => <span class="cp-stmt">{v2().codeProjects({ count: o.counts().all, more: Boolean(page().nextCursor) })}</span>}
                </Show>
                <span class="cp-sp" />
                {create()}
              </div>
              <Show
                when={o.page() !== undefined}
                fallback={
                  <p class="cp-none" role="status">
                    {v2().appsLoading}
                  </p>
                }
              >
                <div class="cp-full">
                  <table class="cp-t">
                    <thead>
                      <tr>
                        <th scope="col">{v2().codeColumnProject}</th>
                        <th scope="col">{t().appsColumnState}</th>
                        <th scope="col">{v2().codeColumnLast}</th>
                        <th scope="col">{v2().codeColumnPages}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr class="cp-grp">
                        <td colSpan={4}>
                          {v2().codeGroupMine} <span class="cp-c">{o.items().length}</span>
                        </td>
                      </tr>
                      <For each={o.items()}>
                        {(item) => (
                          <tr>
                            <td>
                              <a class="cp-ttl" href={codeHref(item.id)}>
                                {item.title}
                              </a>
                              <div class="cp-sub2">{cardDescription(item, t(), locale())}</div>
                            </td>
                            <td class="cp-nw">
                              <span class="cp-state" data-tone={state(item).tone}>
                                {state(item).word}
                              </span>
                            </td>
                            <td class="cp-nw">{last(item)}</td>
                            <td>
                              <Show when={pages(item)} fallback={<span class="cp-muted">–</span>}>
                                {pages(item)}
                              </Show>
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                  <div class="cp-plist">
                    <p class="cp-plist-h">
                      {v2().codeGroupMine} <span class="cp-c">{o.items().length}</span>
                    </p>
                    <For each={o.items()}>
                      {(item) => (
                        <a class="cp-prow" href={codeHref(item.id)}>
                          <span class="cp-ttl">{item.title}</span>
                          <span class="cp-muted cp-block">{cardDescription(item, t(), locale())}</span>
                          <span class="cp-prow-line">
                            <span class="cp-state" data-tone={state(item).tone}>
                              {state(item).word}
                            </span>
                            <span class="cp-muted">{last(item)}</span>
                          </span>
                        </a>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
              <Show when={o.page()?.nextCursor}>
                {/* Further Code after the last row; a failed page offers the same again. */}
                <div class="cp-more">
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
      <Show when={props.end} keyed>
        {(end) => (
          <Canvas label={t().myCode}>
            {/* Quiet buttons with a padding of their own: their symbols stand on the pane's text edge. */}
            <div style={{ padding: "8px 0" }}>{end}</div>
          </Canvas>
        )}
      </Show>
    </Pane>
  );
}
