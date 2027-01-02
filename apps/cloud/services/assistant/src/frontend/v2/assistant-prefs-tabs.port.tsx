import type {
  AiApprovalPreferenceView,
  AiMemoryKind,
  AiMemoryView,
  AiPeopleModels,
  AiSkill,
  AiSkillSummary,
  AiUserPrefsView,
} from "@k2b/cloud/ai";
import { importOnDemand } from "@k2b/cloud/browser/reload";
import { files as browserFiles } from "@k2b/stdlib/browser";
import { query as solidQuery } from "@k2b/stdlib/solid";
import { LocaleProvider, useLocale } from "@k2b/ui";
import {
  Button,
  Check,
  confirm,
  Dialog,
  Empty,
  Facts,
  Failed,
  Field,
  Illustration,
  Input,
  Loading,
  Menu,
  overlayParent,
  Select,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createResource, createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import { render } from "solid-js/web";
import { assistantApi } from "../../api/client";
import type { AiSkillImport } from "../assistant-skill-files";
import { useAssistantCopy, useAssistantText } from "../ui-copy";
import type { SkillEditorSeed } from "./assistant-skill-editor.port";

/**
 * The tabs of Gustav's settings beside Personalization, on v2: Chat, System prompt, Approvals and API access, each a
 * section with its words on the left as the approved mockup draws Personalization (screen 4, `.sec`). Also the
 * personalization list's state and its dialogs. A port (MOCKUP-PORT standard): the page places each tab in its Canvas.
 * Styles: `styles/prefs.port.css`.
 */

// Kept in sync with the server limits; browser code does not import server-only constants.
const MEMORY_MAX_CHARS = 500;

/** Present only while the operator offers the OpenAI-compatible API. */
export type OpenAiApiAccess = { baseUrl: string; models: AiPeopleModels["options"] };
/** What Gustav's settings page shows first: the person's settings and, when it is on, the OpenAI-compatible API. */
export type AssistantPrefsSeed = {
  prefs: AiUserPrefsView;
  /** `null` while the operator offers no API access; `undefined` when that could not be read. */
  access?: OpenAiApiAccess | null;
  /** The list behind the Skills count, shared by every settings tab. */
  skills?: AiSkillSummary[];
  /** The Skill whose editor the page opens on. */
  skillEditor?: SkillEditorSeed;
};
/** Which Skill's editor to open: a stored one, or a new one (empty or from a file). */
export type AssistantSkillEditorRequest = { skillId?: string; access?: boolean; imported?: AiSkillImport };

/** Reads and writes a Skill's file. Only a person who imports or exports one needs it, so it loads then. */
type SkillFiles = typeof import("../assistant-skill-files");
const loadSkillFiles = () => importOnDemand((): Promise<SkillFiles> => import("../assistant-skill-files"));

/** The tab shows where to connect; keys stay in the profile, so there is one place to review and revoke them. */
export const loadOpenAiApiAccess = async (): Promise<OpenAiApiAccess | null> => {
  const status = await assistantApi.getAiStatus();
  if (!status) throw new Error("API access unavailable");
  if (!status.openaiApi.enabled) return null;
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

/** A read that is on its way or failed (`failed`, the sentence), said in the section's place, with a way to read again. */
const ReadState = (props: { loading: boolean; failed: string | false; onRetry: () => void }) => {
  return (
    <Show when={props.failed} fallback={<Show when={props.loading}>{<Loading rows={3} lead="mark" />}</Show>}>
      {(failed) => <Failed text={failed()} onRetry={() => props.onRetry()} />}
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
  return (
    <div class="gs" data-port="">
      <Section id="gs-composer" title={text("Composer")} description={text("Changes to suggestions take effect immediately.")} wide>
        <ul class="gs-rows">
          <li class="gs-r">
            <span class="gs-main">
              <span class="gs-nm gs-inline">{text("Suggest next message")}</span>
              <span class="gs-meta">{text("Press Tab to accept.")}</span>
            </span>
            <Check
              switch
              labelHidden
              label={text("Suggest next message")}
              checked={props.suggest}
              disabled={saving()}
              onChange={(checked) => void change(checked)}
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
              failed={prompt.error ? text("Could not load the system prompt.") : false}
              onRetry={() => void refetch()}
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
              failed={approvals.error ? text("Could not load remembered approvals.") : false}
              onRetry={() => void refetch()}
            />
          }
        >
          {(items) => (
            <Show
              when={items().length > 0}
              fallback={
                <Empty
                  illustration={<Illustration name="welcome" />}
                  text={text("If you allow an action for good, you can take it back here.")}
                />
              }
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
                        danger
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
          "Apps with an OpenAI-compatible provider, such as a dictation app, need this address, an API key, and a model ID. At this address they get the models only: no chats, files, or personalization.",
        )}
        wide
      >
        <Facts
          items={[
            { label: text("Base URL"), value: props.access.baseUrl, mono: true, copy: props.access.baseUrl },
            {
              label: text("API key"),
              value: text("From one of your service accounts"),
              hint: text(
                "The access “Everything you may do” works at once, but this key opens more than the models. Any other service account first needs permission to use your AI models.",
              ),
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
            <Empty
              illustration={<Illustration name="lock" />}
              text={text("An administrator has to give you access to an AI model first.")}
            />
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
  onOpenEditor: (request: AssistantSkillEditorRequest) => void;
  list: readonly AiSkillSummary[] | undefined;
  filtered: readonly AiSkillSummary[];
  query: string;
  setQuery: (value: string) => void;
  loading: boolean;
  failed: boolean;
  reload: () => void;
}) {
  const text = useAssistantText();
  const copy = useAssistantCopy();
  const toast = useToast();
  /** The search field: it has the focus again after "clear the search", which leaves with its state. */
  let searchField: HTMLInputElement | HTMLTextAreaElement | undefined;
  const [busyId, setBusyId] = createSignal<string | null>(null);
  const [importing, setImporting] = createSignal(false);
  const busy = () => busyId() !== null || importing();
  // An editor, another tab and a chat all take the list's place.
  let left = false;
  onCleanup(() => {
    left = true;
  });
  const fail = (words: string, retry: () => unknown) => toast(words, { status: "bad", retry });
  let addPlace: HTMLDivElement | undefined;
  /** The button that adds a Skill gives way to one that says the import is under way; the focus stays there. */
  const showImport = (value: boolean) => {
    const focused = addPlace?.contains(document.activeElement);
    setImporting(value);
    if (focused) addPlace?.querySelector("button")?.focus();
  };
  /** Opens the editor on a file's Skill, unless the person went on meanwhile: what they do now is never replaced. */
  const importSkill = async () => {
    let file: File;
    try {
      file = await browserFiles.showFileDialog({ accept: ".md,.zip,text/markdown,application/zip" });
    } catch {
      return; // the person closed the file picker
    }
    showImport(true);
    try {
      const files = await loadSkillFiles();
      const imported = await files?.readAiSkillImport(file);
      if (!imported) return;
      if (left) toast(text("Skill not imported because you left the list. Import the file again."));
      else props.onOpenEditor({ imported });
    } catch (error) {
      // The file itself is wrong (no SKILL.md, broken Markdown, too large): its reason, and no retry, which could not help.
      toast(error instanceof Error && error.message ? error.message : text("Failed to import skill"), { status: "bad" });
    } finally {
      showImport(false);
    }
  };
  /** Runs a deed on a Skill; a change reads the list again after it, and a failed read says so in the list's place. */
  const deed = async (skill: AiSkillSummary, run: () => Promise<unknown>, done: string | null, failed: string, rereads: boolean) => {
    if (busy()) return;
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
    if (rereads) props.reload();
  };
  const download = (skill: AiSkillSummary, save: (files: SkillFiles, detail: AiSkill) => void | Promise<void>) =>
    deed(
      skill,
      async () => {
        const files = await loadSkillFiles();
        if (files) await save(files, await assistantApi.getSkill(skill.id));
      },
      null,
      text("Failed to load skill"),
      false,
    );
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
          <h2 id="gs-skills">{text("Skills")}</h2>
        </div>
        <div class="gs-fields gs-wide">
          <Show when={(props.list?.length ?? 0) > SKILL_SEARCH_FROM || props.query.trim()}>
            <Input
              ref={(element) => (searchField = element)}
              type="search"
              icon="search"
              label={text("Search skills")}
              placeholder={text("Search skills")}
              value={props.query}
              onInput={props.setQuery}
            />
          </Show>
          <Show
            when={props.list}
            fallback={
              <ReadState
                loading={props.loading}
                failed={props.failed ? text("Could not load the skills.") : false}
                onRetry={props.reload}
              />
            }
          >
            <Show
              when={props.filtered.length > 0}
              fallback={
                <Empty
                  illustration={<Illustration name={props.query.trim() ? "search" : "welcome"} />}
                  text={
                    props.query.trim() ? copy().noMatches({ query: props.query.trim() }) : text("You can {action} to teach Gustav a task.")
                  }
                  inlineAction={
                    props.query.trim()
                      ? {
                          label: text("clear the search"),
                          onClick: () => {
                            props.setQuery("");
                            searchField?.focus();
                          },
                        }
                      : { label: text("create a skill"), onClick: () => props.onOpenEditor({}) }
                  }
                />
              }
            >
              <ul class="gs-rows" aria-busy={busy() || props.loading}>
                <For each={props.filtered}>
                  {(skill) => (
                    <li class="gs-r" data-virtual-key={skill.id}>
                      <span class="gs-mark" aria-hidden="true">
                        <i class={skill.source?.appIcon ?? `ti ti-${skill.icon ?? "sparkles"}`} />
                      </span>
                      <span class="gs-main gs-main--line">
                        <button
                          type="button"
                          class="gs-nm gs-open"
                          data-skill-id={skill.id}
                          title={skill.name}
                          onClick={() => props.onOpenEditor({ skillId: skill.id })}
                        >
                          {skill.name}
                        </button>
                        <span class="gs-meta" title={meta(skill)}>
                          {meta(skill)}
                        </span>
                      </span>
                      <Menu
                        label={`${text("Actions for")} ${skill.name}`}
                        disabled={busy()}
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
                          {
                            label: text("Export ZIP"),
                            icon: "download",
                            onClick: () => download(skill, (files, detail) => files.downloadAiSkillZip(detail)),
                          },
                          ...(skill.referenceCount === 0
                            ? [
                                {
                                  label: text("Download SKILL.md"),
                                  icon: "file-type-md",
                                  onClick: () => download(skill, (files, detail) => files.downloadAiSkillMarkdown(detail)),
                                },
                              ]
                            : []),
                          ...(skill.permission === "admin"
                            ? [
                                "separator" as const,
                                {
                                  label: text("Manage access"),
                                  icon: "users",
                                  onClick: () => props.onOpenEditor({ skillId: skill.id, access: true }),
                                },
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
          <div ref={addPlace}>
            <Show
              when={!importing()}
              fallback={
                <Button icon="upload" busy>
                  {text("Import skill")}
                </Button>
              }
            >
              <Menu
                variant="secondary"
                icon="plus"
                label={text("Add skill")}
                disabled={busy()}
                items={[
                  { label: text("Create skill"), icon: "plus", onClick: () => props.onOpenEditor({}) },
                  { label: text("Import skill"), icon: "upload", onClick: () => void importSkill() },
                ]}
              >
                {text("Add")}
              </Menu>
            </Show>
          </div>
        </div>
      </section>
    </div>
  );
}

type EditableMemoryKind = Exclude<AiMemoryKind, "workflow">;
type MemoryDraft = { kind: EditableMemoryKind; content: string };

/** A personalization entry to add (with its kind) or to change (its words), as a v2 dialog. */
const openMemoryDialog = (locale: string, memory?: AiMemoryView): Promise<MemoryDraft | undefined> =>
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

function MemoryDialog(props: { memory?: AiMemoryView; close: (value?: MemoryDraft) => void }) {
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

/** Memories a screen holds before the list gets its search. */
const MEMORY_SEARCH_FROM = 10;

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
  const limit = 50;
  let loadsNext = false;
  const memories = solidQuery.createInfinite<string, { q: string; rows: AiMemoryView[]; next?: number }, number>({
    source: () => query().trim(),
    loadPage: async (q, { cursor = 0, abortSignal, cause }) => {
      loadsNext = cause.type === "load-more";
      const rows = await assistantApi.listMemories({ q: q || undefined, limit, offset: cursor, signal: abortSignal });
      return { q, rows, next: rows.length === limit ? cursor + limit : undefined };
    },
    getNextCursor: (page) => page.next,
  });
  const refetch = memories.refresh;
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
  // Keep the previous rows while the next search is in flight, then replace them together. A failed search or re-read
  // has no rows to show: the previous ones answer another question.
  const items = createMemo<AiMemoryView[] | undefined>((previous) => {
    const pages = memories.pages();
    if (memories.error() && !loadsNext) return undefined;
    if (!pages.length) return previous;
    return [...new Map(pages.flatMap((page) => page.rows).map((row) => [row.id, row])).values()];
  });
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
  const editMemory = async (memory: AiMemoryView) => {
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
  const togglePinned = (memory: AiMemoryView) =>
    change(
      memory.id,
      () => assistantApi.updateMemory(memory.id, { priority: memory.priority === "pinned" ? "normal" : "pinned" }),
      text(memory.priority === "pinned" ? "Personalization unpinned" : "Personalization pinned"),
      text("Failed to update personalization"),
    );
  const removeMemory = async (memory: AiMemoryView) => {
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
  /** The list's own paging: only a failed next page is its error; a failed read of the whole list takes its place. */
  const paging = {
    hasMore: memories.hasMore,
    loadingMore: memories.loadingMore,
    loadMore: memories.loadMore,
    error: () => {
      const error = memories.error();
      return loadsNext ? error : null;
    },
  };
  /** The search shows where the list is longer than a screen, and it stays while a search or its clearing loads. */
  const searchable = createMemo<boolean>((before) => {
    if (query().trim()) return true;
    // Only the whole list decides: right after clearing, the rows still answer the search, or it failed.
    const first = memories.pages()[0];
    return first && !first.q ? first.rows.length > MEMORY_SEARCH_FROM : before;
  }, false);
  return { query, setQuery, searchable, memories, paging, items, refetch, busyId, busy, addMemory, editMemory, togglePinned, removeMemory };
};
