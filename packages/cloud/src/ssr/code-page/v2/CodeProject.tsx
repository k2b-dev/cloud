import { refreshCurrentPath } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { type Action, Button, Menu, type MenuEntry, type MenuItem, Text, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, type JSX, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { z } from "zod";
import { openPanel } from "../../../browser/panel";
import { invokeCapabilityWithDataSchema } from "../../../capabilities/client";
import { openActivationDialog, switchOnReady } from "../CodeActivation";
import { missingCodeChat } from "../CodeChatBinding";
import { runItems } from "../CodeLaunch";
import { createCodeLive } from "../CodeLiveStrip";
import { sharedAgentChatRule } from "../CodeRefusalNotice";
import { followCodeRuns } from "../code-live";
import type { CodeChatBinding, CodePageData, CodePageHidden, CodePageReady, CodePageTab } from "../data";
import { type PageText, personal, usePageText, withQuery } from "../page-kit";
import { createRunAction } from "../run-action";
import { codeTargetName } from "../targets";
import { CodeProjectEmpty, type CodeProjectEmptyText } from "./CodeProjectEmpty";
import { CodeProjectFiles } from "./CodeProjectFiles";
import { CodeProjectHidden, CodeProjectHiddenBody } from "./CodeProjectHidden";
import { CodeProjectOverview, chooseChat } from "./CodeProjectOverview";
import { type CodeProjectAccess, CodeProjectRights } from "./CodeProjectRights";
import { CodeProjectRoutes, codeRoutes } from "./CodeProjectRoutes";
import { CodeProjectRuns } from "./CodeProjectRuns";
import { type CodeProjectMessages, codeProjectMessages } from "./messages";
import { copyText, dayTime, Empty } from "./parts";
import { codeRightsMessages } from "./rights-messages";

export type { CodeProjectAccess, CodeProjectAccessRequest } from "./CodeProjectRights";

/** Pause and resume return only the new state; the page loads again to show it. */
const ChangedSchema = z.object({ state: z.string() });

export type CodeProjectText = PageText & { v: () => CodeProjectMessages };

/**
 * An app's own tab, after the five platform tabs in the order the app lists them. It is open when the address's
 * `?tab=` names its `id` (`CodePageData.hostTab`); `href` is that address, usually `?tab=<id>` on the page's `href`.
 */
export type CodeProjectTab = {
  /** A short slug that names no platform tab: lower-case letters, digits and "-", at most 32 characters. */
  id: string;
  label: string;
  /** A count after the label, such as how many entries the tab lists. */
  count?: number;
  href: string;
  content: JSX.Element;
};

/** The app's own entries in "…", under the app's heading, such as "Postfach Kontakt". */
export type CodeProjectMenu = { title: string; items: MenuItem[] };

export type { CodeProjectEmptyText };

type CodeProjectProps = {
  data: CodePageData;
  /** Shown at the end of the overview or empty state, such as the owner app's own part. */
  footer?: JSX.Element;
  /** The app's own tabs, any number, after Overview · Runs · Routes · Files · Rights. */
  tabs?: CodeProjectTab[];
  /** The app's own entries in "…", after the platform's. */
  menu?: CodeProjectMenu;
  /** The line under the name, such as "Postfach Kontakt · kontakt@druckerei.example"; without it the owner's type and name. */
  context?: string;
  /** Before the owner has Code: what Code brings here and what to ask for, in the app's words. */
  empty?: CodeProjectEmptyText;
  /** "Give access" on the Rights tab for the app's own resources: it opens their access dialog with the Code account. */
  access?: CodeProjectAccess;
};

/**
 * One Code as a small repository on UI v2 (mockup cloud-dev/code-ueberall v4, head from cloud-dev/code-projekte v21):
 * the tinted head with its name, context line, facts and the tabs Overview · Runs · Routes · Files · Rights plus the
 * app's own tabs; the description, pages, automations and last runs, the runs as list and detail, the routes and the
 * files read only. It reads the same `CodePageData` as the v1 page (`loadCodePage`) and keeps its deeds: switching on a
 * waiting version, running now, pausing. The old addresses `?tab=versions` and `?tab=secrets` open Files and Rights.
 * The host puts it in a Canvas that fills its pane; styles in `styles/code-project.port.css`.
 */
export default function CodeProject(props: CodeProjectProps) {
  const text = usePageText(() => props.data);
  const locale = useLocale();
  const v = createMemo(() => codeProjectMessages.resolve([locale()]).t);
  const all: CodeProjectText = { ...text, v };
  return (
    <Switch>
      <Match when={props.data.state.kind === "ready" && (props.data.state as CodePageReady)}>
        {(state) => (
          <Ready
            data={props.data}
            state={state()}
            text={all}
            footer={props.footer}
            tabs={props.tabs}
            menu={props.menu}
            context={props.context}
            access={props.access}
          />
        )}
      </Match>
      {/* No Code to show: the app's own tabs stay reachable, with the Code's notice in the overview's place. */}
      <Match when={checkedTabs(props.tabs).length > 0}>
        <WithoutCode data={props.data} text={all} tabs={checkedTabs(props.tabs)} menu={props.menu} context={props.context} />
      </Match>
      {/* No Code yet: what Code brings the owner, the app's suggestions and the command that creates it. */}
      <Match when={props.data.state.kind === "none"}>
        <CodeProjectEmpty
          data={props.data}
          text={all}
          empty={props.empty}
          footer={props.footer}
          name={headName(props.data, all)}
          place={headContext(props.data, all, props.context)}
        />
      </Match>
      {/* A resource's Code the person may not see: its head, who can give Edit and the pages they may open. */}
      <Match when={props.data.state.kind === "no-access" && !personal(props.data) && (props.data.state as CodePageHidden)}>
        {(hidden) => (
          <CodeProjectHidden
            data={props.data}
            text={all}
            pages={hidden().pages ?? null}
            name={headName(props.data, all)}
            place={headContext(props.data, all, props.context)}
          />
        )}
      </Match>
      <Match when={true}>
        <div class="cp">
          <Notice data={props.data} text={all} />
        </div>
      </Match>
    </Switch>
  );
}

/** Why no Code shows: none yet, no access, or Core could not answer (with Try again). */
function Notice(props: { data: CodePageData; text: CodeProjectText }) {
  const t = props.text.t;
  return (
    <Switch>
      {/* An app that keeps its own tabs shows a hidden resource Code's lock and pages in the overview's place. */}
      <Match when={props.data.state.kind === "no-access" && !personal(props.data) && (props.data.state as CodePageHidden)}>
        {(hidden) => <CodeProjectHiddenBody data={props.data} text={props.text} pages={hidden().pages ?? null} />}
      </Match>
      <Match when={props.data.state.kind === "no-access"}>
        <Empty
          motif="lock"
          text={personal(props.data) ? t().personalNoAccessDescription : t().noAccessDescription({ name: props.data.owner.title })}
        />
      </Match>
      <Match when={props.data.state.kind === "none"}>
        <Empty motif="welcome" text={t().emptyCodeTitle({ name: props.data.owner.title })} />
      </Match>
      <Match when={true}>
        <Empty
          motif="error"
          text={personal(props.data) ? t().personalFailed : t().pageFailed}
          retry={{ label: props.text.v().tryAgain, onClick: () => refreshCurrentPath() }}
        />
      </Match>
    </Switch>
  );
}

/**
 * The frame without a Code (none, no access, error, loading): the same head and tab bar as a ready Code, with the name
 * and the context line only, the app's own menu entries, and the tabs Overview (where the notice stands) and the app's.
 * Platform tabs whose data is missing do not show.
 */
function WithoutCode(props: {
  data: CodePageData;
  text: CodeProjectText;
  tabs: readonly CodeProjectTab[];
  menu?: CodeProjectMenu;
  context?: string;
}) {
  const v = props.text.v;
  const hostTab = () => props.tabs.find((tab) => tab.id === props.data.hostTab) ?? null;
  return (
    <Frame
      data={props.data}
      text={props.text}
      context={props.context}
      current={hostTab()?.id ?? "overview"}
      layout={hostTab() ? "host" : "overview"}
      actions={
        <Show when={props.menu?.items.length ? props.menu : undefined}>
          {(own) => <Menu items={[{ title: own().title, items: own().items }]} label={v().more} />}
        </Show>
      }
      tabs={[
        { id: "overview", label: v().tabOverview, href: props.data.href },
        ...props.tabs.map((tab) => ({ id: tab.id, label: tab.label, count: tab.count, href: tab.href })),
      ]}
    >
      <Show when={hostTab()} fallback={<Notice data={props.data} text={props.text} />}>
        {(tab) => tab().content}
      </Show>
    </Frame>
  );
}

/** `dot`: a sign after the label that something there needs someone (Rights: an approval waits, access is missing). */
type FrameTab = { id: string; label: string; count?: number; href: string; dot?: "warn" | "bad" };

/** The name in the head: personal Code carries its own title (the server reads it as the owner's title), a place's Code its account. */
const headName = (data: CodePageData, text: CodeProjectText) =>
  personal(data) ? data.owner.title : text.t().accountName({ name: data.owner.title });

/** Under the name: the app's own line, whose Code this is, or the place it belongs to ("Postfach Kontakt"). */
const headContext = (data: CodePageData, text: CodeProjectText, own: string | undefined) => {
  const v = text.v();
  if (own) return own;
  if (personal(data)) {
    const other = data.owner.runsAs;
    return !other ? v.contextYours : other.name ? v.contextOf({ name: other.name }) : v.contextShared;
  }
  const type = data.owner.typeTitle;
  return type ? v.contextPlace({ type, name: data.owner.title }) : data.owner.title;
};

/**
 * The page's frame (mockup code-ueberall v4 head): name and context line, the actions, what stands under them (facts
 * and notes of a ready Code), the tab bar, then the open tab. Ready and without Code share it, so nothing jumps.
 */
function Frame(props: {
  data: CodePageData;
  text: CodeProjectText;
  context?: string;
  current: string;
  layout: string;
  step?: string;
  actions: JSX.Element;
  below?: JSX.Element;
  tabs: FrameTab[];
  children: JSX.Element;
}) {
  const name = () => headName(props.data, props.text);
  let tabBar: HTMLElement | undefined;
  // The fade at the end says "more to the right"; it goes once the last tab is in view.
  const [more, setMore] = createSignal(false);
  const measureMore = () => {
    if (tabBar) setMore(tabBar.scrollLeft + tabBar.clientWidth < tabBar.scrollWidth - 1);
  };
  // On a narrow pane the tabs scroll sideways: the open one comes into view before the fade at the end, without
  // moving the page itself (no `scrollIntoView`).
  onMount(() => {
    const open = tabBar?.querySelector<HTMLElement>('[aria-current="page"]');
    if (tabBar && open && tabBar.scrollWidth > tabBar.clientWidth) {
      const end = open.offsetLeft - tabBar.offsetLeft + open.offsetWidth;
      const visible = tabBar.clientWidth * 0.85;
      if (end > tabBar.scrollLeft + visible) tabBar.scrollLeft = end - visible;
    }
    measureMore();
    if (!tabBar || typeof ResizeObserver !== "function") return;
    const resize = new ResizeObserver(measureMore);
    resize.observe(tabBar);
    onCleanup(() => resize.disconnect());
  });
  return (
    <div class="cp" data-tab={props.layout} data-step={props.step}>
      <header class="cp-head">
        <div class="cp-top">
          <div class="cp-title">
            <h1 title={name()}>{name()}</h1>
            <p class="cp-place">{headContext(props.data, props.text, props.context)}</p>
          </div>
          <div class="cp-acts">{props.actions}</div>
        </div>
        {props.below}
        <nav class="cp-tabs" aria-label={props.text.v().tabsLabel} ref={tabBar} data-more={more() ? "" : undefined} onScroll={measureMore}>
          {props.tabs.map((tab) => (
            <a href={tab.href} aria-current={props.current === tab.id ? "page" : undefined}>
              <span class="cp-tab-label">
                {tab.label}
                <Show when={tab.count !== undefined}>
                  {" "}
                  <span class="cp-c">{tab.count}</span>
                </Show>
              </span>
              <Show when={tab.dot}>{(tone) => <span class="cp-dot" data-tone={tone()} aria-hidden="true" />}</Show>
            </a>
          ))}
        </nav>
      </header>
      {props.children}
    </div>
  );
}

/** Every `CodePageTab`, also the old addresses; an app tab may take none of them (`load.ts` reads the same list). */
const PLATFORM_TAB_IDS: readonly CodePageTab[] = ["overview", "runs", "routes", "code", "rights", "versions", "secrets"];

/**
 * An app's tabs as the page accepts them: each `id` a short slug that names no platform tab and no other app tab, each
 * `href` a path on this Cloud (`/…`, never `//host` or a scheme). Anything else is the app's mistake and fails loudly.
 */
/**
 * How the host's `Pane` around `CodeProject` stands: its way `back` and whether it is a `detail`. A run opened by its
 * address (`?tab=runs&run=<id>`) or a version (`?tab=versions&version=<id>`) is, on the phone, a page of its own
 * (mockup code-ueberall v4): its way back leads to the runs with the same filters or to all versions, and the shell
 * shows it in its bar. Otherwise the pane keeps the host's own way back, such as "‹ Code".
 */
export const codeProjectPane = (data: CodePageData, back: Action, locale: string): { back: Action; detail?: true } => {
  if (data.state.kind !== "ready") return { back };
  const words = codeProjectMessages.resolve([locale]).t;
  if (data.tab === "versions" && data.state.versionSelected)
    return { detail: true, back: { label: words.versionsAll, href: withQuery(data.href, { tab: "versions" }) } };
  if (data.tab !== "runs" || !data.state.runSelected) return { back };
  return {
    detail: true,
    back: {
      label: words.backToRuns,
      href: withQuery(data.href, {
        tab: "runs",
        filter: data.state.runFilter === "failed" ? "failed" : undefined,
        automation: data.state.runAutomation,
      }),
    },
  };
};

export const checkedTabs = (tabs: readonly CodeProjectTab[] | undefined): readonly CodeProjectTab[] => {
  const seen = new Set<string>();
  for (const tab of tabs ?? []) {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(tab.id) || PLATFORM_TAB_IDS.some((id) => id === tab.id))
      throw new Error(`CodeProject tabs: "${tab.id}" is not a free tab id (a slug that names no platform tab)`);
    if (seen.has(tab.id)) throw new Error(`CodeProject tabs: "${tab.id}" is listed twice`);
    if (!/^\/(?![/\\])/.test(tab.href))
      throw new Error(`CodeProject tabs: the href of "${tab.id}" must be a path that starts with one "/"`);
    seen.add(tab.id);
  }
  return tabs ?? [];
};

/** The platform tab a tab value opens: the old addresses of versions and secrets open Files and Rights. */
export const shownCodeTab = (tab: CodePageTab): Exclude<CodePageTab, "versions" | "secrets"> =>
  tab === "versions" ? "code" : tab === "secrets" ? "rights" : tab;

function Ready(props: {
  data: CodePageData;
  state: CodePageReady;
  text: CodeProjectText;
  footer?: JSX.Element;
  tabs?: CodeProjectTab[];
  menu?: CodeProjectMenu;
  context?: string;
  access?: CodeProjectAccess;
}) {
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
        // A run the page did not load is placed by its automation and creation time (older events lack both).
        live.feed.run({
          id: event.runId,
          state: event.state,
          createdAt: event.createdAt ?? event.at,
          ...(event.entrypoint ? { entrypoint: event.entrypoint } : {}),
        });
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
  const pendingApproval = () => state().waiting?.status === "pending";
  /** A version the viewer can switch on; Rights then offers "Switch on version n" as its own blue primary. */
  const readyToSwitch = () => Boolean(state().waiting && switchOnReady(state()));
  // "Review approval" on every tab while a version waits (v4), except beside Rights' own switch: one blue primary.
  const reviewInHead = () =>
    editor() && (pendingApproval() || (readyToSwitch() && !(current() === "rights" && props.data.activation.allowed)));
  // All versions show the waiting version's own switch beside the list when it is the chosen one and its words loaded;
  // the head's "Review approval" then steps aside where the detail stands (CSS: not on the phone's list step).
  const switchInVersions = () => {
    const shown = state().diff?.version.id;
    const words = state().words;
    return (
      props.data.tab === "versions" &&
      props.data.activation.allowed &&
      readyToSwitch() &&
      shown === state().waiting?.id &&
      [words?.selected, words?.proposal, words?.current].some((model) => model?.versionId === shown)
    );
  };
  // The dot on Rights: an approval waits (warn) or a run was refused at a target (bad), as the owner's navigation says.
  const rightsDot = (): "warn" | "bad" | undefined =>
    pendingApproval() || readyToSwitch() ? "warn" : accessMissing(state()) ? "bad" : undefined;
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
    const runs: MenuItem[] = runItems(state(), props.text, run).map((item) => ({
      label: item.label,
      icon: (item.icon ?? "ti ti-player-play").replace(/^ti ti-/, "").split(" ")[0],
      disabled: item.disabled,
      onClick: () => item.action?.(),
    }));
    const own = props.menu;
    return [
      ...(editor() && code().state === "active"
        ? [{ label: t().pause, icon: "player-pause", disabled: changePaused.loading(), onClick: pauseFromMenu }]
        : []),
      ...(runs.length ? [{ label: v().runAutomation, icon: "player-play", items: runs }] : []),
      ...(editor() ? [{ label: v().copyPull, icon: "terminal-2", onClick: () => copyText(pullCommand(), toast, v()) }] : []),
      {
        label: t().copyLink,
        icon: "link",
        onClick: () => copyText(new URL(props.data.href, window.location.origin).href, toast, v()),
      },
      ...(own?.items.length ? ["separator" as const, { title: own.title, items: own.items }] : []),
    ];
  };
  // The platform's five tabs, then the app's own; Files and Rights are for the people who may change the Code.
  const hostTab = () => checkedTabs(props.tabs).find((tab) => tab.id === props.data.hostTab) ?? null;
  // The tab that is marked; the layout follows what is shown (`versions` stands under Files with a list and a detail of its own).
  const current = () => hostTab()?.id ?? shownCodeTab(props.data.tab);
  const layout = () => (hostTab() ? "host" : props.data.tab === "versions" ? "versions" : current());
  const tabs = () => [
    { id: "overview", label: v().tabOverview, href: props.data.href },
    { id: "runs", label: v().tabRuns, href: withQuery(props.data.href, { tab: "runs" }) },
    // Always with its number, also 0; without a readable manifest no number at all.
    {
      id: "routes",
      label: v().tabRoutes,
      count: state().automations === null ? undefined : codeRoutes(state()).length,
      href: withQuery(props.data.href, { tab: "routes" }),
    },
    // A reader who follows an old versions link sees where it opened.
    ...(editor() || props.data.tab === "versions"
      ? [{ id: "code", label: v().tabFiles, count: state().fileCount ?? undefined, href: withQuery(props.data.href, { tab: "code" }) }]
      : []),
    ...(editor() ? [{ id: "rights", label: v().tabRights, href: withQuery(props.data.href, { tab: "rights" }), dot: rightsDot() }] : []),
    ...checkedTabs(props.tabs).map((tab) => ({
      id: tab.id,
      label: tab.label,
      count: tab.count,
      href: tab.href,
      host: true,
      dot: undefined,
    })),
  ];
  const activate = () => {
    const version = state().waiting;
    if (version) void openActivationDialog({ data: props.data, state: state(), version, text: props.text });
  };
  return (
    <Frame
      data={props.data}
      text={props.text}
      context={props.context}
      current={current()}
      layout={layout()}
      // On the phone a chosen run or version is a page of its own; the head and the list step aside.
      step={
        props.data.tab === "runs" && state().runSelected
          ? "run"
          : props.data.tab === "versions" && state().versionSelected
            ? "version"
            : undefined
      }
      tabs={tabs()}
      below={
        <>
          <Facts state={state()} data={props.data} text={props.text} live={live} />
          <Problem state={state()} data={props.data} text={props.text} onActivate={activate} />
        </>
      }
      actions={
        <>
          <Show when={editor() && paused()}>
            <Button icon="player-play" mutation={changePaused} failed={t().resumeFailed} action={() => changePaused.mutate(false)}>
              <span class="cp-lb">{t().resume}</span>
            </Button>
          </Show>
          <Show when={reviewInHead()}>
            {/* The page's blue primary beside Gustav's plum deed, which is a role of its own (v4); blue also in the assistant. */}
            <span class="k2-ui cp-ai" data-k2b-primary="blue" data-beside-switch={switchInVersions() ? "" : undefined}>
              <Button variant="primary" icon="shield-check" href={withQuery(props.data.href, { tab: "rights" })}>
                <span class="cp-lb">{v().reviewApproval}</span>
              </Button>
            </span>
          </Show>
          <Show when={editor() && props.data.editor}>
            {(panel) => (
              // Gustav's own deed is plum in every app (`data-k2b-primary="ai"`).
              <span class="k2-ui cp-ai" data-k2b-primary="ai">
                <Button
                  variant="primary"
                  icon="sparkles"
                  label={v().editWith({ name: panel().label })}
                  onClick={() => openPanel(panel().provider)}
                >
                  <span class="cp-lb">{v().edit}</span>
                </Button>
              </span>
            )}
          </Show>
          <Menu items={menu()} label={v().more} />
        </>
      }
    >
      <Switch>
        <Match when={hostTab()}>{(tab) => tab().content}</Match>
        <Match when={props.data.tab === "overview"}>
          <CodeProjectOverview data={props.data} state={state()} text={props.text} live={live} footer={props.footer} />
        </Match>
        <Match when={props.data.tab === "runs"}>
          <CodeProjectRuns data={props.data} state={state()} text={props.text} live={live} />
        </Match>
        <Match when={props.data.tab === "routes"}>
          <CodeProjectRoutes state={state()} text={props.text} />
        </Match>
        {/* All versions live in the switcher of Files; the old address `?tab=versions` opens them there. */}
        <Match when={props.data.tab === "code" || props.data.tab === "versions"}>
          <CodeProjectFiles
            data={props.data}
            state={state()}
            text={props.text}
            versions={props.data.tab === "versions"}
            onActivate={activate}
          />
        </Match>
        <Match when={props.data.tab === "rights" || props.data.tab === "secrets"}>
          <CodeProjectRights data={props.data} state={state()} text={props.text} access={props.access} onActivate={activate} />
        </Match>
      </Switch>
    </Frame>
  );
}

/**
 * The four facts under the name (mockup `.cfacts`): automations with a run that runs now, the active version and the one
 * that waits, whose rights it runs with, and failures of the last seven days. The phone keeps automations and failures.
 */
function Facts(props: { state: CodePageReady; data: CodePageData; text: CodeProjectText; live: ReturnType<typeof createCodeLive> }) {
  const v = props.text.v;
  const automations = (): { tone: string; word: string } => {
    const code = props.state.code;
    if (code.state === "paused") return { tone: "warn", word: v().automationsPaused };
    if (code.state === "deleting") return { tone: "none", word: v().automationsDeleting };
    if (code.state !== "active" || !props.state.active) return { tone: "none", word: v().automationsOff };
    return { tone: running() ? "run" : "ok", word: v().automationsRunning };
  };
  // A run that runs now, live; its name is the entrypoint's title as the loaded run carries it.
  const running = () => {
    if (props.state.code.state !== "active") return null;
    const live = props.live.runs().find((run) => run.state === "running");
    if (!live) return null;
    const title = props.state.runs?.items.find((run) => run.id === live.id)?.title;
    return { id: live.id, word: title ? v().automationsLive({ name: title }) : v().automationsLiveSome };
  };
  const waiting = () => props.state.waiting;
  const runsAs = () => {
    if (!personal(props.data)) return props.text.t().accountName({ name: props.data.owner.title });
    const other = props.data.owner.runsAs;
    if (!other) return v().runsAsYou;
    return other.name ? v().runsAsPerson({ name: other.name }) : v().runsAsOwner;
  };
  // Core's count plus the runs that failed while the page is open (the live list is bounded); newest first. Cancelled
  // runs count as failures, as Core counts them.
  const failures = () => {
    const known = props.state.failures;
    if (!known) return null;
    const failed = (state: string | undefined) => state === "failed" || state === "cancelled";
    const before = new Map((props.state.runs?.items ?? []).map((run) => [run.id, run.state]));
    const fresh = props.live.runs().filter((run) => failed(run.state) && !failed(before.get(run.id)));
    const newest = fresh[0];
    if (!newest) return known;
    return { count: known.count + fresh.length, latest: { id: newest.id, createdAt: newest.createdAt } };
  };
  // "heute 8:00", "gestern 8:00", "02.12. 8:00": as the mockup writes the newest failure.
  const when = (iso: string) => dayTime(iso, props.data.dates, props.text);
  return (
    <dl class="cp-facts">
      <div>
        <dt>{v().factAutomations}</dt>
        <dd data-tone={automations().tone}>
          <span class="cp-state" data-tone={automations().tone}>
            {automations().word}
          </span>
          <Show when={running()}>
            {(run) => (
              <span class="cp-wide">
                {" · "}
                <Text href={withQuery(props.data.href, { tab: "runs", run: run().id })}>{run().word}</Text>
              </span>
            )}
          </Show>
        </dd>
      </div>
      <div class="cp-wide">
        <dt>{v().factVersion}</dt>
        <dd>
          {props.state.active
            ? v().versionSince({
                version: props.state.active.number,
                date: props.text.day(props.state.code.activatedAt ?? props.state.active.createdAt),
              })
            : v().versionNone}
          <Show when={waiting()}>{(version) => <span class="cp-badge">{v().versionWaits({ version: version().number })}</span>}</Show>
        </dd>
      </div>
      <div class="cp-wide">
        <dt>{v().factRunsAs}</dt>
        <dd>{runsAs()}</dd>
      </div>
      {/* Without Core's count the fact stays out rather than guess. */}
      <Show when={failures()}>
        {(failures) => (
          <div>
            <dt>{v().factFailures}</dt>
            <Show when={failures().latest} fallback={<dd>{v().failuresNone}</dd>}>
              {(latest) => (
                <dd data-tone="bad" data-link-alone="">
                  <Text weight="medium" href={withQuery(props.data.href, { tab: "runs", run: latest().id })}>
                    {v().failuresLatest({ count: failures().count, when: when(latest().createdAt) })}
                  </Text>
                </dd>
              )}
            </Show>
          </div>
        )}
      </Show>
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

/**
 * A run was refused at a target: Core's attention answer (the same as the owner's navigation, on every tab) or the
 * newest run's refusal the page loaded.
 */
const accessMissing = (state: CodePageReady): boolean =>
  Boolean(state.attentionReasons?.includes("access_missing") || state.refusal?.kind === "target_refused");

/**
 * The one thing that needs someone, right in the head: a pause, a missing chat, a version that waits, missing access,
 * which leads to Rights, or a run that wrote into the chat of a shared agent, which leads to the failed runs.
 */
function Problem(props: { state: CodePageReady; data: CodePageData; text: CodeProjectText; onActivate: () => void }) {
  const v = props.text.v;
  const locale = useLocale();
  const r = createMemo(() => codeRightsMessages.resolve([locale()]).t);
  const waiting = () => props.state.proposal ?? props.state.waiting;
  const editor = () => props.state.permission === "editor";
  // The refused target and when that run started, where the page loaded them; else the general sentence.
  const refused = () => {
    const call = props.state.refusal?.kind === "target_refused" ? props.state.refusal.call : null;
    if (!call?.target) return null;
    const run = props.state.runs?.items.find((item) => item.id === props.state.refusal?.runId);
    const at = run?.startedAt ?? run?.createdAt;
    return {
      target: codeTargetName(call.target, props.data.owner.title),
      when: at ? { today: props.text.today(at), day: props.text.day(at), time: props.text.time(at) } : null,
    };
  };
  const missing = () => {
    const known = refused();
    const account = props.text.t().accountName({ name: props.data.owner.title });
    if (known) {
      if (!personal(props.data)) return r().missingAccountAt({ name: account, ...known });
      return props.data.owner.runsAs
        ? r().missingOtherAt({ name: props.data.owner.runsAs.name ?? null, ...known })
        : r().missingYouAt(known);
    }
    if (!personal(props.data)) return r().missingAccount({ name: account });
    return props.data.owner.runsAs ? r().missingOther : r().missingYou;
  };
  return (
    <Switch>
      <Match when={props.state.code.state === "paused"}>
        <p class="cp-problem" data-tone="warn">
          <i class="ti ti-player-pause" aria-hidden="true" />
          <span>{pausedSentence(props.state, props.text)}</span>
        </p>
      </Match>
      <Match when={missingCodeChat(props.state) && props.state.chatBinding}>
        {(binding) => <ChatMissing state={props.state} binding={binding()} text={props.text} />}
      </Match>
      <Match when={waiting()}>
        {(version) => (
          <p class="cp-problem" data-tone="warn">
            <i class={`ti ti-${version().status === "pending" ? "shield-check" : "hourglass"}`} aria-hidden="true" />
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
                // The approval stands in Rights; other waiting versions in the version history.
                <a class="cp-link" href={withQuery(props.data.href, { tab: version().status === "pending" ? "rights" : "versions" })}>
                  {version().status === "pending" ? r().reviewApproval : v().seeVersions}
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
      <Match when={accessMissing(props.state)}>
        <p class="cp-problem" data-tone="bad">
          <i class="ti ti-alert-triangle" aria-hidden="true" />
          {/* The link runs on in the sentence, so a narrow pane wraps words, not the parts (mockup `.cnote`). */}
          <span>
            {missing()}
            <Show when={editor()}>
              {" "}
              <a class="cp-link" href={withQuery(props.data.href, { tab: "rights" })}>
                {personal(props.data) ? r().missingSee : r().missingGive}
              </a>
            </Show>
          </span>
        </p>
      </Match>
      <Match when={props.state.attentionReasons?.includes("chat_of_shared_agent")}>
        <p class="cp-problem" data-tone="bad">
          <i class="ti ti-alert-triangle" aria-hidden="true" />
          <span>
            {props.text.t().runOwnFailedReason({ reason: sharedAgentChatRule(props.text.t(), Boolean(props.data.owner.runsAs)) })}{" "}
            <a class="cp-link" href={withQuery(props.data.href, { tab: "runs", filter: "failed" })}>
              {r().seeRun}
            </a>
          </span>
        </p>
      </Match>
    </Switch>
  );
}
