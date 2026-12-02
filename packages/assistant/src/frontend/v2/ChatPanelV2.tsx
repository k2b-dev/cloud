import type { AiProject } from "@k2b/cloud/ai";
import { conversationFileSource } from "@k2b/cloud/ai/solid";
import { formatFileViewSize, useLocale } from "@k2b/ui";
import {
  type Accessor,
  createEffect,
  createMemo,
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
import { type ContextBoxActions, createHeldContextSnapshot } from "../AssistantChatContextBox";
import { type ChatSidebarState, createReadingFreeze } from "../AssistantChatSidebar";
import { chatSidebarMessages } from "../chat-sidebar-messages";
import { iconName } from "./assistant-nav";
import { assistantV2Messages } from "./assistant-v2-messages";
import { ChatPanelTabs } from "./ChatPanelTabs";
import { useChatPanelGrip } from "./chat-panel-grip";
import { chatPanelMessages } from "./chat-panel-messages";
import { buildChatPanel, type ChatPanelModel, type ChatPanelRow, type ChatPanelTabId, type ChatPanelUnfold } from "./chat-panel-model";
import { CHAT_PANEL_WIDTH, type ChatPanelLayout, clampChatPanelWidth, writeChatPanelCookie } from "./chat-panel-state";

/** An unfolded row's preview loads only once a row unfolds, so the island's first load stays small. */
const ChatPanelPreview = lazy(() => import("./ChatPanelPreview"));

/** What the panel's rows do; the same as the chat's other places, plus catching up a missed alarm. */
export type ChatPanelActions = ContextBoxActions & { onCatchUp: (wakeupId: string) => void };

/** How long a new row glows, as in the mockup. */
const FRESH_MS = 2700;

/**
 * The chat's panel model from its snapshot, held while the person reads it (news wait behind "New · n" while the
 * pointer or focus is in the panel, so no row moves under them), with the rows and tabs that came since.
 */
export const createChatPanel = (props: {
  state: ChatSidebarState;
  project: Accessor<AiProject | null | undefined>;
  frozen: Accessor<boolean>;
  /** What a turn did, in the words of its work line, for the heads under Now. */
  turnLabel?: (turnId: string) => string | null;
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
      turnLabel: props.turnLabel,
    });
  });
  const fileSource = createMemo(() => {
    const chatId = held.shown()?.chatId;
    return chatId ? conversationFileSource("/api/ai", chatId) : null;
  });
  // Rows that came while the panel shows this chat glow once; a new chat starts without any.
  const [fresh, setFresh] = createSignal<ReadonlySet<string>>(new Set());
  let seen: { chatId: string; rows: Set<string> } | null = null;
  const keysOf = (shown: ChatPanelModel) =>
    new Set([
      ...shown.live.groups.flatMap((group) => group.rows.map((row) => row.key)),
      ...shown.files.tiles.map((tile) => tile.key),
      ...shown.alarms.map((row) => row.key),
    ]);
  createEffect(
    on(model, (shown) => {
      const chatId = held.shown()?.chatId;
      if (!shown || !chatId) return;
      const rows = keysOf(shown);
      if (seen && seen.chatId === chatId) {
        const before = seen;
        const added = [...rows].filter((key) => !before.rows.has(key));
        if (added.length) {
          setFresh(new Set([...fresh(), ...added]));
          const timer = setTimeout(() => setFresh((now) => new Set([...now].filter((key) => !added.includes(key)))), FRESH_MS);
          onCleanup(() => clearTimeout(timer));
        }
      } else setFresh(new Set<string>());
      seen = { chatId, rows };
    }),
  );
  return {
    model,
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
  const [chosen, setChosen] = createSignal<ChatPanelTabId | null>(null);
  const tabs = () => props.panel.model()?.tabs ?? [];
  const current = () => {
    const pick = chosen();
    return tabs().some((tab) => tab.id === pick) ? pick! : (tabs()[0]?.id ?? null);
  };

  // Rows of Now that show their file unfolded under them (mockup: "Einträge aufklappen"); a click folds them again.
  const [unfolded, setUnfolded] = createSignal<ReadonlySet<string>>(new Set());
  const toggleUnfold = (key: string) =>
    setUnfolded((now) => {
      const next = new Set(now);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const unfoldId = (key: string) => `gv-${props.place}-unfold-${key.replace(/[^\w-]/g, "_")}`;

  const Row = (row: { row: ChatPanelRow; onActivate?: () => void; unfolds?: boolean }) => {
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
        {act()}
        <Show when={row.row.end}>
          {(end) => {
            const value = end();
            return value.kind === "text" ? (
              <span class="gv-r__end">{value.text}</span>
            ) : (
              <button type="button" class="gv-btn gv-sm" onClick={() => props.actions.onCatchUp(value.id)}>
                {value.label}
              </button>
            );
          }}
        </Show>
      </li>
    );
  };

  // The unfolded file under its row: its preview, then "Open large" (the tab beside the chat, as a click did before)
  // and "Download". A mail under Now is a file Gustav wrote (`.eml`), so it opens large too: a draft Gustav made in Mail
  // is not a result of the chat's snapshot (only a source), so "In Mail öffnen" and "Senden" wait for #4809.
  const Unfolded = (unfolded: { row: ChatPanelRow; file: ChatPanelUnfold }) => (
    <li class="gv-inline" id={unfoldId(unfolded.row.key)} aria-label={t().preview({ name: unfolded.row.title })}>
      <Show when={props.panel.source()}>
        {(source) => (
          <Suspense fallback={<span class="gv-inline__wait" aria-hidden="true" />}>
            <ChatPanelPreview file={unfolded.file} source={source()} />
          </Suspense>
        )}
      </Show>
      <div class="gv-inline__bar">
        <button
          type="button"
          class="gv-btn gv-sm"
          onClick={() => props.actions.onOpen({ kind: "file", path: unfolded.file.path, title: unfolded.row.title })}
        >
          <i class="ti ti-maximize" aria-hidden="true" />
          {t().openLarge}
        </button>
        <a class="gv-btn gv-sm" href={props.panel.downloadHref(unfolded.file.path) ?? "#"} download={unfolded.file.name}>
          <i class="ti ti-download" aria-hidden="true" />
          {t().download}
        </a>
      </div>
    </li>
  );

  const More = (more: { count: number; onClick: () => void }) => (
    <Show when={more.count > 0}>
      <button type="button" class="gv-more" onClick={() => more.onClick()}>
        {t().allOf({ count: more.count })}
      </button>
    </Show>
  );

  const Live = (live: { shown: ChatPanelModel }) => (
    <>
      <For each={live.shown.live.groups}>
        {(group) => (
          <section class="gv-grp" aria-label={group.label} data-group={group.key}>
            <h3 class="gv-feedgrp">{group.label}</h3>
            <ul class="gv-rows">
              <For each={group.rows}>
                {(row) => (
                  <>
                    <Row row={row} unfolds onActivate={row.key === "context" ? () => props.actions.onOpenContext() : undefined} />
                    <Show when={row.unfold && unfolded().has(row.key) ? row.unfold : null}>
                      {(file) => <Unfolded row={row} file={file()} />}
                    </Show>
                  </>
                )}
              </For>
            </ul>
          </section>
        )}
      </For>
      <More count={live.shown.live.more} onClick={() => props.actions.onOpenAll()} />
    </>
  );

  const Files = (files: { shown: ChatPanelModel }) => (
    <>
      <Show when={props.onAddFiles}>
        {(add) => (
          <div class="gv-toolbar">
            <button type="button" class="gv-btn gv-sm" aria-label={t().addFiles} onClick={() => add()()}>
              <i class="ti ti-paperclip" aria-hidden="true" />
              {t().add}
            </button>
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
                    when={tile.kind === "image" || tile.kind === "table" || tile.kind === "script"}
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
                      class={`ti ${tile.kind === "image" ? "ti-photo" : tile.kind === "table" ? "ti-file-spreadsheet" : "ti-file-code"}`}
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
      <More count={files.shown.files.more} onClick={() => props.actions.onOpenAll()} />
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
              <p class="gv-hint">{t().workingHint}</p>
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
      <div class="gv-toolbar">
        <span class="gv-hint">{t().alarmsHint}</span>
      </div>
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
      <More count={sources.shown.sources.more} onClick={() => props.actions.onOpenSources()} />
    </>
  );

  const pending = () => props.panel.held.pending() > 0 || props.panel.held.changed();
  return (
    <Show when={props.panel.model()}>
      {(shown) => (
        <>
          <div class="gv-ptabs">
            <ChatPanelTabs label={t().tabs} tabs={shown().tabs} current={current()} onChoose={setChosen} />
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
            {box().boxNew({ count: props.panel.held.pending() })}
          </button>
          <div class="gv-pbody" role="region" aria-label={shown().tabs.find((tab) => tab.id === current())?.label}>
            <Show when={current() === "live"}>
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

/**
 * The chat's side panel on a wide screen, beside the timeline (approved mockup cloud-dev/v2-assistant-panel-tabs,
 * variant B): tabs as its one head, a grip on its inner edge (280–560 px, Enter or a double click back to 384), Hide
 * at the tab row's end and Ctrl/⌘+Alt+B, and a drop area for files. Folded away, a button at the chat's top end brings
 * it back. It slides in when a chat that had nothing to show gets its first thing. Width and fold stay in Gustav's
 * cookie, so the server draws them. Styles: `styles/chat.port.css`.
 */
export function ChatPanelV2(props: {
  state: ChatSidebarState;
  actions: ChatPanelActions;
  project?: AiProject | null;
  initial: ChatPanelLayout;
  /** Gustav's path, which the cookie is kept below. */
  cookiePath: string;
  /** "Add" in Files: the composer's own file choice, so the files go with the next message. */
  onAddFiles?: () => void;
  /** What a turn did, in the words of its work line, for the heads under Now. */
  turnLabel?: (turnId: string) => string | null;
  /** Files dropped on the panel go with the next message, as a drop on the composer does. */
  onDropFiles?: (files: File[]) => void;
}) {
  const locale = useLocale();
  const t = () => chatPanelMessages.resolve([locale()]).t;
  const freeze = createReadingFreeze();
  const panel = createChatPanel({
    state: props.state,
    project: () => props.project,
    frozen: freeze.frozen,
    turnLabel: (turnId) => props.turnLabel?.(turnId) ?? null,
  });
  const [width, setWidth] = createSignal(props.initial.width);
  const [collapsed, setCollapsed] = createSignal(props.initial.collapsed);
  const keep = () => writeChatPanelCookie({ width: width(), collapsed: collapsed() }, props.cookiePath);
  const toggle = () => {
    // A panel that goes away holds nothing back for a reader any more.
    if (!collapsed()) freeze.release();
    setCollapsed(!collapsed());
    keep();
  };
  const has = () => chatPanelHasContent(panel.model());
  // The panel slides in only when a chat that showed nothing gets its first thing while the person looks at it.
  const [arrive, setArrive] = createSignal(false);
  let shownFor: { chatId: string; has: boolean } | null = null;
  createEffect(() => {
    const chatId = props.state.snapshot()?.chatId ?? null;
    const now = has();
    if (chatId && shownFor?.chatId === chatId && !shownFor.has && now) setArrive(true);
    if (chatId) shownFor = { chatId, has: now };
  });
  let aside: HTMLElement | undefined;
  // Every tab's name fits: the panel grows to its tab row's natural width (mockup v24, review #3 of v12), up to its
  // most. Measured in the browser once the tabs are drawn, whenever they change; the person's own width stays kept.
  const [need, setNeed] = createSignal(0);
  const measureTabs = () => {
    const row = aside?.querySelector<HTMLElement>(".gv-ptabs");
    const nav = row?.querySelector<HTMLElement>(":scope > nav");
    const tabs = nav?.firstElementChild;
    if (!row || !nav || !(tabs instanceof HTMLElement)) return;
    const named = [...tabs.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
    const gap = Number.parseFloat(getComputedStyle(tabs).columnGap) || 0;
    const natural = named.reduce((sum, each) => sum + each.getBoundingClientRect().width, 0) + gap * Math.max(0, named.length - 1);
    const style = getComputedStyle(row);
    const others = [...row.children].filter((child) => child !== nav);
    const chrome =
      Number.parseFloat(style.paddingLeft) +
      Number.parseFloat(style.paddingRight) +
      others.reduce((sum, each) => sum + each.getBoundingClientRect().width, 0) +
      (Number.parseFloat(style.columnGap) || 0) * others.length +
      // the panel's line on its inner edge
      1;
    setNeed(Math.ceil(natural + chrome));
  };
  createEffect(
    on(
      () =>
        [
          panel
            .model()
            ?.tabs.map((tab) => `${tab.label}${tab.count ?? ""}`)
            .join("\0"),
          collapsed(),
        ] as const,
      () => {
        if (typeof requestAnimationFrame === "undefined") return;
        const frame = requestAnimationFrame(measureTabs);
        onCleanup(() => cancelAnimationFrame(frame));
      },
    ),
  );
  onMount(() => void document.fonts?.ready.then(measureTabs));
  const shownWidth = () => Math.min(CHAT_PANEL_WIDTH.max, Math.max(width(), need()));
  const grip = useChatPanelGrip({
    label: () => t().width,
    value: shownWidth,
    onChange: (px) => {
      setWidth(clampChatPanelWidth(px));
      keep();
    },
    min: () => Math.min(CHAT_PANEL_WIDTH.max, Math.max(CHAT_PANEL_WIDTH.min, need())),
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
  // Files dragged over the panel: it shows where they go; the drop hands them to the next message.
  const [dragging, setDragging] = createSignal(false);
  let depth = 0;
  const carriesFiles = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes("Files"));
  const drop = props.onDropFiles
    ? {
        onDragEnter: (event: DragEvent) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          if (depth++ === 0) setDragging(true);
        },
        onDragOver: (event: DragEvent) => {
          if (carriesFiles(event)) event.preventDefault();
        },
        onDragLeave: () => {
          if (--depth <= 0) {
            depth = 0;
            setDragging(false);
          }
        },
        onDrop: (event: DragEvent) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          depth = 0;
          setDragging(false);
          const files = [...(event.dataTransfer?.files ?? [])];
          if (files.length) props.onDropFiles?.(files);
        },
      }
    : {};

  return (
    <Show when={has()}>
      <Show
        when={!collapsed()}
        fallback={
          <button type="button" class="gv-edgebtn" aria-label={t().show} title={t().show} onClick={toggle}>
            <i class="ti ti-layout-sidebar-right-expand" aria-hidden="true" />
            <em>{panel.model()?.count}</em>
          </button>
        }
      >
        <aside
          ref={aside}
          class="gv-pnl"
          data-k2b-primary="ai"
          data-arrive={arrive() ? "" : undefined}
          aria-label={t().panel}
          style={{ width: `${shownWidth()}px` }}
          onAnimationEnd={() => setArrive(false)}
          {...freeze.handlers}
          {...drop}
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
              onAddFiles={props.onAddFiles}
              end={
                <button type="button" class="gv-x" aria-label={t().hide} title={t().hide} onClick={toggle}>
                  <i class="ti ti-layout-sidebar-right-collapse" aria-hidden="true" />
                </button>
              }
            />
          </div>
          <Show when={dragging()}>
            <div class="gv-drop" aria-hidden="true">
              <div>
                <i class="ti ti-cloud-upload" />
                <b>{t().drop}</b>
                <span>{t().dropHint}</span>
              </div>
            </div>
          </Show>
        </aside>
      </Show>
    </Show>
  );
}
