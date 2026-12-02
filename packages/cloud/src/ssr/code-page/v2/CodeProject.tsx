import { refreshCurrentPath } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Menu, type MenuEntry, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, type JSX, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { z } from "zod";
import { openPanel } from "../../../browser/panel";
import { invokeCapabilityWithDataSchema } from "../../../capabilities/client";
import { openActivationDialog, switchOnReady } from "../CodeActivation";
import { missingCodeChat } from "../CodeChatBinding";
import { runItems } from "../CodeLaunch";
import { createCodeLive } from "../CodeLiveStrip";
import { lastFinishedRun } from "../CodeOverview";
import { CodeSecretsTab } from "../CodeSecrets";
import { CodeVersions } from "../CodeVersions";
import { followCodeRuns } from "../code-live";
import type { CodeChatBinding, CodePageData, CodePageReady } from "../data";
import { type PageText, personal, usePageText, withQuery } from "../page-kit";
import { createRunAction } from "../run-action";
import { CodeProjectFiles } from "./CodeProjectFiles";
import { CodeProjectOverview, chooseChat } from "./CodeProjectOverview";
import { CodeProjectRuns } from "./CodeProjectRuns";
import { type CodeProjectMessages, codeProjectMessages } from "./messages";
import { copyText, Empty } from "./parts";

/** Pause and resume return only the new state; the page loads again to show it. */
const ChangedSchema = z.object({ state: z.string() });

export type CodeProjectText = PageText & { v: () => CodeProjectMessages };

/**
 * One Code as a small repository on UI v2 (mockup cloud-dev/code-projekte v21): the tinted head with its facts and the
 * tabs Overview · Runs · Files, the description, pages, automations and last runs, the runs as list and detail, and the
 * files read only. It reads the same `CodePageData` as the v1 page (`loadCodePage`) and keeps its deeds: switching on a
 * waiting version, running now, pausing, versions and secrets (reached from "…"). The host puts it in a Canvas that
 * fills its pane; styles in `styles/code-project.port.css`.
 */
export default function CodeProject(props: {
  data: CodePageData;
  /** Shown at the end of the overview, such as the owner app's own part. */
  footer?: JSX.Element;
}) {
  const text = usePageText(() => props.data);
  const locale = useLocale();
  const v = createMemo(() => codeProjectMessages.resolve([locale()]).t);
  const all: CodeProjectText = { ...text, v };
  return (
    <Switch>
      <Match when={props.data.state.kind === "ready" && (props.data.state as CodePageReady)}>
        {(state) => <Ready data={props.data} state={state()} text={all} footer={props.footer} />}
      </Match>
      <Match when={props.data.state.kind === "no-access"}>
        <div class="cp">
          <Empty icon="lock" title={text.t().noAccessTitle} text={personal(props.data) ? text.t().personalNoAccessDescription : null} />
        </div>
      </Match>
      <Match when={props.data.state.kind === "none"}>
        <div class="cp">
          <Empty icon="code" title={text.t().emptyCodeTitle({ name: props.data.owner.title })} text={null} />
        </div>
      </Match>
      <Match when={true}>
        <div class="cp">
          <Empty
            icon="alert-triangle"
            tone="bad"
            title={personal(props.data) ? text.t().personalFailed : text.t().pageFailed}
            text={text.t().loadKeeps}
            retry={{ label: v().tryAgain, onClick: () => refreshCurrentPath() }}
          />
        </div>
      </Match>
    </Switch>
  );
}

function Ready(props: { data: CodePageData; state: CodePageReady; text: CodeProjectText; footer?: JSX.Element }) {
  const t = props.text.t;
  const v = props.text.v;
  const toast = useToast();
  const [code, setCode] = createSignal(props.state.code);
  const state = (): CodePageReady => ({ ...props.state, code: code() });
  const editor = () => state().permission === "editor";
  const live = createCodeLive(state());
  const run = createRunAction({ data: props.data, state, live, text: props.text, reconcile: setCode });
  onMount(() => {
    // Run hints move the states of the listed runs; a gap in the stream loads the page again instead of guessing.
    const stop = followCodeRuns(
      state().code.id,
      (event) => {
        live.feed.run({ id: event.runId, state: event.state, createdAt: event.at });
        // The open run ended: its calls and output are read again with the page.
        if (props.state.run?.run.id === event.runId && ["succeeded", "failed", "cancelled", "skipped"].includes(event.state))
          void refreshCurrentPath();
      },
      // a gap in the live stream: the page loads its state again instead of guessing (as the Code page does)
      () => void refreshCurrentPath(),
      state().liveCursor ?? null,
    );
    onCleanup(stop);
  });
  const paused = () => code().state === "paused";
  const name = () => (personal(props.data) ? props.data.owner.title : t().accountName({ name: props.data.owner.title }));
  const changePaused = mutation.create({
    mutation: async (pause: boolean, { abortSignal }) => {
      const result = await invokeCapabilityWithDataSchema(
        {
          appId: "core",
          capabilityId: pause ? "code.pause" : "code.resume",
          kind: "action",
          target: { type: "core.code", id: code().id },
          input: {},
          idempotencyKey: crypto.randomUUID(),
          signal: abortSignal,
        },
        ChangedSchema,
      );
      if (!result.ok) throw new Error(pause ? t().pauseFailed : t().resumeFailed);
      toast(pause ? t().paused : t().resumed, { status: "ok" });
      const outcome = await refreshCurrentPath();
      if (outcome === "loaded") return new Promise<never>(() => {});
    },
  });
  // k2b-ui gap: MenuEntry cannot bind a mutation; its existing failure toast repeats the same pause intent.
  const pauseFromMenu = async () => {
    const outcome = await changePaused.mutate(true);
    if (outcome === "error") toast(t().pauseFailed, { status: "bad", retry: pauseFromMenu });
  };
  const pullCommand = () => `cld code pull ${code().id}`;
  const menu = (): MenuEntry[] => {
    const runs = runItems(state(), props.text, run).map((item) => ({
      label: item.label,
      icon: (item.icon ?? "ti ti-player-play").replace(/^ti ti-/, "").split(" ")[0],
      disabled: item.disabled,
      onClick: () => item.action?.(),
    }));
    const handle = code().serviceAccountHandle;
    return [
      ...(runs.length ? [{ title: t().runNow, items: runs }, "separator" as const] : []),
      ...(editor() && code().state === "active"
        ? [{ label: t().pause, icon: "player-pause", disabled: changePaused.loading(), onClick: pauseFromMenu }]
        : []),
      { label: v().versions, icon: "versions", href: withQuery(props.data.href, { tab: "versions" }) },
      ...(editor() ? [{ label: v().secrets, icon: "key", href: withQuery(props.data.href, { tab: "secrets" }) }] : []),
      ...(editor() ? [{ label: v().copyPull, icon: "terminal-2", onClick: () => copyText(pullCommand(), toast, v()) }] : []),
      ...(handle ? [{ label: t().copyHandle, icon: "id-badge-2", onClick: () => copyText(handle, toast, v()) }] : []),
      {
        label: t().copyLink,
        icon: "link",
        onClick: () => copyText(new URL(props.data.href, window.location.origin).href, toast, v()),
      },
    ];
  };
  const tabs = () => [
    { id: "overview", label: v().tabOverview, href: props.data.href },
    { id: "runs", label: v().tabRuns, href: withQuery(props.data.href, { tab: "runs" }) },
    // The source is for the people who may change the Code; others see two tabs.
    ...(editor() ? [{ id: "code", label: v().tabFiles, href: withQuery(props.data.href, { tab: "code" }) }] : []),
    // Versions and secrets come from "…"; while one is open it stands as a tab, so the line marks where the person is.
    ...(props.data.tab === "versions"
      ? [{ id: "versions", label: v().versions, href: withQuery(props.data.href, { tab: "versions" }) }]
      : []),
    ...(props.data.tab === "secrets" ? [{ id: "secrets", label: v().secrets, href: withQuery(props.data.href, { tab: "secrets" }) }] : []),
  ];
  const activate = () => {
    const version = state().waiting;
    if (version) void openActivationDialog({ data: props.data, state: state(), version, text: props.text });
  };
  return (
    <div class="cp" data-tab={props.data.tab} data-step={props.data.tab === "runs" && state().runSelected ? "run" : undefined}>
      <header class="cp-head">
        <div class="cp-top">
          {/* Personal Code carries its own title (the server reads it as the owner's title); a place's Code its account. */}
          <h1 title={name()}>{name()}</h1>
          <div class="cp-acts">
            <Show when={editor() && paused()}>
              <Button icon="player-play" mutation={changePaused} failed={t().resumeFailed} action={() => changePaused.mutate(false)}>
                <span class="cp-lb">{t().resume}</span>
              </Button>
            </Show>
            <Show when={editor() && props.data.editor}>
              {(panel) => (
                // Gustav's own deed is plum in every app (`data-k2b-primary="ai"`).
                <span class="k2-ui cp-ai" data-k2b-primary="ai">
                  <Button variant="primary" icon="sparkles" onClick={() => openPanel(panel().provider)}>
                    <span class="cp-lb">{v().editWith({ name: panel().label })}</span>
                  </Button>
                </span>
              )}
            </Show>
            <Menu items={menu()} label={v().more} />
          </div>
        </div>
        <Facts state={state()} data={props.data} text={props.text} live={live} />
        <Problem state={state()} data={props.data} text={props.text} onActivate={activate} />
        <nav class="cp-tabs" aria-label={v().tabsLabel}>
          {tabs().map((tab) => (
            <a href={tab.href} aria-current={props.data.tab === tab.id ? "page" : undefined}>
              {tab.label}
            </a>
          ))}
        </nav>
      </header>
      <Switch>
        <Match when={props.data.tab === "overview"}>
          <CodeProjectOverview data={props.data} state={state()} text={props.text} live={live} footer={props.footer} />
        </Match>
        <Match when={props.data.tab === "runs"}>
          <CodeProjectRuns data={props.data} state={state()} text={props.text} live={live} />
        </Match>
        <Match when={props.data.tab === "code"}>
          <CodeProjectFiles data={props.data} state={state()} text={props.text} />
        </Match>
        <Match when={props.data.tab === "versions"}>
          <div class="cp-legacy">
            <CodeVersions data={props.data} state={state()} text={props.text} onActivate={activate} />
          </div>
        </Match>
        <Match when={props.data.tab === "secrets"}>
          <div class="cp-legacy">
            <CodeSecretsTab data={props.data} state={state()} />
          </div>
        </Match>
      </Switch>
    </div>
  );
}

/** The four facts under the name: automations, version, whose rights, last run. */
function Facts(props: { state: CodePageReady; data: CodePageData; text: CodeProjectText; live: ReturnType<typeof createCodeLive> }) {
  const v = props.text.v;
  const automations = (): { tone: string; word: string } => {
    const code = props.state.code;
    if (code.state === "paused") return { tone: "warn", word: v().automationsPaused };
    if (code.state === "deleting") return { tone: "none", word: v().automationsDeleting };
    if (code.state !== "active" || !props.state.active) return { tone: "none", word: v().automationsOff };
    return { tone: "ok", word: v().automationsRunning };
  };
  const version = () => {
    const active = props.state.active;
    if (!active) return v().versionNone;
    return v().versionSince({ version: active.number, date: props.text.day(props.state.code.activatedAt ?? active.createdAt) });
  };
  const runsAs = () => {
    if (!personal(props.data)) return props.text.t().accountName({ name: props.data.owner.title });
    const other = props.data.owner.runsAs;
    if (!other) return v().runsAsYou;
    return other.name ? v().runsAsPerson({ name: other.name }) : v().runsAsOwner;
  };
  // The newest finished run, live: a run that ends while the page is open changes it.
  const last = () =>
    props.live.runs().find((run) => run.state === "succeeded" || run.state === "failed") ?? lastFinishedRun(props.state) ?? null;
  return (
    <dl class="cp-facts">
      <div>
        <dt>{v().factAutomations}</dt>
        <dd>
          <span class="cp-state" data-tone={automations().tone}>
            {automations().word}
          </span>
        </dd>
      </div>
      <div>
        <dt>{v().factVersion}</dt>
        <dd>{version()}</dd>
      </div>
      <div>
        <dt>{v().factRunsAs}</dt>
        <dd>{runsAs()}</dd>
      </div>
      <div>
        <dt>{v().factLastRun}</dt>
        <Show when={last()} fallback={<dd>{v().lastRunNone}</dd>}>
          {(run) => (
            <dd data-tone={run().state === "failed" ? "bad" : undefined}>
              {run().state === "failed"
                ? v().lastRunFailed({ when: props.text.moment(run().createdAt) })
                : v().lastRunDone({ when: props.text.moment(run().createdAt) })}
            </dd>
          )}
        </Show>
      </div>
    </dl>
  );
}

/**
 * Personal Code writes to a chat it does not have (never chosen, archived or deleted): it writes nothing until its owner
 * chooses one or restores the archived chat; anyone else learns who can. The words are the v1 page's.
 */
function ChatMissing(props: { state: CodePageReady; binding: CodeChatBinding; text: CodeProjectText }) {
  const t = props.text.t;
  const v = props.text.v;
  const toast = useToast();
  const [restoring, setRestoring] = createSignal(false);
  const chat = () => missingCodeChat(props.state);
  const title = () => {
    const current = chat();
    if (!current || current.state === "unbound") return t().chatUnbound;
    if (current.title) return t().chatMissingArchived({ title: current.title });
    return current.reason === "deleted" ? t().chatMissingGone : t().chatMissingSome;
  };
  const archived = () => {
    const current = chat();
    return current?.state === "unavailable" && current.reason === "archived" && current.id ? current.id : null;
  };
  const restore = async (id: string): Promise<void> => {
    if (restoring()) return;
    setRestoring(true);
    const response = await fetch(`/api/ai/conversations/${encodeURIComponent(id)}/restore`, {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => null);
    setRestoring(false);
    if (!response?.ok) {
      toast(t().chatRestoreFailedTitle, { status: "bad", retry: () => restore(id) });
      return;
    }
    void refreshCurrentPath();
  };
  return (
    <p class="cp-problem" data-tone="bad">
      <i class="ti ti-alert-circle" aria-hidden="true" />
      <span>
        {title()} {props.binding.canChange ? "" : t().chatMissingOther}
      </span>
      <Show when={props.binding.canChange}>
        <button type="button" class="cp-link" onClick={() => void chooseChat(props.state.code.id, props.binding, props.text)}>
          {t().chatChoose}
        </button>
        <Show when={archived()}>
          {(id) => (
            <button type="button" class="cp-link" aria-busy={restoring() ? "true" : undefined} onClick={() => void restore(id())}>
              {v().chatRestore}
            </button>
          )}
        </Show>
      </Show>
    </p>
  );
}

/**
 * A pause in one sentence. A manual pause stops only the automations and says the pages stay reachable, who paused
 * them and when, as the Code page does (#4905); any other pause keeps its short day.
 */
const pausedSentence = (state: CodePageReady, text: CodeProjectText): string => {
  const code = state.code;
  if (code.pauseReason === "manual" && code.pausedAt) {
    const date = text.date(code.pausedAt);
    return code.pausedBy?.isYou
      ? text.t().manualPauseNotice({ date })
      : code.pausedBy?.name
        ? text.t().manualPauseByNotice({ date, name: code.pausedBy.name })
        : text.t().manualPauseSinceNotice({ date });
  }
  return code.pausedAt ? text.v().pausedOn({ date: text.day(code.pausedAt) }) : text.v().pausedNow;
};

/** The one thing that needs someone, right in the head: a pause, a missing chat, or a version that waits. */
function Problem(props: { state: CodePageReady; data: CodePageData; text: CodeProjectText; onActivate: () => void }) {
  const v = props.text.v;
  const waiting = () => props.state.proposal ?? props.state.waiting;
  return (
    <Switch>
      <Match when={props.state.code.state === "paused"}>
        <p class="cp-problem">
          <i class="ti ti-player-pause" aria-hidden="true" />
          <span>{pausedSentence(props.state, props.text)}</span>
        </p>
      </Match>
      <Match when={missingCodeChat(props.state) && props.state.chatBinding}>
        {(binding) => <ChatMissing state={props.state} binding={binding()} text={props.text} />}
      </Match>
      <Match when={waiting()}>
        {(version) => (
          <p class="cp-problem">
            <i class="ti ti-hourglass" aria-hidden="true" />
            <span>
              {version().status === "pending"
                ? v().waitingApproval({ version: version().number })
                : version().status === "changes_requested" || version().status === "rejected"
                  ? v().waitingChanges({ version: version().number })
                  : v().waitingReady({ version: version().number })}
            </span>
            <Show
              when={switchOnReady(props.state) && props.data.activation.allowed && props.state.waiting}
              fallback={
                <a class="cp-link" href={withQuery(props.data.href, { tab: "versions" })}>
                  {v().seeVersions}
                </a>
              }
            >
              <button type="button" class="cp-link" onClick={() => props.onActivate()}>
                {v().switchOn}
              </button>
            </Show>
          </p>
        )}
      </Match>
    </Switch>
  );
}
