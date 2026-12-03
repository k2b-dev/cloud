import type { AiApprovalPreferenceView, AiMemory, AiMemoryKind, AiPeopleModels, AiUserPrefs } from "@k2b/cloud/ai";
import { coreClient } from "@k2b/cloud/clients/core";
import { LocaleProvider, useLocale } from "@k2b/ui";
import { Button, confirm, Dialog, Facts, Field, Input, overlayParent, Select, useToast } from "@k2b/ui/v2";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { assistantApi } from "../../api/client";
import { useAssistantCopy, useAssistantText } from "../ui-copy";

/**
 * The tabs of Gustav's settings beside Personalization, on v2: Chat, System prompt, Approvals and API access, each a
 * section with its words on the left as the approved mockup draws Personalization (screen 4, `.sec`). Also the
 * personalization list's state and its dialogs. Styles: `styles/project.port.css` (`.gs-*`) and `styles/prefs.port.css`.
 */

// Kept in sync with the server limits; browser code does not import server-only constants.
const MEMORY_MAX_CHARS = 500;

/** Present only while the operator offers the OpenAI-compatible API. */
export type OpenAiApiAccess = { baseUrl: string; models: AiPeopleModels["options"] };
/** What Gustav's settings page shows first: the person's settings and, when it is on, the OpenAI-compatible API. */
export type AssistantPrefsSeed = { prefs: AiUserPrefs; access: OpenAiApiAccess | null };

const failureOf = async (response: Pick<Response, "json">, fallback: string) => {
  const body: unknown = await response.json().catch(() => null);
  const message: unknown = body && typeof body === "object" ? Reflect.get(body, "message") : null;
  return new Error(typeof message === "string" ? message : fallback);
};

/** The tab shows where to connect; keys stay in the profile, so there is one place to review and revoke them. */
export const loadOpenAiApiAccess = async (): Promise<OpenAiApiAccess | null> => {
  const response = await coreClient.ai.status.$get();
  if (!response.ok) return null;
  const status = await response.json();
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
    <div class="gs">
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
    <div class="gs">
      <Section
        id="gs-prompt"
        title={text("Effective instructions")}
        description={text(
          "The complete prompt for a new chat with the current model, enabled Skills, personalization, and organization rules.",
        )}
        wide
      >
        <Show
          when={prompt()?.prompt}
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

const loadApprovalPreferences = async (): Promise<AiApprovalPreferenceView[]> => {
  const response = await coreClient.ai["approval-preferences"].$get({ query: {} });
  if (!response.ok) throw await failureOf(response, "Failed to load remembered approvals");
  return (await response.json()).approvals;
};

/** What Gustav may do without asking again; revoking one applies at once. */
export function ApprovalsTab() {
  const text = useAssistantText();
  const copy = useAssistantCopy();
  const toast = useToast();
  const [approvals, { refetch }] = createResource(loadApprovalPreferences);
  const [revokingId, setRevokingId] = createSignal<string | null>(null);
  const revoke = async (approval: AiApprovalPreferenceView) => {
    if (revokingId()) return;
    setRevokingId(approval.id);
    try {
      const response = await coreClient.ai["approval-preferences"][":preferenceId"].$delete({ param: { preferenceId: approval.id } });
      if (!response.ok) throw await failureOf(response, "Failed to revoke approval");
      await refetch();
      toast(copy().approvalAgain({ title: approval.title }), { status: "ok" });
    } catch {
      toast(text("Failed to revoke approval"), { status: "bad", retry: () => revoke(approval) });
    } finally {
      setRevokingId(null);
    }
  };
  return (
    <div class="gs">
      <Section
        id="gs-approvals"
        title={text("Remembered approvals")}
        description={text("Actions listed here can run without asking again. Revoking a decision applies immediately.")}
        wide
      >
        <Show
          when={approvals.state === "ready" || approvals.state === "refreshing" ? approvals() : undefined}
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
    <div class="gs">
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
  /** Runs one change of the list, then reads it again; a failure says so and offers to run it again. */
  const change = async (id: string, run: () => Promise<unknown>, saved: string, failed: string): Promise<void> => {
    setBusyId(id);
    try {
      await run();
      await refetch();
      toast(saved, { status: "ok" });
    } catch {
      toast(failed, { status: "bad", retry: () => change(id, run, saved, failed) });
    } finally {
      setBusyId(null);
    }
  };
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
  return { query, setQuery, memories, refetch, busyId, busy, addMemory, editMemory, togglePinned, removeMemory };
};
