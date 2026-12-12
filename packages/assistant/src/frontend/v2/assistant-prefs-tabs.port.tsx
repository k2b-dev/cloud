import { openAccessDialog } from "@k2b/cloud/access/v2";
import type { AiApprovalPreferenceView, AiMemory, AiMemoryKind, AiPeopleModels, AiSkill, AiSkillSummary, AiUserPrefs } from "@k2b/cloud/ai";
import { files as browserFiles } from "@k2b/stdlib/browser";
import { LocaleProvider, useLocale } from "@k2b/ui";
import { Button, confirm, Dialog, Facts, Field, Input, Menu, overlayParent, Select, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createResource, createSignal, For, type JSX, on, Show } from "solid-js";
import { render } from "solid-js/web";
import { assistantApi } from "../../api/client";
import { type AiSkillImport, downloadAiSkillMarkdown, downloadAiSkillZip, readAiSkillImport } from "../assistant-skill-files";
import { SkillProjectsSection } from "../SkillProjectsSection";
import { useAssistantCopy, useAssistantText } from "../ui-copy";
import type { SkillEditorSeed } from "./assistant-skill-editor.port";

/**
 * The tabs of Gustav's settings beside Personalization, on v2: Chat, System prompt, Approvals and API access, each a
 * section with its words on the left as the approved mockup draws Personalization (screen 4, `.sec`). Also the
 * personalization list's state and its dialogs. A port (MOCKUP-PORT standard): the page places each tab in its Canvas.
 * Styles: `styles/project.port.css` (`.gs-*`) and `styles/prefs.port.css`.
 */

// Kept in sync with the server limits; browser code does not import server-only constants.
const MEMORY_MAX_CHARS = 500;

/** Present only while the operator offers the OpenAI-compatible API. */
export type OpenAiApiAccess = { baseUrl: string; models: AiPeopleModels["options"] };
/** What Gustav's settings page shows first: the person's settings and, when it is on, the OpenAI-compatible API. */
export type AssistantPrefsSeed = {
  prefs: AiUserPrefs;
  access: OpenAiApiAccess | null;
  /** The Skills tab's list, read with the page when it opens on that tab. */
  skills?: AiSkillSummary[];
  /** The Skill whose editor the page opens on. */
  skillEditor?: SkillEditorSeed;
};
/** Which Skill's editor to open: a stored one, or a new one (empty or from a file). */
export type AssistantSkillEditorRequest = { skillId?: string; imported?: AiSkillImport };

/** The tab shows where to connect; keys stay in the profile, so there is one place to review and revoke them. */
export const loadOpenAiApiAccess = async (): Promise<OpenAiApiAccess | null> => {
  const status = await assistantApi.getAiStatus();
  if (!status?.openaiApi.enabled) return null;
  return { baseUrl: `${globalThis.location.origin}/api/ai/openai/v1`, models: status.options };
};

/** One section of a tab: its title and words on the left, its content beside them. */
const Section = (props: { id: string; title: string; description?: string; wide?: boolean; children: JSX.Element }) => (
  <section class="gs-sec" aria-labelledby={props.id}>
    <div class="gs-shead">
      <h2 id={props.id}>{props.title}</h2>
      <Show when={props.description}>
        <p class="gs-desc">{props.description}</p>
      </Show>
    </div>
    <div class={props.wide ? "gs-fields gs-wide" : "gs-fields"}>{props.children}</div>
  </section>
);

/** A read that is on its way or failed, said in the section's place, with a way to read again. */
const ReadState = (props: { loading: boolean; failed: string | false; onRetry: () => void; loadingText: string }) => {
  const text = useAssistantText();
  return (
    <Show when={props.failed} fallback={<Show when={props.loading}>{<p class="gs-none">{props.loadingText}</p>}</Show>}>
      <p class="gs-none" role="alert">
        {props.failed}{" "}
        <button type="button" class="gs-link" onClick={() => props.onRetry()}>
          {text("Retry")}
        </button>
      </p>
    </Show>
  );
};

/**
 * Chat helpers that apply at once, as a switch does; a failed save turns the switch back and says so. The page owns
 * the choice, so leaving the tab and coming back shows what was saved.
 */
export function ChatTab(props: { suggest: boolean; onSuggestChange: (next: boolean) => void }) {
  const text = useAssistantText();
  const toast = useToast();
  const [saving, setSaving] = createSignal(false);
  const change = async (next: boolean) => {
    props.onSuggestChange(next);
    setSaving(true);
    try {
      await assistantApi.updatePrefs({ suggestNextMessage: next });
    } catch {
      props.onSuggestChange(!next);
      toast(text("Failed to save AI preferences"), { status: "bad" });
    } finally {
      setSaving(false);
    }
  };
  const hint = () =>
    text(
      "After an answer, the empty field shows what you might write next. Tab takes it over; nothing is sent. It costs hardly any budget.",
    );
  return (
    <div class="gs" data-port="">
      <Section id="gs-composer" title={text("Composer")} description={text("How the composer helps you write your next message.")} wide>
        <ul class="gs-rows">
          <li class="gs-r">
            <span class="gs-main">
              <span class="gs-nm gs-inline">{text("Suggest next message")}</span>
              <span class="gs-meta">{hint()}</span>
            </span>
            <button
              type="button"
              role="switch"
              class="gs-toggle"
              aria-checked={props.suggest}
              aria-label={text("Suggest next message")}
              disabled={saving()}
              onClick={() => void change(!props.suggest)}
            />
          </li>
        </ul>
      </Section>
    </div>
  );
}

/** The complete instructions a new chat starts with, to read. */
export function SystemPromptTab() {
  const text = useAssistantText();
  const [prompt, { refetch }] = createResource(() => assistantApi.getSystemPromptPreview());
  return (
    <div class="gs" data-port="">
      <Section
        id="gs-prompt"
        title={text("Effective instructions")}
        description={text(
          "The complete prompt for a new chat with the current model, enabled Skills, personalization, and organization rules.",
        )}
        wide
      >
        <Show
          when={!prompt.error && prompt()?.prompt}
          fallback={
            <ReadState
              loading={prompt.loading}
              failed={prompt.error ? text("Could not load system prompt") : false}
              onRetry={() => void refetch()}
              loadingText={text("Loading system prompt")}
            />
          }
        >
          {(value) => (
            <pre class="gs-pre" role="region" tabindex="0" aria-labelledby="gs-prompt">
              {value()}
            </pre>
          )}
        </Show>
      </Section>
    </div>
  );
}

/** What Gustav may do without asking again; revoking one applies at once. */
export function ApprovalsTab() {
  const text = useAssistantText();
  const copy = useAssistantCopy();
  const toast = useToast();
  const [approvals, { refetch }] = createResource(() => assistantApi.listApprovalPreferences());
  const [revokingId, setRevokingId] = createSignal<string | null>(null);
  const revoke = async (approval: AiApprovalPreferenceView) => {
    if (revokingId()) return;
    setRevokingId(approval.id);
    try {
      await assistantApi.revokeApprovalPreference(approval.id);
    } catch {
      setRevokingId(null);
      toast(text("Failed to revoke approval"), { status: "bad", retry: () => revoke(approval) });
      return;
    }
    toast(copy().approvalAgain({ title: approval.title }), { status: "ok" });
    // The revoke is done: a failed read again says so in the list's place, whose retry only reads.
    await Promise.resolve(refetch()).catch(() => undefined);
    setRevokingId(null);
  };
  return (
    <div class="gs" data-port="">
      <Section
        id="gs-approvals"
        title={text("Remembered approvals")}
        description={text("Actions listed here can run without asking again. Revoking a decision applies immediately.")}
        wide
      >
        <Show
          when={!approvals.error && (approvals.state === "ready" || approvals.state === "refreshing") ? approvals() : undefined}
          fallback={
            <ReadState
              loading={approvals.loading}
              failed={approvals.error ? text("Could not load remembered approvals") : false}
              onRetry={() => void refetch()}
              loadingText={text("Loading remembered approvals")}
            />
          }
        >
          {(items) => (
            <Show
              when={items().length > 0}
              fallback={<p class="gs-none">{text("No remembered approvals. Actions will ask before they run.")}</p>}
            >
              <ul class="gs-rows" aria-busy={Boolean(revokingId())}>
                <For each={items()}>
                  {(approval) => (
                    <li class="gs-r">
                      <span class="gs-mark" aria-hidden="true">
                        <i class={approval.website ? "ti ti-world" : (approval.app?.icon ?? "ti ti-tool")} />
                      </span>
                      <span class="gs-main gs-main--line">
                        <span class="gs-nm" title={approval.title}>
                          {approval.title}
                        </span>
                        <span class="gs-meta">
                          {approval.website ? text("Website approval") : (approval.app?.name ?? text("Cloud AI tool"))}
                        </span>
                      </span>
                      <Button
                        variant="ghost"
                        icon="shield-x"
                        label={copy().revokeApprovalFor({ title: approval.title })}
                        busy={revokingId() === approval.id}
                        disabled={revokingId() !== null && revokingId() !== approval.id}
                        onClick={() => void revoke(approval)}
                      />
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          )}
        </Show>
      </Section>
    </div>
  );
}

/** Where other apps connect to Gustav's models, and which model IDs they may name. */
export function ApiAccessTab(props: { access: OpenAiApiAccess }) {
  const text = useAssistantText();
  return (
    <div class="gs" data-port="">
      <Section
        id="gs-connection"
        title={text("Connection")}
        description={text(
          "Apps with an OpenAI-compatible provider, such as a dictation app, need this address, an API key, and a model ID. They get the models only: no chats, files, or personalization.",
        )}
        wide
      >
        <Facts
          items={[
            { label: text("Base URL"), value: props.access.baseUrl, mono: true, copy: props.access.baseUrl },
            {
              label: text("API key"),
              value: <a href="/me/security">{text("Create API key")}</a>,
              hint: text("In your profile, create a key with the access “AI models only”."),
            },
          ]}
        />
      </Section>
      <Section
        id="gs-models"
        title={text("Models")}
        description={text("Use one of these model IDs. Requests count toward your Gustav usage limits.")}
        wide
      >
        <Show
          when={props.access.models.length > 0}
          fallback={
            <p class="gs-none">{text("No AI model is available to you. An administrator can grant model access in the AI settings.")}</p>
          }
        >
          <Facts items={props.access.models.map((model) => ({ label: model.label, value: model.id, mono: true, copy: model.id }))} />
        </Show>
      </Section>
    </div>
  );
}

/** The same words, whatever their case or Unicode form: NFC, lower case without a locale, so it reads the same everywhere. */
export const sameWords = (left: string, right: string) =>
  left.trim().normalize("NFC").toLowerCase() === right.trim().normalize("NFC").toLowerCase();

/** Skills a screen holds before the list gets its search. */
const SKILL_SEARCH_FROM = 10;

/**
 * The person's Skills: each a row with its description, where it comes from and whether it waits to be chosen or is
 * off, its deeds in a menu; adding is one press (write one or import a file). A failed deed says so as a toast that
 * offers to try again; a deed that went through is never offered again.
 */
export function SkillsTab(props: {
  refreshKey: number;
  onOpenEditor: (request: AssistantSkillEditorRequest) => void;
  /** The list the server read for this page, so its first picture shows it without a loader. */
  initial?: readonly AiSkillSummary[];
}) {
  const text = useAssistantText();
  const copy = useAssistantCopy();
  const toast = useToast();
  const [query, setQuery] = createSignal("");
  const [busyId, setBusyId] = createSignal<string | null>(null);
  // Each read is one number; `false` while the server's list stands, so the first picture reads nothing and shows no
  // loader. A changed Skill elsewhere (`refreshKey`) and each deed read again.
  // The seed is read once: the page hands it to the first tab only.
  const seed = props.initial;
  const [reads, setReads] = createSignal<number | false>(seed ? false : 0);
  const reload = () => setReads((count) => (count === false ? 0 : count) + 1);
  createEffect(on(() => props.refreshKey, reload, { defer: true }));
  const [skills] = createResource(reads, () => assistantApi.listSkills());
  // A resource in error throws when read: every read asks for the error first. While a read runs, the last list stays.
  const list = () => (reads() === false ? seed : skills.error ? undefined : (skills.latest ?? seed));
  const filtered = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return (list() ?? []).filter((skill) => !needle || skill.name.includes(needle) || skill.description.toLowerCase().includes(needle));
  });
  const fail = (words: string, retry: () => unknown) => toast(words, { status: "bad", retry });
  const importSkill = async () => {
    let file: File;
    try {
      file = await browserFiles.showFileDialog({ accept: ".md,.zip,text/markdown,application/zip" });
    } catch {
      return; // the person closed the file picker
    }
    try {
      props.onOpenEditor({ imported: await readAiSkillImport(file) });
    } catch (error) {
      // The file itself is wrong (no SKILL.md, broken Markdown, too large): its reason, and no retry, which could not help.
      toast(error instanceof Error && error.message ? error.message : text("Failed to import skill"), { status: "bad" });
    }
  };
  /** Runs a deed on a Skill; a change reads the list again after it, and a failed read says so in the list's place. */
  const deed = async (skill: AiSkillSummary, run: () => Promise<unknown>, done: string | null, failed: string, rereads: boolean) => {
    if (busyId()) return;
    setBusyId(skill.id);
    try {
      await run();
    } catch {
      setBusyId(null);
      fail(failed, () => deed(skill, run, done, failed, rereads));
      return;
    }
    if (done) toast(done, { status: "ok" });
    setBusyId(null);
    if (rereads) reload();
  };
  const download = (skill: AiSkillSummary, save: (detail: AiSkill) => void | Promise<void>) =>
    deed(skill, async () => save(await assistantApi.getSkill(skill.id)), null, text("Failed to load skill"), false);
  const remove = async (skill: AiSkillSummary) => {
    const agreed = await confirm({ title: copy().deleteNamed({ name: skill.name }), confirm: text("Delete"), danger: true });
    if (agreed) await deed(skill, () => assistantApi.deleteSkill(skill.id), text("Skill deleted"), text("Failed to delete skill"), true);
  };
  const setEnabled = (skill: AiSkillSummary, enabled: boolean) =>
    deed(
      skill,
      () => assistantApi.setSkillEnabled(skill.id, enabled),
      text(enabled ? "Skill enabled for you" : "Skill disabled for you"),
      text("Failed to update skill preference"),
      true,
    );
  const access = async (skill: AiSkillSummary) => {
    let loaded: Awaited<ReturnType<typeof readAccess>>;
    try {
      loaded = await readAccess(skill);
    } catch {
      fail(text("Failed to load skill access"), () => access(skill));
      return;
    }
    // Changes are collected in the access dialog and saved together.
    await openAccessDialog({
      target: { type: "core.ai.skill", id: skill.id },
      resourceName: skill.name,
      subtitle: text("Skill · Assistant"),
      initialEntries: loaded.entries,
      allowPublic: false,
      grantAccess: (principal, permission) => assistantApi.grantSkillAccess(skill.id, principal, permission),
      updateAccess: (accessId, permission) => assistantApi.updateSkillAccess(skill.id, accessId, permission),
      revokeAccess: (accessId) => assistantApi.revokeSkillAccess(skill.id, accessId),
      // The projects that pass the Skill on stand as the dialog's own read-only section.
      get extraSections() {
        return (
          <Show when={loaded.projects.length}>
            <SkillProjectsSection
              projects={loaded.projects}
              title={text("Access through projects")}
              summary={text("Members of these projects can read and use this Skill. Editing permissions stay unchanged.")}
              unnamed={text("Project without access to its details")}
            />
          </Show>
        );
      },
    });
  };
  const meta = (skill: AiSkillSummary) =>
    [
      // A description that only repeats the name says nothing new.
      sameWords(skill.description, skill.name) ? "" : skill.description,
      skill.referenceCount ? copy().referenceCount({ count: skill.referenceCount }) : "",
      skill.source ? copy().fromApp({ app: skill.source.appName }) : "",
      skill.manualOnly ? text("Only when selected") : "",
      skill.enabled ? "" : text("Disabled"),
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <div class="gs" data-port="">
      <section class="gs-sec" aria-labelledby="gs-skills">
        <div class="gs-shead">
          <h2 id="gs-skills">
            {text("Skills")}
            <Show when={list()?.length}>{(count) => <em>{count()}</em>}</Show>
          </h2>
          <p class="gs-desc">
            {text(
              "Each Skill combines reusable instructions with optional extra information. Shared Skills start enabled for you; turn off any you don't want Gustav to use.",
            )}
          </p>
        </div>
        <div class="gs-fields gs-wide">
          <Show when={(list()?.length ?? 0) > SKILL_SEARCH_FROM || query().trim()}>
            <label class="gs-search">
              <i class="ti ti-search" aria-hidden="true" />
              <input
                type="search"
                aria-label={text("Search skills")}
                placeholder={text("Search skills")}
                value={query()}
                onInput={(event) => setQuery(event.currentTarget.value)}
              />
            </label>
          </Show>
          <Show
            when={list()}
            fallback={
              <ReadState
                loading={skills.loading}
                failed={skills.error ? text("Could not load skills") : false}
                onRetry={reload}
                loadingText={text("Loading skills")}
              />
            }
          >
            <Show
              when={filtered().length > 0}
              fallback={
                <p class="gs-none">
                  {text(
                    query().trim() ? "No matching skills. Try a different search." : "No skills yet. Create or import one to get started.",
                  )}
                </p>
              }
            >
              <ul class="gs-rows" aria-busy={Boolean(busyId()) || skills.loading}>
                <For each={filtered()}>
                  {(skill) => (
                    <li class="gs-r">
                      <span class="gs-mark" aria-hidden="true">
                        <i class="ti ti-sparkles" />
                      </span>
                      <span class="gs-main gs-main--line">
                        <button type="button" class="gs-nm gs-open" onClick={() => props.onOpenEditor({ skillId: skill.id })}>
                          {skill.name}
                        </button>
                        <span class="gs-meta" title={meta(skill)}>
                          {meta(skill)}
                        </span>
                      </span>
                      <Menu
                        label={`${text("Actions for")} ${skill.name}`}
                        disabled={busyId() !== null}
                        items={[
                          {
                            label: text(skill.permission === "read" ? "View" : "Edit"),
                            icon: skill.permission === "read" ? "eye" : "pencil",
                            onClick: () => props.onOpenEditor({ skillId: skill.id }),
                          },
                          {
                            label: text(skill.enabled ? "Disable" : "Enable"),
                            icon: skill.enabled ? "player-pause" : "player-play",
                            onClick: () => void setEnabled(skill, !skill.enabled),
                          },
                          { label: text("Export ZIP"), icon: "download", onClick: () => void download(skill, downloadAiSkillZip) },
                          ...(skill.referenceCount === 0
                            ? [
                                {
                                  label: text("Download SKILL.md"),
                                  icon: "file-type-md",
                                  onClick: () => void download(skill, downloadAiSkillMarkdown),
                                },
                              ]
                            : []),
                          ...(skill.permission === "admin"
                            ? [
                                "separator" as const,
                                { label: text("Manage access"), icon: "users", onClick: () => void access(skill) },
                                { label: text("Delete"), icon: "trash", danger: true, onClick: () => void remove(skill) },
                              ]
                            : []),
                        ]}
                      />
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </Show>
          <div>
            <Menu
              variant="secondary"
              icon="plus"
              label={text("Add skill")}
              disabled={busyId() !== null}
              items={[
                { label: text("Create skill"), icon: "plus", onClick: () => props.onOpenEditor({}) },
                { label: text("Import skill"), icon: "upload", onClick: () => void importSkill() },
              ]}
            >
              {text("Add")}
            </Menu>
          </div>
        </div>
      </section>
    </div>
  );
}

const readAccess = async (skill: AiSkillSummary) => {
  const [entries, projects] = await Promise.all([assistantApi.listSkillAccess(skill.id), assistantApi.linkedSkillProjects(skill.id)]);
  return { entries, projects };
};

type EditableMemoryKind = Exclude<AiMemoryKind, "workflow">;
type MemoryDraft = { kind: EditableMemoryKind; content: string };

/** A personalization entry to add (with its kind) or to change (its words), as a v2 dialog. */
const openMemoryDialog = (locale: string, memory?: AiMemory): Promise<MemoryDraft | undefined> =>
  new Promise((resolve) => {
    const host = document.createElement("div");
    host.className = "k2-ui";
    host.style.display = "contents";
    overlayParent().append(host);
    let stop = () => {};
    const close = (value?: MemoryDraft) => {
      stop();
      host.remove();
      resolve(value);
    };
    stop = render(
      (): JSX.Element => (
        <LocaleProvider locale={locale}>
          <MemoryDialog memory={memory} close={close} />
        </LocaleProvider>
      ),
      host,
    );
  });

function MemoryDialog(props: { memory?: AiMemory; close: (value?: MemoryDraft) => void }) {
  const text = useAssistantText();
  const [kind, setKind] = createSignal<EditableMemoryKind>(props.memory?.kind === "preference" ? "preference" : "fact");
  const [content, setContent] = createSignal(props.memory?.content ?? "");
  const done = () => {
    const value = content().trim();
    if (!value || value === props.memory?.content) return;
    props.close({ kind: kind(), content: value });
  };
  return (
    <Dialog
      title={text(props.memory ? "Edit personalization" : "Add personalization")}
      open
      onOpenChange={(open) => !open && props.close()}
      foot={
        <>
          <Button onClick={() => props.close()}>{text("Cancel")}</Button>
          <Button variant="primary" disabled={!content().trim() || content().trim() === props.memory?.content} onClick={done}>
            {text(props.memory ? "Save" : "Add personalization")}
          </Button>
        </>
      }
    >
      <Show when={!props.memory}>
        <Field label={text("Type")}>
          <Select
            options={[
              { value: "fact", label: text("Fact") },
              { value: "preference", label: text("Preference") },
            ]}
            value={kind()}
            onChange={(value) => setKind(value === "preference" ? "preference" : "fact")}
          />
        </Field>
      </Show>
      <Field
        label={text("Personalization")}
        hint={props.memory ? undefined : text("Add a durable fact about you or a preference for future answers. New entries start pinned.")}
      >
        <Input
          multiline
          rows={6}
          value={content()}
          maxLength={MEMORY_MAX_CHARS}
          placeholder={text("Prefers concise answers in German.")}
          autofocus
          onInput={setContent}
        />
      </Field>
    </Dialog>
  );
}

/**
 * Gustav's saved personalization for the settings page: the list with its search, and adding, editing, pinning and
 * deleting an entry, each asking in a v2 dialog and saying a failure as a toast that offers to try again.
 */
export const createPersonalization = () => {
  const text = useAssistantText();
  const copy = useAssistantCopy();
  const locale = useLocale();
  const toast = useToast();
  const [query, setQuery] = createSignal("");
  const [memories, { refetch }] = createResource(query, (q) => assistantApi.listMemories({ q: q.trim() || undefined, limit: 50 }));
  const [busyId, setBusyId] = createSignal<string | null>(null);
  const busy = () => Boolean(busyId());
  /**
   * Runs one change of the list, then reads it again. A failed change says so and offers to run it again; a change that
   * is done is never offered again: a failed read after it says so in the list's place, whose retry only reads.
   */
  const change = async (id: string, run: () => Promise<unknown>, saved: string, failed: string): Promise<void> => {
    setBusyId(id);
    try {
      await run();
    } catch {
      setBusyId(null);
      toast(failed, { status: "bad", retry: () => change(id, run, saved, failed) });
      return;
    }
    toast(saved, { status: "ok" });
    await Promise.resolve(refetch()).catch(() => undefined);
    setBusyId(null);
  };
  /** The list as read, or nothing while it loads or after a failed read (a resource in error throws when read). */
  const items = () => (memories.error ? undefined : memories());
  const addMemory = async () => {
    if (busyId()) return;
    const value = await openMemoryDialog(locale());
    if (!value || busyId()) return;
    await change(
      "new",
      () => assistantApi.createMemory({ ...value, priority: "pinned" }),
      text("Personalization added"),
      text("Failed to add personalization"),
    );
  };
  const editMemory = async (memory: AiMemory) => {
    if (busyId()) return;
    const value = await openMemoryDialog(locale(), memory);
    if (!value || busyId()) return;
    await change(
      memory.id,
      () => assistantApi.updateMemory(memory.id, { content: value.content }),
      text("Personalization updated"),
      text("Failed to update personalization"),
    );
  };
  const togglePinned = (memory: AiMemory) =>
    change(
      memory.id,
      () => assistantApi.updateMemory(memory.id, { priority: memory.priority === "pinned" ? "normal" : "pinned" }),
      text(memory.priority === "pinned" ? "Personalization unpinned" : "Personalization pinned"),
      text("Failed to update personalization"),
    );
  const removeMemory = async (memory: AiMemory) => {
    const agreed = await confirm({
      title: copy().deleteNamed({ name: memory.content }),
      confirm: text("Delete personalization"),
      danger: true,
    });
    if (!agreed) return;
    await change(
      memory.id,
      () => assistantApi.deleteMemory(memory.id),
      text("Personalization deleted"),
      text("Failed to delete personalization"),
    );
  };
  return { query, setQuery, memories, items, refetch, busyId, busy, addMemory, editMemory, togglePinned, removeMemory };
};
