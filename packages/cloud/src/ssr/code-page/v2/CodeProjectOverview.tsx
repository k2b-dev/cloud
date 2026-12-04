import { useToast, VisuallyHidden } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import { codeOwnPath } from "../../../contracts/code-routes";
import { missingCodeChat } from "../CodeChatBinding";
import type { CodeLive } from "../CodeLiveStrip";
import type { CodeChatBinding, CodePageAutomation, CodePageData, CodePageReady, CodePageRun } from "../data";
import { opensPage, pagesReachable, routeTitle, timing } from "../launch";
import { personal, sentence, withQuery } from "../page-kit";
import type { CodeProjectText } from "./CodeProject";
import { copyText, RunRow } from "./parts";

/** The chooser loads only when the owner opens it, as on the v1 page. */
export const chooseChat = (codeId: string, binding: CodeChatBinding, text: CodeProjectText) =>
  import("../CodeChatChooser").then((module) => module.openCodeChatChooser({ codeId, binding, text }));

/** The overview shows this many of the newest runs; the Runs tab has them all. */
const RECENT = 5;

/** Who a page or address is for, in the words of the v1 page. */
const forWho = (automation: CodePageAutomation, text: CodeProjectText) => {
  const v = text.v();
  const route = automation.route!;
  if (route.public) return v.forPublic;
  if (!["GET", "ALL"].includes(route.method)) return v.forInput;
  if (route.page === false) return v.forData;
  return v.forMembers;
};

/**
 * Overview (mockup `overview()`): the description, pages and addresses, automations and the last runs on the left; how
 * it runs, its quota and how to edit it locally on the right.
 */
export function CodeProjectOverview(props: {
  data: CodePageData;
  state: CodePageReady;
  text: CodeProjectText;
  live: CodeLive;
  footer?: JSX.Element;
}) {
  const v = props.text.v;
  const t = props.text.t;
  const toast = useToast();
  const editor = () => props.state.permission === "editor";
  const routes = () =>
    [...(props.state.automations ?? [])]
      .filter((automation) => automation.kind === "route" && automation.route && !automation.isNew)
      .sort((a, b) => Number(b.pageLink?.isRoot ?? false) - Number(a.pageLink?.isRoot ?? false));
  const automations = () => (props.state.automations ?? []).filter((automation) => automation.kind !== "route" && !automation.isNew);
  // Live states over the loaded runs, newest first.
  const recent = (): CodePageRun[] =>
    (props.state.runs?.items ?? []).slice(0, RECENT).map((run) => {
      const live = props.live.runs().find((item) => item.id === run.id);
      return live ? { ...run, state: live.state } : run;
    });
  const reason = (run: CodePageRun) => (run.state === "failed" ? (props.state.words?.runs[run.id]?.reason ?? null) : null);
  const next = (automation: CodePageAutomation) =>
    automation.nextRunAt ? props.text.moment(automation.nextRunAt) : automation.kind === "event" ? v().nextEvent : v().nextNone;
  const description = () => {
    const current = props.state.words?.current?.description;
    return current?.state === "visible" ? current.text : null;
  };
  const database = () => props.state.code.database;
  // Only Code that writes to a chat has one; its read model lists the chat as a target it may write to.
  const writesToChat = () =>
    props.state.chatBinding !== undefined &&
    (Boolean(missingCodeChat(props.state)) ||
      (props.state.words?.current?.mayDo.items ?? []).some((row) => row.target?.ref.type === "core.ai.chat"));
  const megabytes = (bytes: number) => (bytes / 1_000_000).toLocaleString(props.text.locale(), { maximumFractionDigits: 1 });
  return (
    <div class="cp-cols">
      <div class="cp-main">
        <section class="cp-sec" aria-label={v().readme}>
          <div class="cp-readme-h">
            <i class="ti ti-file-text" aria-hidden="true" />
            {v().readme}
            <span class="cp-sp" />
            <Show when={editor()}>
              <a class="cp-link" href={withQuery(props.data.href, { tab: "code" })}>
                <i class="ti ti-folder" aria-hidden="true" />
                {v().allFiles}
              </a>
            </Show>
          </div>
          <p class="cp-prose">{description() ?? v().readmeNone}</p>
        </section>
        <Show when={routes().length > 0}>
          <section class="cp-sec">
            <h2>{v().pagesTitle}</h2>
            <table class="cp-t">
              <thead>
                <tr>
                  <th scope="col">{v().pageColumn}</th>
                  <th scope="col">{v().forColumn}</th>
                  <th scope="col" class="cp-end">
                    <VisuallyHidden>{t().more}</VisuallyHidden>
                  </th>
                </tr>
              </thead>
              <tbody>
                <For each={routes()}>
                  {(automation) => (
                    <tr>
                      <td>
                        <div class="cp-ttl">{routeTitle(automation, props.text)}</div>
                        <div class="cp-mono cp-muted">{automation.route!.path}</div>
                      </td>
                      <td>{forWho(automation, props.text)}</td>
                      <td class="cp-end">
                        <span class="cp-tacts">
                          <Show when={opensPage(automation) && pagesReachable(props.state)}>
                            <a class="cp-tact" href={automation.pageLink!.href}>
                              <i class="ti ti-external-link" aria-hidden="true" />
                              {v().open}
                            </a>
                          </Show>
                          <button
                            type="button"
                            class="cp-tact"
                            onClick={() =>
                              void copyText(
                                new URL(codeOwnPath(props.state.code.id, automation.route!.path), window.location.origin).href,
                                toast,
                                v(),
                              )
                            }
                          >
                            <i class="ti ti-copy" aria-hidden="true" />
                            {v().copyAddress}
                          </button>
                        </span>
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </section>
        </Show>
        <Show when={automations().length > 0}>
          <section class="cp-sec">
            <h2>{v().automationsTitle}</h2>
            <table class="cp-t">
              <thead>
                <tr>
                  <th scope="col">{v().automationColumn}</th>
                  <th scope="col">{v().triggerColumn}</th>
                  <th scope="col">{v().nextColumn}</th>
                </tr>
              </thead>
              <tbody>
                <For each={automations()}>
                  {(automation) => (
                    <tr>
                      <td class="cp-ttl">{automation.title ?? sentence(timing(automation, props.text), props.text.locale())}</td>
                      <td>{timing(automation, props.text)}</td>
                      <td class="cp-nw">{next(automation)}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </section>
        </Show>
        <section class="cp-sec">
          <div class="cp-h2row">
            <h2>
              {v().recentTitle}
              <Show when={recent().length > 0}>
                <span class="cp-c">{v().recentNote({ count: recent().length })}</span>
              </Show>
            </h2>
            <span class="cp-sp" />
            <a class="cp-link" href={withQuery(props.data.href, { tab: "runs" })}>
              <i class="ti ti-activity" aria-hidden="true" />
              {v().allRuns}
            </a>
          </div>
          <Show when={props.state.runs} fallback={<p class="cp-muted">{t().runsLoadFailed}</p>}>
            <Show when={recent().length > 0} fallback={<p class="cp-muted">{v().noRuns}</p>}>
              <div class="cp-inset" role="list">
                <For each={recent()}>
                  {(run) => (
                    <>
                      <div role="listitem">
                        <RunRow run={run} href={withQuery(props.data.href, { tab: "runs", run: run.id })} text={props.text} />
                      </div>
                      <Show when={reason(run)}>{(why) => <p class="cp-rmsg">{why()}</p>}</Show>
                    </>
                  )}
                </For>
              </div>
            </Show>
          </Show>
        </section>
        <Show when={props.footer}>
          <section class="cp-sec">{props.footer}</section>
        </Show>
      </div>
      <aside class="cp-ctx" aria-label={v().runsAsTitle}>
        <section class="cp-sec">
          <h2>{v().runsAsTitle}</h2>
          <Show
            when={personal(props.data)}
            fallback={
              <dl class="cp-kv">
                <div>
                  <dt>{v().account}</dt>
                  <dd>{t().accountName({ name: props.data.owner.title })}</dd>
                </div>
                <Show when={props.state.code.serviceAccountHandle}>
                  {(handle) => (
                    <div>
                      <dt>{v().handle}</dt>
                      <dd>
                        <span class="cp-mono">{handle()}</span>
                        <button type="button" class="cp-ib" aria-label={v().copy} onClick={() => void copyText(handle(), toast, v())}>
                          <i class="ti ti-copy" aria-hidden="true" />
                        </button>
                      </dd>
                    </div>
                  )}
                </Show>
              </dl>
            }
          >
            <p>
              {props.data.owner.runsAs
                ? props.data.owner.runsAs.name
                  ? v().runsAsPersonText({ name: props.data.owner.runsAs.name })
                  : v().runsAsOwnerText
                : v().runsAsYouText}
            </p>
          </Show>
          <Show when={writesToChat()}>
            {/* The chat personal Code writes to with chat.send: named for its owner, who may choose another one. */}
            <dl class="cp-kv cp-after">
              <div>
                <dt>{v().chat}</dt>
                <dd>
                  <Show when={props.state.chatBinding} fallback={<span class="cp-muted">{t().chatReadFailed}</span>}>
                    {(binding) => (
                      <>
                        <span>
                          {(() => {
                            const chat = binding().chat;
                            return chat?.state === "available" ? chat.title : chat?.state === "hidden" ? v().chatHidden : v().chatNone;
                          })()}
                        </span>
                        <Show when={binding().canChange}>
                          <button type="button" class="cp-tact" onClick={() => void chooseChat(props.state.code.id, binding(), props.text)}>
                            {binding().chat?.state === "available" ? t().chatChooseOther : t().chatChoose}
                          </button>
                        </Show>
                      </>
                    )}
                  </Show>
                </dd>
              </div>
            </dl>
          </Show>
          <Show when={editor()}>
            <dl class="cp-kv cp-after">
              <div>
                <dt>{v().codeId}</dt>
                <dd>
                  <span class="cp-mono">{props.state.code.id}</span>
                  <button type="button" class="cp-ib" aria-label={v().copy} onClick={() => void copyText(props.state.code.id, toast, v())}>
                    <i class="ti ti-copy" aria-hidden="true" />
                  </button>
                </dd>
              </div>
            </dl>
          </Show>
        </section>
        <Show when={database()}>
          {(db) => (
            <section class="cp-sec">
              <h2>{v().quotaTitle}</h2>
              <dl class="cp-kv">
                <div>
                  <dt>{v().database}</dt>
                  <Show
                    when={db().state === "ready" && db().bytes !== null}
                    fallback={<dd class="cp-muted">{db().state === "unavailable" ? v().databaseUnavailable : v().databaseUnused}</dd>}
                  >
                    <dd>
                      <span class="cp-prog" aria-hidden="true">
                        <b style={{ width: `${Math.min(100, ((db().bytes ?? 0) / Math.max(1, db().limit)) * 100)}%` }} />
                      </span>
                      {v().databaseOf({ used: megabytes(db().bytes ?? 0), limit: megabytes(db().limit) })}
                    </dd>
                  </Show>
                </div>
              </dl>
            </section>
          )}
        </Show>
        <Show when={editor()}>
          <section class="cp-sec">
            <h2>{v().localTitle}</h2>
            <div class="cp-cmd">
              <span>cld code pull {props.state.code.id}</span>
              <button
                type="button"
                class="cp-ib"
                aria-label={v().copyPull}
                onClick={() => void copyText(`cld code pull ${props.state.code.id}`, toast, v())}
              >
                <i class="ti ti-copy" aria-hidden="true" />
              </button>
            </div>
            <p class="cp-hint">
              {v().localHint} <code>cld code submit</code> {v().localHintEnd}
            </p>
          </section>
        </Show>
      </aside>
    </div>
  );
}
