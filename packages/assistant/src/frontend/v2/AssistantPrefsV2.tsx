import type { AiAnswerStyle } from "@k2b/cloud/ai";
import { aiModelClassLabel } from "@k2b/cloud/ai/ui";
import type { AiModelRequest } from "@k2b/cloud/shared";
import { Link } from "@k2b/ssr/nav";
import { confirmDiscardIfDirty, toast, useLocale } from "@k2b/ui";
import { Canvas, createDraft, Failed, Loading, Menu, Pane, UnsavedBar } from "@k2b/ui/v2";
import { createEffect, createResource, createSignal, For, Match, Show, Switch } from "solid-js";
import { assistantApi } from "../../api/client";
import { openAssistantMemoryLearningActivity } from "../AssistantMemoryLearningActivity";
import {
  ApiAccessPanel,
  ApprovalPreferences,
  type AssistantPrefsSeed,
  ChatSettings,
  createPersonalization,
  loadOpenAiApiAccess,
  SystemPromptPanel,
} from "../AssistantPrefsModals";
import { AssistantSkillEditor, type AssistantSkillEditorRequest, AssistantSkillsSettings } from "../AssistantSkillsSettings";
import { type AssistantPrefsTab, assistantPrefsHref } from "../assistant-navigation";
import { assistantMessages } from "../messages";
import { useAssistantText } from "../ui-copy";
import { assistantV2Messages } from "./assistant-v2-messages";

/**
 * Gustav's settings on v2, ported from the approved mockup (cloud-dev/v2-assistant-mockup v2, screen 4
 * "Gustav-Einstellungen": `.ohead` with its facts and tabs, `.sec` sections with their words on the left). The
 * address names the tab (`?prefs=<tab>`), so reload and Back keep it. Personalization is ported: its two switches save
 * with Cloud's `UnsavedBar`, its memories are rows with their deeds in a menu, the learning activity one press away.
 * The other tabs keep their v1 content under the same head until their own port. Unsaved switches ask before another
 * tab opens. Styles: `styles/project.port.css` (head `.gp-*`, sections `.gs-*`) and `styles/prefs.port.css`.
 */
/** "Über dich" and the memory switches, saved together with Cloud's bar. */
type PersonalizationForm = {
  memoryEnabled: boolean;
  memoryLearningEnabled: boolean;
  name: string;
  role: string;
  answerStyle: AiAnswerStyle | null;
};
/** The server's bounds of "Über dich" (`AI_ABOUT_LIMITS`); the page keeps its bundle free of server code. */
const ABOUT_LIMITS = { name: 80, role: 500 } as const;
const ANSWER_STYLES: readonly AiAnswerStyle[] = ["short", "balanced", "detailed"];

/** Memories a screen holds before the list gets its search. */
const MEMORY_SEARCH_FROM = 10;

export default function AssistantPrefsV2(props: {
  basePath: string;
  tab: AssistantPrefsTab;
  onTab: (tab: AssistantPrefsTab) => void;
  /** The settings the server read for this page, so its first picture shows them; without them the page reads them. */
  initial?: AssistantPrefsSeed | null;
}) {
  const text = useAssistantText();
  const locale = useLocale();
  // Each read is one number: 0 while the server's settings stand, so the page reads nothing on its first picture.
  const [reads, setReads] = createSignal(props.initial ? 0 : 1);
  const [read] = createResource(reads, async (): Promise<AssistantPrefsSeed> => {
    // The optional tab is known before the tabs show, so the list never shifts; a failed lookup only hides it.
    const [prefs, access] = await Promise.all([assistantApi.getPrefs(), loadOpenAiApiAccess().catch(() => null)]);
    return { prefs, access };
  });
  const data = () => (reads() === 0 ? (props.initial ?? undefined) : read());
  const refetch = () => setReads((count) => count + 1);
  const v2 = () => assistantV2Messages.resolve([locale()]).t;
  const [dirty, setDirty] = createSignal(false);
  // Personalization: the list and its deeds (shared with v1's dialog), and the two switches as the page's draft.
  const memory = createPersonalization();
  const formOf = (prefs: AssistantPrefsSeed["prefs"]) =>
    createDraft<PersonalizationForm>({
      memoryEnabled: prefs.memoryEnabled,
      memoryLearningEnabled: prefs.memoryLearningEnabled,
      name: prefs.about.name,
      role: prefs.about.role,
      answerStyle: prefs.about.answerStyle,
    });
  // The server's settings make the draft at once, so the server's page and the first render in the browser both show
  // "Über dich" and the switches filled (an effect does not run on the server). Settings the browser reads later (no
  // seed) make it when they come.
  const [draft, setDraft] = createSignal(props.initial ? formOf(props.initial.prefs) : undefined);
  createEffect(() => {
    const prefs = data()?.prefs;
    if (prefs && !draft()) setDraft(formOf(prefs));
  });
  createEffect(() => setDirty(draft()?.dirty() ?? false));
  const dateOf = (iso: string) => new Intl.DateTimeFormat(locale(), { day: "2-digit", month: "2-digit" }).format(new Date(iso));
  // The head's facts (mockup screen 4): how many memories, the person's own Skills, the model new chats start with.
  const [memoryCount, setMemoryCount] = createSignal<number>();
  createEffect(() => {
    const items = memory.memories();
    if (items && !memory.query().trim()) setMemoryCount(items.length);
  });
  const [skills] = createResource(async () => {
    const list = await assistantApi.listSkills().catch(() => null);
    // Own: written by the person (no app brought it) and theirs to change.
    return list ? list.filter((skill) => !skill.source && skill.permission === "admin").length : null;
  });
  const ownSkills = () => skills() ?? undefined;
  const modelLabel = (selection: AiModelRequest | null) =>
    !selection ? v2().prefsModelDefault : "class" in selection ? aiModelClassLabel(locale(), selection.class) : v2().prefsModelOwn;
  const [suggest, setSuggest] = createSignal<boolean>();
  const [skillEditor, setSkillEditor] = createSignal<AssistantSkillEditorRequest>();
  const [skillsRefresh, setSkillsRefresh] = createSignal(0);
  const choose = async (tab: AssistantPrefsTab) => {
    if (tab === props.tab) return;
    if (!(await confirmDiscardIfDirty(dirty))) return;
    setSkillEditor(undefined);
    props.onTab(tab);
  };
  const tabs = (): { id: AssistantPrefsTab; label: string; icon: string }[] => [
    { id: "personalization", label: text("Personalization"), icon: "user-cog" },
    { id: "chat", label: text("Chat"), icon: "message-circle" },
    { id: "skills", label: text("Skills"), icon: "sparkles" },
    { id: "system-prompt", label: text("System prompt"), icon: "code" },
    { id: "approvals", label: text("Approvals"), icon: "shield-check" },
    ...(data()?.access ? [{ id: "api-access" as const, label: text("API access"), icon: "api" }] : []),
  ];

  return (
    <Pane label={assistantMessages.resolve([locale()]).t.personalize}>
      <Show when={!read.loading} fallback={<Loading rows={4} lines={2} />}>
        <Show when={data()} fallback={<Failed text={text("Failed to load AI preferences")} onRetry={() => void refetch()} />}>
          {(loaded) => (
            <Canvas label={v2().prefsTitle} height="fill">
              <div class="gp">
                <header class="gp-ohead">
                  <div class="gp-orow">
                    <span class="gp-mark gp-m40 gp-solid" aria-hidden="true">
                      <i class="ti ti-moustache" />
                    </span>
                    <div class="gp-oname">
                      <h1>{v2().prefsTitle}</h1>
                      <p class="gp-ometa">{v2().prefsMeta}</p>
                    </div>
                    <dl class="gp-facts">
                      {/* Always three facts, each "–" until read, so the head never moves (mockup screen 4). */}
                      <div>
                        <dt>{v2().prefsMemories}</dt>
                        <dd>{memoryCount()?.toLocaleString(locale()) ?? "–"}</dd>
                      </div>
                      <div>
                        <dt>{text("Skills")}</dt>
                        <dd>{ownSkills() === undefined ? "–" : v2().prefsOwnSkills({ count: ownSkills()! })}</dd>
                      </div>
                      <div>
                        <dt>{v2().prefsModel}</dt>
                        <dd>{modelLabel(loaded().prefs.selection)}</dd>
                      </div>
                    </dl>
                  </div>
                  <nav class="gp-tabs" aria-label={text("Gustav settings")}>
                    <For each={tabs()}>
                      {(entry) => (
                        <Link
                          href={assistantPrefsHref(props.basePath, entry.id)}
                          aria-current={entry.id === props.tab ? "page" : undefined}
                          // The link took the click; the workspace moves the address, after the question about unsaved changes.
                          onNavigate={() => void choose(entry.id)}
                        >
                          {entry.label}
                          {/* Counts only where the mockup has one: the person's own Skills. */}
                          <Show when={entry.id === "skills" && ownSkills() !== undefined}>
                            {" "}
                            <em>{ownSkills()!.toLocaleString(locale())}</em>
                          </Show>
                        </Link>
                      )}
                    </For>
                  </nav>
                </header>
                <div class="gp-body gp-body--settings">
                  <Switch>
                    <Match when={props.tab === "personalization" ? draft() : undefined}>
                      {(form) => (
                        <div class="gs">
                          {/* Mockup screen 4 leads with "Über dich": what Gustav reads in every chat. */}
                          <section class="gs-sec" aria-labelledby="gs-about">
                            <div class="gs-shead">
                              <h2 id="gs-about">{v2().aboutTitle}</h2>
                              <p class="gs-desc">{v2().aboutHint}</p>
                            </div>
                            <div class="gs-fields">
                              <label class="gs-label">
                                <span>{v2().aboutName}</span>
                                <input
                                  class="gs-field"
                                  value={form().value().name}
                                  maxLength={ABOUT_LIMITS.name}
                                  onInput={(event) => form().set("name", event.currentTarget.value)}
                                />
                              </label>
                              <label class="gs-label">
                                <span>{v2().aboutRole}</span>
                                <textarea
                                  class="gs-field gs-area"
                                  rows={2}
                                  value={form().value().role}
                                  maxLength={ABOUT_LIMITS.role}
                                  onInput={(event) => form().set("role", event.currentTarget.value)}
                                >
                                  {/* the saved text as content too: the server writes a textarea's `value` as an attribute,
                                      which browsers ignore, so without it the field stood empty until the page came alive */}
                                  {form().stored().role}
                                </textarea>
                              </label>
                              <label class="gs-label">
                                <span>{v2().aboutStyle}</span>
                                <select
                                  class="gs-field gs-select"
                                  value={form().value().answerStyle ?? ""}
                                  onChange={(event) => {
                                    const picked = event.currentTarget.value;
                                    form().set("answerStyle", ANSWER_STYLES.find((style) => style === picked) ?? null);
                                  }}
                                >
                                  {/* `selected` too, so the server's page shows the saved style before the browser sets the value */}
                                  <option value="" selected={!form().value().answerStyle}>
                                    {v2().aboutStyleNone}
                                  </option>
                                  <For each={ANSWER_STYLES}>
                                    {(style) => (
                                      <option value={style} selected={form().value().answerStyle === style}>
                                        {v2().aboutStyleOf({ style })}
                                      </option>
                                    )}
                                  </For>
                                </select>
                              </label>
                            </div>
                          </section>
                          <section class="gs-sec" aria-labelledby="gs-memories">
                            <div class="gs-shead">
                              <h2 id="gs-memories">
                                {v2().prefsMemories}
                                <Show when={!memory.query().trim() && memory.memories()?.length}>{(count) => <em>{count()}</em>}</Show>
                              </h2>
                              <p class="gs-desc">{v2().prefsMemoriesHint}</p>
                            </div>
                            <div class="gs-fields gs-wide">
                              <ul class="gs-rows">
                                <For
                                  each={
                                    [
                                      { key: "memoryEnabled", label: v2().prefsUse, hint: v2().prefsUseHint },
                                      { key: "memoryLearningEnabled", label: v2().prefsLearn, hint: v2().prefsLearnHint },
                                    ] as const
                                  }
                                >
                                  {(entry) => (
                                    <li class="gs-r">
                                      <span class="gs-main">
                                        <span class="gs-nm gs-inline">{entry.label}</span>
                                        <span class="gs-meta">{entry.hint}</span>
                                      </span>
                                      <button
                                        type="button"
                                        role="switch"
                                        class="gs-toggle"
                                        aria-checked={form().value()[entry.key]}
                                        aria-label={entry.label}
                                        disabled={memory.busy()}
                                        onClick={() => form().set(entry.key, !form().value()[entry.key])}
                                      />
                                      {/* What learning did stays one press away behind the learning switch's ⋯ (the mockup has no row for it). */}
                                      <Show when={entry.key === "memoryLearningEnabled" && form().stored().memoryLearningEnabled}>
                                        <Menu
                                          label={v2().prefsActivity}
                                          items={[
                                            {
                                              label: v2().prefsActivityOpen,
                                              icon: "history",
                                              onClick: () => void openAssistantMemoryLearningActivity(),
                                            },
                                          ]}
                                        />
                                      </Show>
                                    </li>
                                  )}
                                </For>
                              </ul>
                              {/* The search only where the list is longer than a screen (more than ten), and while it searches. */}
                              <Show when={(memoryCount() ?? 0) > MEMORY_SEARCH_FROM || memory.query().trim()}>
                                <label class="gs-search">
                                  <i class="ti ti-search" aria-hidden="true" />
                                  <input
                                    type="search"
                                    aria-label={v2().prefsSearch}
                                    placeholder={v2().prefsSearch}
                                    value={memory.query()}
                                    onInput={(event) => memory.setQuery(event.currentTarget.value)}
                                  />
                                </label>
                              </Show>
                              <Show
                                when={memory.memories()}
                                fallback={
                                  <Show when={memory.memories.error} fallback={<p class="gs-none">{text("Loading personalization")}</p>}>
                                    <p class="gs-none" role="alert">
                                      {text("Could not load personalization")}{" "}
                                      <button type="button" class="gs-link" onClick={() => void memory.refetch()}>
                                        {text("Retry")}
                                      </button>
                                    </p>
                                  </Show>
                                }
                              >
                                {(items) => (
                                  <Show
                                    when={items().length > 0}
                                    fallback={<p class="gs-none">{memory.query().trim() ? v2().prefsNoMatch : v2().prefsNone}</p>}
                                  >
                                    <ul class="gs-rows gs-memories" aria-busy={memory.busy() || memory.memories.loading}>
                                      <For each={items()}>
                                        {(item) => (
                                          <li class="gs-r">
                                            <span class="gs-mark" aria-hidden="true">
                                              <i class={item.priority === "pinned" ? "ti ti-pin" : "ti ti-bulb"} />
                                            </span>
                                            <span class="gs-main gs-main--line">
                                              <span class="gs-nm" title={item.content}>
                                                {item.content}
                                              </span>
                                              <span class="gs-meta">
                                                {item.source === "user" ? v2().prefsFromYou : v2().prefsLearned} · {dateOf(item.updatedAt)}
                                              </span>
                                            </span>
                                            <Menu
                                              label={text("Actions for") + " " + item.content.slice(0, 60)}
                                              items={[
                                                { label: v2().prefsEdit, icon: "pencil", onClick: () => void memory.editMemory(item) },
                                                {
                                                  label: item.priority === "pinned" ? v2().prefsUnpin : v2().prefsPin,
                                                  icon: item.priority === "pinned" ? "pinned-off" : "pin",
                                                  onClick: () => void memory.togglePinned(item),
                                                },
                                                "separator",
                                                { label: v2().prefsDelete, icon: "trash", onClick: () => void memory.removeMemory(item) },
                                              ]}
                                            />
                                          </li>
                                        )}
                                      </For>
                                    </ul>
                                  </Show>
                                )}
                              </Show>
                              <div>
                                <button type="button" class="gs-btn" disabled={memory.busy()} onClick={() => void memory.addMemory()}>
                                  <i class="ti ti-plus" aria-hidden="true" />
                                  {v2().prefsAdd}
                                </button>
                              </div>
                            </div>
                          </section>
                        </div>
                      )}
                    </Match>
                    <Match when={props.tab === "chat"}>
                      <ChatSettings suggest={suggest() ?? loaded().prefs.suggestNextMessage} onSuggestChange={setSuggest} />
                    </Match>
                    <Match when={props.tab === "skills"}>
                      <Show
                        when={skillEditor()}
                        fallback={<AssistantSkillsSettings refreshKey={skillsRefresh()} onOpenEditor={setSkillEditor} />}
                      >
                        {(request) => (
                          <AssistantSkillEditor
                            request={request()}
                            onBack={(changed) => {
                              setSkillEditor(undefined);
                              if (changed) setSkillsRefresh((value) => value + 1);
                            }}
                            onClose={() => setSkillEditor(undefined)}
                          />
                        )}
                      </Show>
                    </Match>
                    <Match when={props.tab === "system-prompt"}>
                      <SystemPromptPanel />
                    </Match>
                    <Match when={props.tab === "approvals"}>
                      <ApprovalPreferences />
                    </Match>
                    <Match when={props.tab === "api-access" && loaded().access}>{(access) => <ApiAccessPanel access={access()} />}</Match>
                  </Switch>
                </div>
              </div>
            </Canvas>
          )}
        </Show>
      </Show>
      {/* The switches' changes: Cloud's bar at the pane's end saves only what changed. */}
      <Show when={props.tab === "personalization" ? draft() : undefined}>
        {(form) => (
          <UnsavedBar
            draft={form()}
            onSave={async (value) => {
              const stored = form().stored();
              const aboutChanged = value.name !== stored.name || value.role !== stored.role || value.answerStyle !== stored.answerStyle;
              const saved = await assistantApi.updatePrefs({
                ...(value.memoryEnabled !== stored.memoryEnabled ? { memoryEnabled: value.memoryEnabled } : {}),
                ...(value.memoryLearningEnabled !== stored.memoryLearningEnabled
                  ? { memoryLearningEnabled: value.memoryLearningEnabled }
                  : {}),
                ...(aboutChanged ? { about: { name: value.name, role: value.role, answerStyle: value.answerStyle } } : {}),
              });
              toast.success(v2().prefsSaved);
              // What the server stored (it trims the words) is what the form shows now.
              return { ...value, name: saved.about.name, role: saved.about.role, answerStyle: saved.about.answerStyle };
            }}
          />
        )}
      </Show>
    </Pane>
  );
}
