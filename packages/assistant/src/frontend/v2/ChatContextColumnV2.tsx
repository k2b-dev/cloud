import type { AiProject } from "@k2b/cloud/ai";
import { conversationFileSource } from "@k2b/cloud/ai/solid";
import { formatFileViewSize, Skeleton, useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, For, type JSX, Show, untrack } from "solid-js";
import { type ContextBoxActions, createHeldContextSnapshot } from "../AssistantChatContextBox";
import { type ChatSidebarState, createReadingFreeze } from "../AssistantChatSidebar";
import { buildContextBoxModel, type ContextBoxGroup, type ContextBoxRow, contextBoxFiles } from "../chat-context-box";
import { chatSidebarMessages } from "../chat-sidebar-messages";
import { iconName } from "./assistant-nav";
import { assistantV2Messages } from "./assistant-v2-messages";

/** A file's mark takes its kind's colour, as the mockup's PDF does; everything else stays in Gustav's tone. */
const markColour = (icon: string) => (icon.endsWith("file-type-pdf") ? "var(--k2-bad)" : undefined);

/**
 * The open chat's context column on the v2 page, ported from the approved mockup (cloud-dev/v2-assistant-mockup v2,
 * `aside.ctx`): Results, Files with "Add", the chat's alarms, then its Project (or Context) and Sources. It reads what
 * v1's box reads (the held snapshot: news wait behind "New · n" while the person points at it) and does what its rows
 * do (open as a tab, jump, download). Styles: `styles/chat.port.css`. The phone keeps v1's sheet behind the head.
 */
export function ChatContextColumnV2(props: {
  state: ChatSidebarState;
  actions: ContextBoxActions;
  project?: AiProject | null;
  /** "Add" in Files: the composer's own file choice, so the files go with the next message. */
  onAddFiles?: () => void;
}) {
  const locale = useLocale();
  const box = () => chatSidebarMessages.resolve([locale()]).t;
  const v2 = () => assistantV2Messages.resolve([locale()]).t;
  const freeze = createReadingFreeze();
  const held = createHeldContextSnapshot(props.state.snapshot, freeze.frozen);
  const fileSource = createMemo(() => {
    const chatId = held.shown()?.chatId;
    return chatId ? conversationFileSource("/api/ai", chatId) : null;
  });
  const downloadHref = (path: string) => fileSource()?.downloadHref?.(path) ?? undefined;
  // Whole kilobytes keep the meta line short.
  const size = (bytes: number) => formatFileViewSize(bytes < 1024 * 1024 ? Math.round(bytes / 1024) * 1024 : bytes, locale());
  const [filledChat, setFilledChat] = createSignal<string | null>(null);
  const model = createMemo(() => {
    const snapshot = held.shown();
    if (!snapshot) return null;
    const t = box();
    return buildContextBoxModel(snapshot, {
      filled: untrack(filledChat) === snapshot.chatId,
      locale: locale(),
      formatSize: size,
      project: props.project?.name ?? null,
      copy: {
        results: t.results,
        sourcesSummary: t.boxSourcesSummary,
        contextSummary: t.boxContextSummary,
        contextFallback: t.secrets,
        showInChat: t.showInChat,
      },
    });
  });
  const files = createMemo(() => {
    const snapshot = held.shown();
    return snapshot ? contextBoxFiles(snapshot, size) : null;
  });
  createEffect(() => {
    const chatId = held.shown()?.chatId;
    if (chatId && (model()?.empty === false || (files()?.count ?? 0) > 0)) setFilledChat(chatId);
  });
  const fresh = () => held.pending() > 0 || held.changed();
  /** A result file of no known kind (a mail draft) shows the sign its result names, as the mockup's mail does. */
  const ownSign = (row: ContextBoxRow): ContextBoxRow => {
    if (row.icon !== "ti ti-file") return row;
    const own = held.shown()?.results.find((result) => `result:${result.key}` === row.key)?.icon;
    return own ? { ...row, icon: `ti ti-${iconName(own, "file")}` } : row;
  };
  /** The project row's line: what else shapes the chat (Skills, memories), else its secrets and approvals. */
  const contextMeta = () => {
    const snapshot = held.shown();
    if (!snapshot) return "";
    return (
      box().boxContextSummary({ project: null, skills: snapshot.skills.length, memories: snapshot.memories.length, routines: 0 }) ||
      box().secrets
    );
  };

  const Row = (row: { row: ContextBoxRow; meta: string; colour?: string; onActivate?: () => void }) => {
    const label = () => (row.row.open.kind === "jump" ? box().jumpRow({ title: row.row.title }) : box().openRow({ title: row.row.title }));
    const action = (): JSX.Element => {
      const hover = row.row.hover;
      if (!hover) return null;
      if (hover.kind === "download")
        return (
          <a class="gv-r__act" href={downloadHref(hover.path) ?? "#"} download={hover.name}>
            <i class="ti ti-download" aria-hidden="true" />
            <span class="sr-only">{box().downloadNamed({ title: row.row.title })}</span>
          </a>
        );
      if (hover.kind === "jump")
        return (
          <button
            type="button"
            class="gv-r__act"
            aria-label={box().jumpRow({ title: row.row.title })}
            onClick={() => props.actions.onJump(hover.target)}
          >
            <i class="ti ti-message-forward" aria-hidden="true" />
          </button>
        );
      return (
        <a class="gv-r__act" href={hover.href}>
          <i class={hover.icon} aria-hidden="true" />
          <span class="sr-only">{hover.label}</span>
        </a>
      );
    };
    return (
      <li class="gv-r" data-row={row.row.key} data-attention={row.row.attention ? "" : undefined}>
        <button
          type="button"
          class="gv-r__main"
          title={row.row.tooltip}
          aria-label={`${label()}, ${row.meta}`}
          disabled={!row.onActivate && row.row.open.kind === "none"}
          onClick={() => {
            if (row.onActivate) return row.onActivate();
            const target = row.row.open;
            if (target.kind !== "none") props.actions.onOpen(target);
          }}
        >
          <span class="gv-mark gv-m28" style={{ "--gv-c": row.colour ?? row.row.tile?.accent ?? markColour(row.row.icon) }}>
            <i class={row.row.icon} aria-hidden="true" />
          </span>
          <span class="gv-main">
            <span class="gv-nm">{row.row.title}</span>
            <span class="gv-meta" data-tone={row.row.tone}>
              {row.meta}
            </span>
          </span>
        </button>
        {action()}
      </li>
    );
  };

  const Head = (head: { title: string; count?: number; more?: boolean; children?: JSX.Element }) => (
    <div class="gv-shead">
      <h2>
        {head.title}
        <Show when={head.count}>{(count) => <em>{count()}</em>}</Show>
      </h2>
      <Show when={head.more}>
        <button
          type="button"
          class="gv-btn gv-sm gv-act"
          aria-label={box().boxShowAllNamed({ label: head.title })}
          onClick={() => props.actions.onOpenAll()}
        >
          {box().boxShowAll}
        </button>
      </Show>
      {head.children}
    </div>
  );

  const Group = (group: { group: ContextBoxGroup }) => (
    <Show when={group.group.count > 0}>
      <section class="gv-sec" aria-label={group.group.label} data-group={group.group.key}>
        <Head title={group.group.label} count={group.group.count} more={group.group.more || Boolean(group.group.rest?.length)} />
        <ul class="gv-rows">
          <For each={group.group.rows}>{(row) => <Row row={row} meta={row.trailing} />}</For>
        </ul>
      </section>
    </Show>
  );

  return (
    <aside class="gv-ctx" data-k2b-primary="ai" aria-label={v2().inThisChat} {...freeze.handlers}>
      <button
        type="button"
        class="gv-ctx__new"
        data-pending={fresh() ? "true" : undefined}
        aria-hidden={fresh() ? undefined : "true"}
        tabIndex={fresh() ? 0 : -1}
        aria-label={box().boxShowNew}
        onClick={held.apply}
      >
        {box().boxNew({ count: held.pending() })}
      </button>
      <Show
        when={model()}
        fallback={
          <Show
            when={props.state.error()}
            fallback={
              <div class="gv-sec gv-ctx__loading" role="status" aria-label={box().loading}>
                <Skeleton class="gv-ctx__skeleton" />
                <Skeleton class="gv-ctx__skeleton" />
                <Skeleton class="gv-ctx__skeleton" />
              </div>
            }
          >
            <div class="gv-sec gv-ctx__failed" role="alert">
              <p>
                {box().boxFailed} <span class="gv-meta">{box().boxFailedDetail}</span>
              </p>
              <button type="button" class="gv-btn gv-sm" onClick={() => void props.state.refresh()}>
                {box().retry}
              </button>
            </div>
          </Show>
        }
      >
        {(shown) => (
          <>
            <Group group={{ ...shown().results, rows: shown().results.rows.map(ownSign) }} />
            <Show when={files()?.count}>
              <section class="gv-sec" aria-label={v2().contextFiles} data-group="files">
                <Head title={v2().contextFiles} count={files()?.count} more={files()?.more}>
                  <Show when={props.onAddFiles}>
                    {(add) => (
                      <button type="button" class="gv-btn gv-sm gv-act" aria-label={v2().contextAddFiles} onClick={() => add()()}>
                        <i class="ti ti-paperclip" aria-hidden="true" />
                        {v2().contextAdd}
                      </button>
                    )}
                  </Show>
                </Head>
                <ul class="gv-rows">
                  <For each={files()?.rows}>
                    {(row) => <Row row={row} meta={`${row.origin === "user" ? v2().fromYou : v2().fromGustav} · ${row.trailing}`} />}
                  </For>
                </ul>
              </section>
            </Show>
            <For each={shown().groups}>{(group) => <Group group={group} />}</For>
            <section class="gv-sec" aria-label={props.project ? v2().contextProject : v2().contextOther} data-group="context">
              <Head title={props.project ? v2().contextProject : v2().contextOther} />
              <ul class="gv-rows">
                <Row
                  row={{
                    key: "context",
                    icon: props.project ? `ti ti-${iconName(props.project.icon, "folder")}` : "ti ti-adjustments",
                    title: props.project?.name ?? box().boxContext,
                    trailing: "",
                    tooltip: shown().context,
                    open: { kind: "none" },
                    hover: null,
                  }}
                  meta={contextMeta()}
                  onActivate={() => props.actions.onOpenContext()}
                />
                <Show when={shown().sources}>
                  {(summary) => (
                    <li class="gv-r">
                      <button
                        type="button"
                        class="gv-r__main"
                        title={`${box().boxSources}: ${summary()}`}
                        onClick={() => props.actions.onOpenSources()}
                      >
                        <span class="gv-mark gv-m28">
                          <i class="ti ti-world" aria-hidden="true" />
                        </span>
                        <span class="gv-main">
                          <span class="gv-nm">{box().boxSources}</span>
                          <span class="gv-meta">{summary()}</span>
                        </span>
                      </button>
                    </li>
                  )}
                </Show>
              </ul>
            </section>
          </>
        )}
      </Show>
    </aside>
  );
}
