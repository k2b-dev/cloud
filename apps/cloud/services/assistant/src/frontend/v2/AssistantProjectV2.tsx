import { Link } from "@k2b/ssr/nav";
import { confirmDiscardIfDirty, FileDropTarget, Format, formatFileViewSize, useLocale } from "@k2b/ui";
import { Canvas, Empty, Failed, Illustration, Loading, Menu, Pane, SettingsBar, VirtualList } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import { openAssistantContextFiles } from "../AssistantContextContent";
import { type AssistantProjectSettingsSeed, createProjectSettings } from "../AssistantProjectSettingsDialog";
import type { ProjectParts } from "../AssistantProjectView";
import { assistantConversationHref } from "../assistant-navigation";
import { fileKind } from "../chat-sidebar-model";
import { iconName } from "./assistant-nav";
import { assistantV2Messages } from "./assistant-v2-messages";
import { ProjectChatState } from "./port-parts";
import { ProjectSettingsBody } from "./project-settings-port";

/** Files the side column lists before "Show all files" opens the Context view. */
const SIDE_FILES = 5;

const fileSign: Record<ReturnType<typeof fileKind>, { icon: string; colour?: string }> = {
  pdf: { icon: "file-type-pdf", colour: "var(--k2-bad)" },
  table: { icon: "file-spreadsheet", colour: "var(--k2-ok)" },
  image: { icon: "photo" },
  html: { icon: "file-type-html" },
  script: { icon: "file-code" },
  text: { icon: "file-text", colour: "var(--k2-blue)" },
  other: { icon: "file" },
};

/**
 * A Project on v2, ported from the approved mockup (cloud-dev/v2-assistant-mockup v2, screen 3 "Projekt": `.ohead`,
 * `.prow2`, `.pside`). Its object head names it and holds its views (Chats, Context, Settings) and "New chat"; the
 * Chats view starts a chat with the composer and lists the Project's chats; the side column holds the instructions
 * and the files. Context shows everything the Project holds (Skills, knowledge, images, files, references), so no way
 * of v1's column is lost. State and deeds are the Project view's (`ProjectParts`). Styles: `styles/project.port.css`.
 */
/**
 * A chat's row of the port (project.port.css `.gp-r`): 46 px and its line. Where the Project is at most 600 px wide (its
 * `gp` container), a chat's description stands under its name and the port's container query makes the row 51 px; the
 * list's slot (whose least height this is) grows with it in the server's markup already, and the list measures it.
 */
const CHAT_ROW = 47;

export default function AssistantProjectV2(
  p: ProjectParts & {
    newChat?: () => void;
    /** The view "Einstellungen" is open (`?settings=1`): its seed, where a save returns, and the way to another view. */
    settingsOf?: { initial?: AssistantProjectSettingsSeed | null; onDone: () => void; onLeave: () => void } | null;
  },
) {
  const locale = useLocale();
  const t = () => assistantV2Messages.resolve([locale()]).t;
  const settingsOf = createMemo(() => p.settingsOf);
  const [view, setView] = createSignal<"chats" | "context">("chats");
  // The settings' state (models, who has access) and the draft of the Project's fields, while that view is open.
  // Made once per opening: a later read of the page (its seed, the Project) never resets what the person typed.
  const openSettings = () => {
    const open = settingsOf();
    if (!open) return null;
    const project = p.props.project;
    const state = createProjectSettings({ project, initial: open.initial });
    return { state, draft: state.draft, form: state.form };
  };
  const settingsOpen = createMemo(() => Boolean(settingsOf()));
  const settings = createMemo(() => {
    if (!settingsOpen()) return null;
    return untrack(() => openSettings());
  });
  /** Another view of the Project: from its settings, the address leaves `?settings=1` first. */
  let lastField: HTMLElement | undefined;
  const show = async (next: "chats" | "context", focus = false) => {
    const current = settings();
    if (current?.form.busy()) return;
    if (current?.form.dirty() && !(await confirmDiscardIfDirty(current.form.dirty))) {
      lastField?.focus();
      return;
    }
    if (current !== settings()) return;
    settingsOf()?.onLeave();
    setView(next);
    if (focus) {
      if (p.newChat) p.newChat();
      else queueMicrotask(() => composer?.querySelector<HTMLElement>("textarea, [contenteditable='true']")?.focus());
    }
  };
  let composer: HTMLDivElement | undefined;
  const project = () => p.props.project;
  const canWrite = () => project().permission !== "read";
  const contextCount = () => {
    const data = p.context.data();
    return data ? data.knowledge.length + data.files.length + data.references.length : undefined;
  };
  const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

  return (
    <>
      <Pane label={settings() ? p.text("Project settings") : project().name}>
        <Canvas label={project().name} height="fill">
          <div class="gp">
            <header class="gp-ohead">
              <div class="gp-orow">
                <span class="gp-mark gp-m40" aria-hidden="true">
                  <i class={`ti ti-${iconName(project().icon, "folder")}`} />
                </span>
                <div class="gp-oname">
                  <h1>{project().name}</h1>
                  <Show when={project().description}>{(description) => <p class="gp-ometa">{description()}</p>}</Show>
                </div>
                <dl class="gp-facts">
                  <Show when={p.chatItems()[0]}>
                    {(newest) => (
                      <div>
                        <dt>{t().projectLast}</dt>
                        <dd>
                          <Format.RelativeTime value={newest().lastUsedAt} />
                        </dd>
                      </div>
                    )}
                  </Show>
                </dl>
              </div>
              <nav class="gp-tabs" aria-label={t().projectViews}>
                <button type="button" aria-current={!settings() && view() === "chats" ? "page" : undefined} onClick={() => show("chats")}>
                  <i class="ti ti-messages" aria-hidden="true" />
                  {t().projectChats} <em>{p.chatTotal().toLocaleString(locale())}</em>
                </button>
                <button
                  type="button"
                  aria-current={!settings() && view() === "context" ? "page" : undefined}
                  onClick={() => show("context")}
                >
                  <i class="ti ti-files" aria-hidden="true" />
                  {t().projectContext}
                  <Show when={contextCount() !== undefined}>
                    {" "}
                    <em>{contextCount()}</em>
                  </Show>
                </button>
                <Show when={project().permission === "admin"}>
                  <button type="button" aria-current={settings() ? "page" : undefined} onClick={() => settings() || p.settings()}>
                    <i class="ti ti-settings" aria-hidden="true" />
                    {t().projectSettingsTab}
                  </button>
                </Show>
                <span class="gp-tabs__end">
                  <button type="button" class="gp-btn gp-primary" onClick={() => void show("chats", true)}>
                    <i class="ti ti-plus" aria-hidden="true" />
                    {t().newChatPage}
                  </button>
                </span>
              </nav>
            </header>

            <Show when={settings()}>
              {(open) => (
                <div
                  class="gp-body gp-body--settings"
                  onFocusIn={(event) => {
                    if (event.target instanceof HTMLElement) lastField = event.target;
                  }}
                >
                  <ProjectSettingsBody project={project()} draft={open().draft} settings={open().state} />
                </div>
              )}
            </Show>
            <Show
              when={!settings() && view() === "chats"}
              fallback={
                <Show when={!settings()}>
                  <div ref={p.setContextPanel} class="gp-context">
                    <Show when={canWrite()}>
                      <FileDropTarget
                        for={p.contextPanel()}
                        label={p.text("Drop to add to the Project")}
                        onDrop={(files) => void p.uploadFiles(files)}
                      />
                    </Show>
                    {p.contextSections()}
                  </div>
                </Show>
              }
            >
              <div class="gp-split">
                <div class="gp-body">
                  <div class="gp-composer" ref={composer}>
                    {p.props.composer}
                  </div>
                  <section class="gp-sec" aria-label={t().projectChats}>
                    {/* A failed read with no chats to show; with chats, the list says so at its end with its retry. */}
                    <Show when={p.chatItems().length === 0 && p.chats.error()}>
                      <Failed
                        fill
                        title={t().projectChatsFailedTitle}
                        text={p.text("You can {action}.")}
                        retryLabel={p.text("try again")}
                        onRetry={() => void p.chats.refresh()}
                      />
                    </Show>
                    <Show
                      when={p.chatItems().length > 0}
                      fallback={
                        <Show when={!p.chats.error() && !p.chats.loading()}>
                          <Empty
                            fill
                            illustration={<Illustration name="welcome" />}
                            title={t().projectNoChatsTitle}
                            text={t().projectNoChats}
                          />
                        </Show>
                      }
                    >
                      {/* A Project keeps every chat, so the list draws only the rows in view and loads the next page
                          before its end (#5064). */}
                      <div class="gp-chats">
                        <VirtualList
                          items={p.chatItems()}
                          rowKey={(chat) => chat.id}
                          label={t().projectChats}
                          restoreKey={`assistant-project-chats:${project().id}`}
                          rowHeight={CHAT_ROW}
                          paging={p.chats}
                          loadingRow={() => (
                            <div class="gp-r">
                              <span class="gp-r__main">
                                <span class="gp-r__sign">
                                  <Loading.Text width={17} />
                                </span>
                                <span class="gp-main">
                                  <span class="gp-nm">
                                    <Loading.Text width={160} />
                                  </span>
                                </span>
                              </span>
                            </div>
                          )}
                          row={(chat, index) => (
                            <div class="gp-r" data-first={index() === 0 ? "" : undefined}>
                              <Link
                                class="gp-r__main"
                                href={assistantConversationHref("/app/assistant", chat().id)}
                                scroll="manual"
                                onNavigate={(nav) => p.openConversation(chat().id, nav)}
                              >
                                <i class="ti ti-message gp-r__sign" aria-hidden="true" />
                                <span class="gp-main">
                                  <span class="gp-nm">{chat().title}</span>
                                  <Show when={chat().description}>
                                    <span class="gp-meta">{chat().description}</span>
                                  </Show>
                                </span>
                              </Link>
                              <span class="gp-end">
                                <ProjectChatState chat={chat()} />
                                <Format.RelativeTime class="gp-meta gp-tab" value={chat().lastUsedAt} />
                                <Menu
                                  label={t().chatMenu({ title: chat().title })}
                                  items={[
                                    {
                                      label: p.copy().editNamed({ name: chat().title }),
                                      icon: "pencil",
                                      onClick: () => p.editChat(chat()),
                                    },
                                  ]}
                                />
                              </span>
                            </div>
                          )}
                        />
                      </div>
                    </Show>
                  </section>
                </div>

                <aside class="gp-side" aria-label={p.text("Project context")}>
                  <section class="gp-sec" aria-label={t().projectInstructions}>
                    <div class="gp-shead">
                      <h2>{t().projectInstructions}</h2>
                      <Show when={project().permission === "admin"}>
                        <button type="button" class="gp-btn gp-sm gp-act" onClick={p.settings}>
                          <i class="ti ti-pencil" aria-hidden="true" />
                          {t().projectChange}
                        </button>
                      </Show>
                    </div>
                    <Show
                      when={project().instructions.trim()}
                      fallback={
                        <Empty
                          illustration={<Illustration name="welcome" />}
                          title={t().projectNoInstructionsTitle}
                          titleLevel={3}
                          text={project().permission === "admin" ? t().projectNoInstructions : t().projectInstructionsHint}
                          inlineAction={
                            project().permission === "admin" ? { label: t().projectNoInstructionsAdd, onClick: p.settings } : undefined
                          }
                        />
                      }
                    >
                      {(instructions) => <p class="gp-instr">{instructions()}</p>}
                    </Show>
                  </section>
                  <section class="gp-sec" aria-label={t().projectFiles}>
                    <div class="gp-shead">
                      <h2>
                        {t().projectFiles}
                        <Show when={p.contextFiles().length}>
                          <em>{p.contextFiles().length}</em>
                        </Show>
                      </h2>
                      <Show when={canWrite()}>
                        <button
                          type="button"
                          class="gp-btn gp-sm gp-act"
                          aria-label={t().projectAddFiles}
                          onClick={() => void p.addFiles()}
                        >
                          <i class="ti ti-upload" aria-hidden="true" />
                          {t().contextAdd}
                        </button>
                      </Show>
                    </div>
                    <Show
                      when={p.context.data()}
                      fallback={
                        <Show when={p.context.error()} fallback={<Loading rows={3} lines={2} lead="mark" />}>
                          <Failed
                            title={t().projectFilesFailedTitle}
                            titleLevel={3}
                            text={p.text("You can {action}.")}
                            retryLabel={p.text("try again")}
                            onRetry={() => void p.context.refresh()}
                          />
                        </Show>
                      }
                    >
                      <Show
                        when={p.contextFiles().length > 0}
                        fallback={
                          <Empty
                            illustration={<Illustration name="folder" />}
                            title={t().projectNoFilesTitle}
                            titleLevel={3}
                            text={canWrite() ? t().projectNoFiles : t().projectFilesHint}
                            inlineAction={canWrite() ? { label: t().projectNoFilesAdd, onClick: () => void p.addFiles() } : undefined}
                          />
                        }
                      >
                        <ul class="gp-rows">
                          <For each={p.contextFiles().slice(0, SIDE_FILES)}>
                            {(file) => {
                              const sign = fileSign[fileKind(file.mediaType, file.path)];
                              return (
                                <li class="gp-r">
                                  <button
                                    type="button"
                                    class="gp-r__main"
                                    onClick={() => void openAssistantContextFiles(p.contextFiles(), file)}
                                  >
                                    <span class="gp-mark gp-m28" style={{ "--gp-c": sign.colour }} aria-hidden="true">
                                      <i class={`ti ti-${sign.icon}`} />
                                    </span>
                                    <span class="gp-main gp-main--stack">
                                      <span class="gp-nm">{fileName(file.path)}</span>
                                      <span class="gp-meta">{formatFileViewSize(file.size, locale())}</span>
                                    </span>
                                  </button>
                                </li>
                              );
                            }}
                          </For>
                        </ul>
                        <Show when={p.contextFiles().length > SIDE_FILES}>
                          <button type="button" class="gp-more" onClick={() => setView("context")}>
                            {t().projectAllFiles}
                          </button>
                        </Show>
                      </Show>
                    </Show>
                  </section>
                </aside>
              </div>
            </Show>
          </div>
        </Canvas>
        {/* The settings' changes: Cloud's bar at the pane's end saves them and returns to the Project. */}
        <Show when={project().permission !== "read" ? settings() : null}>
          {(open) => <SettingsBar settings={open().form} onSaved={() => settingsOf()?.onDone()} />}
        </Show>
      </Pane>
      {p.lightboxView()}
    </>
  );
}
