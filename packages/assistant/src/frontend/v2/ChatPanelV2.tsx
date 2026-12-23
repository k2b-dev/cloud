import type { AiProject } from "@k2b/cloud/ai";
import { conversationFileSource } from "@k2b/cloud/ai/solid";
import { Button, ButtonLink, FileDropTarget, formatFileViewSize, IconButton, useLocale } from "@k2b/ui";
import {
  type Accessor,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  For,
  type JSX,
  lazy,
  on,
  onCleanup,
  onMount,
  Show,
  Suspense,
} from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { type ContextBoxActions, createHeldContextSnapshot } from "../AssistantChatContextBox";
import { type ChatSidebarActions, type ChatSidebarState, createReadingFreeze } from "../AssistantChatSidebar";
import { PreviewHead } from "../AssistantFilePreview";
import { chatSidebarMessages } from "../chat-sidebar-messages";
import { iconName } from "./assistant-nav";
import { assistantV2Messages } from "./assistant-v2-messages";
import { ChatPanelTabs } from "./ChatPanelTabs";
import { useChatPanelGrip } from "./chat-panel-grip";
import { chatPanelMessages } from "./chat-panel-messages";
import { buildChatPanel, type ChatPanelModel, type ChatPanelRow, type ChatPanelTabId, type ChatPanelUnfold } from "./chat-panel-model";
import { CHAT_PANEL_WIDTH, type ChatPanelLayout, clampChatPanelWidth, writeChatPanelCookie } from "./chat-panel-state";

/** An unfolded row's preview loads only once a row unfolds, so the island's first load stays small. */
const ContextDetails = lazy(() => import("./ChatContextDetailsV2"));
const ChatPanelPreview = lazy(() => import("./ChatPanelPreview"));

/** What the panel's rows do; the same as the chat's other places, plus catching up a missed alarm. */
export type ChatPanelActions = ContextBoxActions & { sidebar: ChatSidebarActions; onCatchUp: (wakeupId: string) => void };

/** How long a new row glows, as in the mockup. */
const FRESH_MS = 2250;

/**
 * The chat's panel model from its snapshot, held while the person reads it (news wait behind "New · n" while the
 * pointer or focus is in the panel, so no row moves under them), with the rows and tabs that came since.
 */
export const createChatPanel = (props: {
  state: ChatSidebarState;
  project: Accessor<AiProject | null | undefined>;
  frozen: Accessor<boolean>;
  onFirstFile?: () => void;
}) => {
  const locale = useLocale();
  const t = () => chatPanelMessages.resolve([locale()]).t;
  const v2 = () => assistantV2Messages.resolve([locale()]).t;
  const box = () => chatSidebarMessages.resolve([locale()]).t;
  const held = createHeldContextSnapshot(props.state.snapshot, props.frozen);
  // Whole kilobytes keep the meta line short.
  const size = (bytes: number) => formatFileViewSize(bytes < 1024 * 1024 ? Math.round(bytes / 1024) * 1024 : bytes, locale());
  const model = createMemo((): ChatPanelModel | null => {
    const snapshot = held.shown();
    if (!snapshot) return null;
    const project = props.project();
    const meta =
      box().boxContextSummary({ project: null, skills: snapshot.skills.length, memories: snapshot.memories.length, routines: 0 }) ||
      box().secrets;
    return buildChatPanel(snapshot, {
      locale: locale(),
      formatSize: size,
      t: t(),
      fromYou: v2().fromYou,
      fromGustav: v2().fromGustav,
      project: project ? { name: project.name, icon: `ti ti-${iconName(project.icon, "folder")}`, meta } : null,
      context: project ? null : { meta },
    });
  });
  const chatId = createMemo(() => held.shown()?.chatId);
  const fileSource = createMemo(() => {
    const id = chatId();
    return id ? conversationFileSource("/api/ai", id) : null;
  });
  // A refresh may replace every row object. Indicate only new identities, once per batch.
  const [fresh, setFresh] = createSignal<ReadonlySet<string>>(new Set());
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const clearTimers = () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };
  onCleanup(clearTimers);
  const keys = (snapshot: NonNullable<ReturnType<typeof held.shown>>) =>
    new Set([
      ...snapshot.files.map((file) => "file:" + file.path),
      ...snapshot.results.map((result) => "result:" + result.key),
      ...snapshot.sources.map((source) => "source:" + source.kind + ":" + source.key),
      ...(snapshot.wakeups?.items ?? []).map((item) => "wakeup:" + item.id),
    ]);
  const pending = createMemo(() => {
    const current = props.state.snapshot();
    const shown = held.shown();
    if (!current || !shown || current === shown || current.chatId !== shown.chatId) return 0;
    const before = keys(shown);
    return [...keys(current)].filter((key) => !before.has(key)).length;
  });
  let seen: { chatId: string; rows: Set<string>; hadFiles: boolean } | undefined;
  createEffect(
    on(held.shown, (snapshot) => {
      if (!snapshot) return;
      const rows = keys(snapshot);
      const before = seen;
      const hasFiles = snapshot.fileCount > 0 || snapshot.files.length > 0;
      seen = { chatId: snapshot.chatId, rows, hadFiles: hasFiles || (before?.chatId === snapshot.chatId && before.hadFiles) };
      if (!before || before.chatId !== snapshot.chatId) {
        clearTimers();
        setFresh(new Set<string>());
        return;
      }
      if (hasFiles && !before.hadFiles) props.onFirstFile?.();
      const added = [...rows].filter((key) => !before.rows.has(key));
      if (!added.length) return;
      setFresh((now) => new Set([...now, ...added]));
      const timer = setTimeout(() => {
        timers.delete(timer);
        setFresh((now) => new Set([...now].filter((key) => !added.includes(key))));
      }, FRESH_MS);
      timers.add(timer);
    }),
  );
  return {
    chatId,
    model,
    state: props.state,
    project: props.project,
    pending,
    held,
    fresh,
    downloadHref: (path: string) => fileSource()?.downloadHref?.(path) ?? undefined,
    source: fileSource,
  };
};

export type ChatPanelHandle = ReturnType<typeof createChatPanel>;

/**
 * The panel's tabs and the open tab's body: the desktop column draws it beside the chat, the phone in a sheet. The tab
 * row is v2's `Tabs` (`ChatPanelTabs`), so its look and focus ring are the shared ones.
 */
export function ChatPanelContent(props: {
  panel: ChatPanelHandle;
  request?: { chatId: string };
  actions: ChatPanelActions;
  /** "desk" or "sheet": the ids of the tabs, so a column and a sheet never share one. */
  place: "desk" | "sheet";
  /** At the tab row's end: Hide in the column, Close in the sheet. */
  end: JSX.Element;
  onAddFiles?: () => void;
}) {
  const locale = useLocale();
  const t = () => chatPanelMessages.resolve([locale()]).t;
  const box = () => chatSidebarMessages.resolve([locale()]).t;
  const [chosen, setChosen] = createSignal<ChatPanelTabId>("live");
  const [detail, setDetail] = createSignal<ChatPanelTabId | null>(null);
  const tabs = createMemo(() => {
    const available = props.panel.model()?.tabs ?? [];
    return [
      ...(available.length ? available : [{ id: "live" as const, label: t().tabLive }]),
      { id: "context" as const, label: t().context },
    ];
  });
  const current = () => (tabs().some((tab) => tab.id === chosen()) ? chosen() : "live");
  const choose = (id: ChatPanelTabId) => {
    if (id !== "live") setDetail(id);
    setChosen(id);
  };
  const closeDetail = () => {
    setDetail(null);
    setChosen("live");
  };
  createEffect(
    on(
      () => props.request,
      () => setChosen("live"),
      { defer: true },
    ),
  );

  // Rows of Now that show their file unfolded under them (mockup: "Einträge aufklappen"); a click folds them again.
  const [unfolded, setUnfolded] = createSignal<ReadonlySet<string>>(new Set());
  createRenderEffect(
    on(
      props.panel.chatId,
      () => {
        closeDetail();
        setUnfolded(new Set<string>());
      },
      { defer: true },
    ),
  );
  const toggleUnfold = (key: string) =>
    setUnfolded((now) => {
      const next = new Set(now);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const unfoldId = (key: string) => `gv-${props.place}-unfold-${key.replace(/[^\w-]/g, "_")}`;

  const Row = (row: { row: ChatPanelRow; onActivate?: () => void; unfolds?: boolean; expand?: JSX.Element }) => {
    const unfolds = () => !!row.unfolds && !!row.row.unfold;
    const open = () => {
      if (unfolds()) return toggleUnfold(row.row.key);
      if (row.onActivate) return row.onActivate();
      const target = row.row.open;
      if (target.kind !== "none") props.actions.onOpen(target);
    };
    const act = (): JSX.Element => {
      const action = row.row.act;
      if (!action) return null;
      if (action.kind === "download")
        return (
          <a class="gv-r__act" href={props.panel.downloadHref(action.path) ?? "#"} download={action.name} title={action.label}>
            <i class={action.icon} aria-hidden="true" />
            <span class="sr-only">{`${action.label}: ${row.row.title}`}</span>
          </a>
        );
      if (action.kind === "jump")
        return (
          <button
            type="button"
            class="gv-r__act"
            title={action.label}
            aria-label={`${action.label}: ${row.row.title}`}
            onClick={() => props.actions.onJump(action.target)}
          >
            <i class={action.icon} aria-hidden="true" />
          </button>
        );
      return (
        <a
          class="gv-r__act"
          href={action.href}
          title={action.label}
          target={action.href.startsWith("http") ? "_blank" : undefined}
          rel="noopener"
        >
          <i class={action.icon} aria-hidden="true" />
          <span class="sr-only">{`${action.label}: ${row.row.title}`}</span>
        </a>
      );
    };
    return (
      <li class="gv-r" data-row={row.row.key} data-fresh={props.panel.fresh().has(row.row.key) ? "" : undefined}>
        <button
          type="button"
          class="gv-r__main"
          title={row.row.tooltip}
          disabled={!row.onActivate && !unfolds() && row.row.open.kind === "none"}
          aria-expanded={unfolds() ? unfolded().has(row.row.key) : undefined}
          aria-controls={unfolds() && unfolded().has(row.row.key) ? unfoldId(row.row.key) : undefined}
          onClick={open}
        >
          <span class="gv-mark gv-m28" data-kind={row.row.kind}>
            <i class={row.row.icon} aria-hidden="true" />
          </span>
          <span class="gv-main">
            <span class="gv-nm">{row.row.title}</span>
            <span class="gv-meta" data-bad={row.row.bad ? "" : undefined}>
              {row.row.meta}
            </span>
          </span>
        </button>
        {row.expand}
        {act()}
        <Show when={unfolds() || row.onActivate}>
          <i class="ti ti-chevron-right gv-chevron" aria-hidden="true" />
        </Show>
        <Show when={row.row.end}>
          {(end) => {
            const value = end();
            return value.kind === "text" ? (
              <span class="gv-r__end">{value.text}</span>
            ) : (
              <Button size="sm" variant="secondary" onClick={() => props.actions.onCatchUp(value.id)}>
                {value.label}
              </Button>
            );
          }}
        </Show>
      </li>
    );
  };

  // The head opens the viewer. The separate tab action keeps the file beside the conversation.
  const Unfolded = (unfolded: { row: ChatPanelRow; file: ChatPanelUnfold }) => (
    <li
      class="gv-inline"
      id={unfoldId(unfolded.row.key)}
      data-audio={unfolded.file.audio ? "" : undefined}
      aria-label={t().preview({ name: unfolded.row.title })}
    >
      <Show when={props.panel.source()}>
        {(source) => (
          <Suspense fallback={<span class="gv-inline__wait" aria-hidden="true" />}>
            <ChatPanelPreview file={unfolded.file} source={source()} />
          </Suspense>
        )}
      </Show>
      <div class="gv-inline__bar">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => props.actions.onOpen({ kind: "file", path: unfolded.file.path, title: unfolded.row.title })}
        >
          <i class="ti ti-layout-sidebar-right" aria-hidden="true" />
          {unfolded.file.mail || unfolded.file.view ? t().openLarge : t().openTab}
        </Button>
        <ButtonLink size="sm" variant="secondary" href={props.panel.downloadHref(unfolded.file.path) ?? "#"} download={unfolded.file.name}>
          <i class="ti ti-download" aria-hidden="true" />
          {t().download}
        </ButtonLink>
      </div>
    </li>
  );

  const More = (more: { show: boolean; label: string; onClick: () => void }) => (
    <Show when={more.show}>
      <Button size="sm" variant="text" onClick={() => more.onClick()}>
        {more.label}
      </Button>
    </Show>
  );

  const groupAction = (key: string, model: ChatPanelModel) => {
    if (key === "recent" && model.files.tiles.length) return { label: t().allFiles, run: () => choose("files") };
    if (key === "context") {
      if (model.sources.web.length || model.sources.cloud.length) return { label: t().allSources, run: () => choose("sources") };
      return { label: t().context, run: () => choose("context") };
    }
    if (key === "next" && model.alarms.length > 2) return { label: t().tabAlarms, run: () => choose("alarms") };
  };
  const Live = (live: { shown: ChatPanelModel }) => {
    // Keep an open viewer mounted while a refresh changes other rows or moves this one.
    const [groups, setGroups] = createStore<ChatPanelModel["live"]["groups"]>([]);
    createRenderEffect(() => setGroups(reconcile(live.shown.live.groups, { key: "key" })));
    return (
      <>
        <For each={groups}>
          {(group) => (
            <section class="gv-grp" aria-label={group.label} data-group={group.key}>
              <div class="gv-heading">
                <h3 class="gv-feedgrp">{group.label}</h3>
                <Show when={groupAction(group.key, live.shown)}>
                  {(action) => (
                    <button class="gv-all" type="button" aria-label={action().label} onClick={() => action().run()}>
                      {t().all}
                      <i class="ti ti-chevron-right" aria-hidden="true" />
                    </button>
                  )}
                </Show>
              </div>
              <ul class="gv-rows">
                <For each={group.rows}>
                  {(row) => {
                    const [expand, setExpand] = createSignal<JSX.Element>();
                    return (
                      <>
                        <Row row={row} expand={expand()} unfolds onActivate={row.detail ? () => choose("context") : undefined} />
                        <Show keyed when={unfolded().has(row.key) && row.unfold}>
                          {(file) => (
                            <PreviewHead.Provider value={(button) => setExpand(() => button)}>
                              <Unfolded row={row} file={file} />
                            </PreviewHead.Provider>
                          )}
                        </Show>
                      </>
                    );
                  }}
                </For>
                <Show when={group.key === "context" && props.actions.sidebar.onOpenSecrets}>
                  {(open) => (
                    <Row
                      row={{ key: "secrets", title: box().secrets, meta: "", icon: "ti ti-key", open: { kind: "none" } }}
                      onActivate={open()}
                    />
                  )}
                </Show>
              </ul>
            </section>
          )}
        </For>
        <More label={t().allResults} show={live.shown.live.more} onClick={() => props.actions.onOpenAll()} />
      </>
    );
  };

  const Files = (files: { shown: ChatPanelModel }) => (
    <>
      <Show when={props.onAddFiles}>
        {(add) => (
          <div class="gv-toolbar">
            <Button size="sm" variant="secondary" aria-label={t().addFiles} onClick={() => add()()}>
              <i class="ti ti-paperclip" aria-hidden="true" />
              {t().add}
            </Button>
            <Show when={props.place === "desk"}>
              <span class="gv-hint">{t().orDrop}</span>
            </Show>
          </div>
        )}
      </Show>
      <ul class="gv-grid">
        <For each={files.shown.files.tiles}>
          {(tile) => (
            <li>
              <button
                type="button"
                class="gv-tile"
                data-fresh={props.panel.fresh().has(tile.key) ? "" : undefined}
                title={tile.title}
                onClick={() => props.actions.onOpen({ kind: "file", path: tile.path, title: tile.name })}
              >
                <span class="gv-pg" data-kind={tile.kind}>
                  <Show
                    when={tile.audioIcon || tile.kind === "image" || tile.kind === "table" || tile.kind === "script"}
                    fallback={
                      <>
                        <i />
                        <i />
                        <i class="gv-s" />
                        <i />
                        <i />
                        <i />
                        <i class="gv-s" />
                        <i />
                        <i />
                      </>
                    }
                  >
                    <i
                      class={
                        tile.audioIcon ??
                        `ti ${tile.kind === "image" ? "ti-photo" : tile.kind === "table" ? "ti-file-spreadsheet" : "ti-file-code"}`
                      }
                      aria-hidden="true"
                    />
                  </Show>
                </span>
                <span class="gv-nm">{tile.name}</span>
                <span class="gv-meta">{tile.size}</span>
              </button>
            </li>
          )}
        </For>
      </ul>
      <More label={t().allFiles} show={files.shown.files.more} onClick={() => props.actions.onOpenAll()} />
      <Show when={files.shown.files.working}>
        {(working) => (
          <section class="gv-working">
            <details>
              <summary>
                <i class="ti ti-chevron-right" aria-hidden="true" />
                <h3>
                  {t().working}
                  <em>{working().count}</em>
                </h3>
              </summary>
              <ul class="gv-rows">
                <For each={working().rows}>{(row) => <Row row={row} />}</For>
              </ul>
            </details>
            <p class="gv-hint gv-storage">{t().storage({ used: working().used, max: working().max })}</p>
            <div class="gv-meter" aria-hidden="true">
              <i style={{ width: `${Math.max(1, working().percent)}%` }} />
            </div>
          </section>
        )}
      </Show>
    </>
  );

  const Alarms = (alarms: { shown: ChatPanelModel }) => (
    <>
      <ul class="gv-rows">
        <For each={alarms.shown.alarms}>{(row) => <Row row={row} />}</For>
      </ul>
    </>
  );

  const Sources = (sources: { shown: ChatPanelModel }) => (
    <>
      <For
        each={[
          { key: "cloud", label: t().fromCloud, rows: sources.shown.sources.cloud },
          { key: "web", label: t().fromWeb, rows: sources.shown.sources.web },
        ].filter((group) => group.rows.length)}
      >
        {(group) => (
          <section class="gv-grp" aria-label={group.label} data-group={group.key}>
            <h3 class="gv-feedgrp">{group.label}</h3>
            <ul class="gv-rows">
              <For each={group.rows}>{(row) => <Row row={row} />}</For>
            </ul>
          </section>
        )}
      </For>
      <More label={t().allSources} show={sources.shown.sources.more} onClick={() => props.actions.onOpenSources()} />
    </>
  );

  const pending = () => props.panel.pending() > 0;
  return (
    <Show when={props.panel.model()}>
      {(shown) => (
        <>
          <div class="gv-ptabs">
            <ChatPanelTabs
              closeLabel={t().closeTab}
              label={t().tabs}
              tabs={tabs()}
              current={current()}
              detail={detail()}
              onClose={closeDetail}
              onChoose={choose}
            />
            {props.end}
          </div>
          {/* "New · n" while the person reads: over the body's top end, always there, so nothing moves and the tabs
              keep their room. */}
          <button
            type="button"
            class="gv-new"
            data-pending={pending() ? "" : undefined}
            aria-hidden={pending() ? undefined : "true"}
            tabIndex={pending() ? 0 : -1}
            aria-label={box().boxShowNew}
            onClick={props.panel.held.apply}
          >
            {box().boxNew({ count: props.panel.pending() })}
          </button>
          <div class="gv-pbody" role="region" aria-label={tabs().find((tab) => tab.id === current())?.label}>
            <Show when={current() === "context" || !shown().tabs.length ? props.panel.held.shown() : null}>
              {(snapshot) => (
                <Suspense fallback={<span class="gv-inline__wait" aria-hidden="true" />}>
                  <ContextDetails
                    snapshot={snapshot()}
                    project={props.panel.project() ?? null}
                    state={props.panel.state}
                    actions={props.actions.sidebar}
                  />
                </Suspense>
              )}
            </Show>
            <Show when={current() === "live" && shown().tabs.length}>
              <Live shown={shown()} />
            </Show>
            <Show when={current() === "files"}>
              <Files shown={shown()} />
            </Show>
            <Show when={current() === "alarms"}>
              <Alarms shown={shown()} />
            </Show>
            <Show when={current() === "sources"}>
              <Sources shown={shown()} />
            </Show>
          </div>
        </>
      )}
    </Show>
  );
}

/** Whether the snapshot gives the panel anything to show; without, the chat keeps the whole width. */
export const chatPanelHasContent = (model: ChatPanelModel | null | undefined) => Boolean(model?.tabs.length);

/** One floating panel, restored at the saved width. A deliberate close survives refreshes and later uploads. */
export function ChatPanelV2(props: {
  state: ChatSidebarState;
  actions: ChatPanelActions;
  project?: AiProject | null;
  initial: ChatPanelLayout;
  request?: { chatId: string };
  /** Gustav's path, which the cookie is kept below. */
  cookiePath: string;
  /** "Add" in Files: the composer's own file choice, so the files go with the next message. */
  onAddFiles?: () => void;
  /** Files dropped on the panel go with the next message, as a drop on the composer does. */
  onDropFiles?: (files: File[]) => void;
}) {
  const locale = useLocale();
  const t = () => chatPanelMessages.resolve([locale()]).t;
  const freeze = createReadingFreeze();
  const [width, setWidth] = createSignal(props.initial.width);
  const [collapsed, setCollapsed] = createSignal(props.initial.collapsed);
  const [arrive, setArrive] = createSignal(false);
  const panel = createChatPanel({
    state: props.state,
    project: () => props.project,
    frozen: freeze.frozen,
    onFirstFile: () => {
      setArrive(true);
      setCollapsed(false);
    },
  });
  const keep = () => writeChatPanelCookie({ width: width(), collapsed: collapsed() }, props.cookiePath);
  const toggle = () => {
    // A panel that goes away holds nothing back for a reader any more.
    if (!collapsed()) freeze.release();
    setCollapsed(!collapsed());
    keep();
  };
  const has = () => chatPanelHasContent(panel.model()) || !!props.request;
  createEffect(
    on(
      () => props.request,
      (request) => {
        if (request) setCollapsed(false);
      },
    ),
  );
  let aside: HTMLElement | undefined;
  const grip = useChatPanelGrip({
    label: () => t().width,
    value: width,
    onChange: (px) => {
      setWidth(clampChatPanelWidth(px));
      keep();
    },
    min: () => CHAT_PANEL_WIDTH.min,
    reset: () => CHAT_PANEL_WIDTH.default,
    direction: () => -1,
    measure: () => {
      if (!aside) return undefined;
      const now = aside.getBoundingClientRect().width;
      const layout = aside.closest(".assistant-chat-layout")?.getBoundingClientRect().width ?? now;
      // The chat keeps its 400 px beside the panel (the v2 main column's least).
      return now ? { now, max: Math.min(CHAT_PANEL_WIDTH.max, Math.max(now, layout - 400)) } : undefined;
    },
    observe: () => [aside, aside?.closest(".assistant-chat-layout")].filter((element): element is HTMLElement => Boolean(element)),
  });
  // Ctrl/⌘+Alt+B folds the panel away and back, from anywhere on the page.
  onMount(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.code !== "KeyB" || !has()) return;
      event.preventDefault();
      toggle();
    };
    document.addEventListener("keydown", shortcut);
    onCleanup(() => document.removeEventListener("keydown", shortcut));
  });
  return (
    <Show when={has()}>
      <Show
        when={!collapsed()}
        fallback={
          <div class="gv-edgebtn">
            <IconButton size="sm" variant="ghost" title={t().tabLive} label={t().tabLive} onClick={toggle}>
              <i class="ti ti-info-circle" aria-hidden="true" />
            </IconButton>
          </div>
        }
      >
        <aside
          ref={aside}
          class="gv-pnl"
          data-k2b-primary="ai"
          data-arrive={arrive() ? "" : undefined}
          aria-label={t().panel}
          style={{ width: `${width()}px` }}
          onAnimationEnd={() => setArrive(false)}
          {...freeze.handlers}
        >
          {/* The grip makes it a focusable separator with its value; a double click puts the width back, as Enter does. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: the grip's spread gives it role="separator" and tabindex */}
          <div
            class="gv-rz"
            {...grip}
            onDblClick={() => {
              setWidth(CHAT_PANEL_WIDTH.default);
              keep();
            }}
          />
          <div class="gv-col">
            <ChatPanelContent
              panel={panel}
              actions={props.actions}
              place="desk"
              request={props.request}
              onAddFiles={props.onAddFiles}
              end={
                <IconButton class="gv-end" size="sm" label={t().hide} onClick={toggle}>
                  <i class="ti ti-x" aria-hidden="true" />
                </IconButton>
              }
            />
          </div>
          <Show when={props.onDropFiles}>
            {(drop) => <FileDropTarget for={aside} label={t().drop} onDrop={(files) => drop()(files)} />}
          </Show>
        </aside>
      </Show>
    </Show>
  );
}
