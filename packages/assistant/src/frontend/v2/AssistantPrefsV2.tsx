import type { AiAnswerStyle } from "@k2b/cloud/ai";
import { aiModelClassLabel } from "@k2b/cloud/ai/ui";
import type { AiModelRequest } from "@k2b/cloud/shared";
import { Link } from "@k2b/ssr/nav";
import { confirmDiscardIfDirty, toast, useLocale } from "@k2b/ui";
import { Button, Canvas, createDraft, Failed, Field, Input, Loading, Menu, Pane, Select, UnsavedBar, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createResource, createSignal, For, Match, on, Show, Switch } from "solid-js";
import { assistantApi } from "../../api/client";
import { type AssistantPrefsTab, assistantPrefsHref } from "../assistant-navigation";
import type { AiSkillImport } from "../assistant-skill-files";
import { assistantMessages } from "../messages";
import { openLearningActivity } from "../rare-dialogs";
import { useAssistantText } from "../ui-copy";
import {
  ApiAccessTab,
  ApprovalsTab,
  type AssistantPrefsSeed,
  type AssistantSkillEditorRequest,
  ChatTab,
  createPersonalization,
  loadOpenAiApiAccess,
  SkillsTab,
  SystemPromptTab,
} from "./assistant-prefs-tabs.port";
import { createSkillEditor, SkillEditorView, type SkillForm } from "./assistant-skill-editor.port";
import { assistantV2Messages } from "./assistant-v2-messages";

/**
 * Gustav's settings on v2, ported from the approved mockup (cloud-dev/v2-assistant-mockup v2, screen 4
 * "Gustav-Einstellungen": `.ohead` with its facts and tabs, `.sec` sections with their words on the left). The
 * address names the tab (`?prefs=<tab>`), so reload and Back keep it. Personalization is ported: its two switches save
 * with Cloud's `UnsavedBar`, its memories are rows with their deeds in a menu, the learning activity one press away.
 * Chat, Skills, System prompt, Approvals and API access are sections of the same form (`assistant-prefs-tabs.port.tsx`);
 * a Skill's editor keeps v1's form under the same head until its own port. Unsaved switches ask before another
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
/** The menu's value for "no preference" (the stored style is then null). */
const NO_STYLE = "none";

/** Memories a screen holds before the list gets its search. */
const MEMORY_SEARCH_FROM = 10;

export default function AssistantPrefsV2(props: {
  basePath: string;
  tab: AssistantPrefsTab;
  onTab: (tab: AssistantPrefsTab) => void;
  /** The Skill whose editor the Skills tab shows (`new` for one not stored yet), or the list. */
  skill?: string | null;
  /** Opens a Skill's editor, or the list (`null`); `replace` keeps the address's place in the history. */
  onSkill?: (skillId: string | null, options?: { replace?: boolean }) => void;
  /** The settings the server read for this page, so its first picture shows them; without them the page reads them. */
  initial?: AssistantPrefsSeed | null;
}) {
  const text = useAssistantText();
  const locale = useLocale();
  // Each read is one number; `false` while the server's settings stand, so the page reads nothing on its first picture
  // and shows no loader (a resource whose source is 0 still loads).
  const [reads, setReads] = createSignal<number | false>(props.initial ? false : 1);
  const [read] = createResource(reads, async (): Promise<AssistantPrefsSeed> => {
    // The optional tab is known before the tabs show, so the list never shifts; a failed lookup only hides it.
    const [prefs, access] = await Promise.all([assistantApi.getPrefs(), loadOpenAiApiAccess().catch(() => null)]);
    return { prefs, access };
  });
  const data = () => (reads() === false ? (props.initial ?? undefined) : read.error ? undefined : read());
  const refetch = () => setReads((count) => (count === false ? 0 : count) + 1);
  const v2 = () => assistantV2Messages.resolve([locale()]).t;
  const [dirty, setDirty] = createSignal(false);
  // Personalization: the list and its deeds, and the two switches as the page's draft.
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
  createEffect(() => setDirty((draft()?.dirty() ?? false) || (skillEditor()?.draft()?.dirty() ?? false)));
  const dateOf = (iso: string) => new Intl.DateTimeFormat(locale(), { day: "2-digit", month: "2-digit" }).format(new Date(iso));
  // The head's facts (mockup screen 4): how many memories, the person's own Skills, the model new chats start with.
  const [memoryCount, setMemoryCount] = createSignal<number>();
  createEffect(() => {
    const items = memory.items();
    if (items && !memory.query().trim()) setMemoryCount(items.length);
  });
  // The head and the list read the same snapshot. A supplied SSR list needs no second request.
  const [readsSkills, setReadsSkills] = createSignal<number | false>(props.initial?.skills ? false : 0);
  const [skills] = createResource(readsSkills, () => assistantApi.listSkills());
  const skillList = () => (readsSkills() === false ? props.initial?.skills : skills.error ? undefined : skills.latest);
  const refreshSkills = () => setReadsSkills((count) => (count || 0) + 1);
  const [skillQuery, setSkillQuery] = createSignal("");
  const filteredSkills = createMemo(() => {
    const needle = skillQuery().trim().toLowerCase();
    return skillList()?.filter(
      (skill) => !needle || skill.name.toLowerCase().includes(needle) || skill.description.toLowerCase().includes(needle),
    );
  });
  const ownSkills = () => skillList()?.filter((skill) => !skill.source && skill.permission === "admin").length;
  let scroll: HTMLDivElement | undefined;
  let skillTop = 0;
  createEffect(
    on(
      () => [props.tab, props.skill] as const,
      ([tab, id], previous) => {
        if (!scroll) return;
        const list = tab === "skills" && !id;
        scroll.scrollTop = list ? skillTop : 0;
        if (list && previous?.[0] === "skills" && previous[1]) {
          const opener = [...scroll.querySelectorAll<HTMLButtonElement>("[data-skill-id]")].find(
            (button) => button.dataset.skillId === previous[1],
          );
          (opener ?? scroll.querySelector<HTMLInputElement>(".gs-search input"))?.focus({ preventScroll: true });
        }
      },
    ),
  );
  const modelLabel = (selection: AiModelRequest | null) =>
    !selection ? v2().prefsModelDefault : "class" in selection ? aiModelClassLabel(locale(), selection.class) : v2().prefsModelOwn;
  const [suggest, setSuggest] = createSignal<boolean>();
  const notify = useToast();
  // A Skill to import, from its file: it fills the editor of a new Skill once.
  let imported: AiSkillImport | undefined;
  // The server's Skill for the editor the page opened on: its first picture only.
  let skillSeed = props.initial?.skillEditor;
  // A new Skill's form when its save created it: the next editor goes on from it.
  let skillCarry: { id: string; carry: { now: SkillForm; sent: SkillForm } } | undefined;
  /** The editor of the Skill the address names: made anew for each Skill, and gone with the list. */
  const skillEditor = createMemo(
    on(
      () => (props.tab === "skills" ? (props.skill ?? null) : null),
      (skillId) => {
        if (!skillId) return undefined;
        const seed = skillSeed?.skill.id === skillId ? skillSeed : undefined;
        skillSeed = undefined;
        const fromFile = skillId === "new" ? imported : undefined;
        imported = undefined;
        const carry = skillCarry?.id === skillId ? skillCarry.carry : undefined;
        skillCarry = undefined;
        return createSkillEditor({
          skillId,
          imported: fromFile,
          seed,
          carry,
          onSaved: (skill, created, form) => {
            notify(text(created ? "Skill created" : "Skill saved"), { status: "ok" });
            refreshSkills();
            // A new Skill gets its own address, so reload and Back find it. The address makes the editor anew, with
            // the stored Skill as its first picture, so what the person writes next lands in the editor that saves.
            if (!created) return;
            skillSeed = { skill, access: null, projects: null };
            skillCarry = form ? { id: skill.id, carry: form } : undefined;
            props.onSkill?.(skill.id, { replace: true });
          },
          onDeleted: () => {
            refreshSkills();
            props.onSkill?.(null);
          },
        });
      },
    ),
  );
  const openEditor = (request: AssistantSkillEditorRequest) => {
    skillTop = scroll?.scrollTop ?? 0;
    imported = request.imported;
    props.onSkill?.(request.skillId ?? "new");
  };
  const choose = async (tab: AssistantPrefsTab) => {
    // The Skills tab is also the way back from a Skill's editor to the list.
    if (tab === props.tab && !(tab === "skills" && props.skill)) return;
    if (!(await confirmDiscardIfDirty(dirty))) return;
    if (tab === props.tab) props.onSkill?.(null);
    else props.onTab(tab);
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
                          <Show when={entry.id === "skills" && filteredSkills() !== undefined}>
                            {" "}
                            <em>{filteredSkills()!.length.toLocaleString(locale())}</em>
                          </Show>
                        </Link>
                      )}
                    </For>
                  </nav>
                </header>
                <div ref={scroll} class="gp-body gp-body--settings" data-dirty={dirty() ? "" : undefined}>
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
                              {/* v2's own fields: the shared label line and controls, which carry their values in the
                                  server's first picture (a textarea's text as its content, the chosen style shown) */}
                              <Field label={v2().aboutName}>
                                <Input
                                  value={form().value().name}
                                  maxLength={ABOUT_LIMITS.name}
                                  onInput={(value) => form().set("name", value)}
                                />
                              </Field>
                              <Field label={v2().aboutRole}>
                                <Input
                                  multiline
                                  rows={2}
                                  value={form().value().role}
                                  maxLength={ABOUT_LIMITS.role}
                                  onInput={(value) => form().set("role", value)}
                                />
                              </Field>
                              <Field label={v2().aboutStyle}>
                                <Select
                                  options={[
                                    { value: NO_STYLE, label: v2().aboutStyleNone },
                                    ...ANSWER_STYLES.map((style) => ({ value: style, label: v2().aboutStyleOf({ style }) })),
                                  ]}
                                  value={form().value().answerStyle ?? NO_STYLE}
                                  onChange={(picked) => form().set("answerStyle", ANSWER_STYLES.find((style) => style === picked) ?? null)}
                                />
                              </Field>
                            </div>
                          </section>
                          <section class="gs-sec" aria-labelledby="gs-memories">
                            <div class="gs-shead">
                              <h2 id="gs-memories">
                                {v2().prefsMemories}
                                <Show when={!memory.query().trim() && memory.items()?.length}>{(count) => <em>{count()}</em>}</Show>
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
                                      <Show when={entry.key === "memoryLearningEnabled"}>
                                        <Button
                                          icon="history"
                                          label={v2().prefsActivity}
                                          variant="ghost"
                                          onClick={() => void openLearningActivity()}
                                        />
                                      </Show>
                                      <button
                                        type="button"
                                        role="switch"
                                        class="gs-toggle"
                                        aria-checked={form().value()[entry.key]}
                                        aria-label={entry.label}
                                        disabled={memory.busy()}
                                        onClick={() => form().set(entry.key, !form().value()[entry.key])}
                                      />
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
                                when={memory.items()}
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
                      <ChatTab suggest={suggest() ?? loaded().prefs.suggestNextMessage} onSuggestChange={setSuggest} />
                    </Match>
                    <Match when={props.tab === "skills"}>
                      <Show
                        when={skillEditor()}
                        keyed
                        fallback={
                          <SkillsTab
                            onOpenEditor={openEditor}
                            list={skillList()}
                            filtered={filteredSkills() ?? []}
                            query={skillQuery()}
                            setQuery={setSkillQuery}
                            loading={skills.loading}
                            failed={!!skills.error}
                            reload={refreshSkills}
                          />
                        }
                      >
                        {/* keyed: a new editor (another Skill, or a new Skill once saved) comes with its own view */}
                        {(editor) => <SkillEditorView editor={editor} onBack={() => void choose("skills")} />}
                      </Show>
                    </Match>
                    <Match when={props.tab === "system-prompt"}>
                      <SystemPromptTab />
                    </Match>
                    <Match when={props.tab === "approvals"}>
                      <ApprovalsTab />
                    </Match>
                    <Match when={props.tab === "api-access" && loaded().access}>{(access) => <ApiAccessTab access={access()} />}</Match>
                  </Switch>
                </div>
              </div>
            </Canvas>
          )}
        </Show>
      </Show>
      {/* A Skill's draft: the same bar saves the Skill. */}
      <Show when={props.tab === "skills" ? skillEditor()?.draft() : undefined}>
        {(form) => <UnsavedBar draft={form()} onSave={(value) => skillEditor()!.save(value)} />}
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
