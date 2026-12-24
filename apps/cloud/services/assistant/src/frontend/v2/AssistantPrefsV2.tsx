import type { AiAnswerStyle } from "@k2b/cloud/ai";
import { aiModelClassLabel } from "@k2b/cloud/ai/ui";
import type { AiModelRequest } from "@k2b/cloud/shared";
import { Link } from "@k2b/ssr/nav";
import { toast, useLocale } from "@k2b/ui";
import {
  Button,
  Canvas,
  Check,
  createDraft,
  createSettings,
  Empty,
  Failed,
  Field,
  Illustration,
  Input,
  Loading,
  Menu,
  Pane,
  Select,
  SettingsBar,
  useToast,
  VirtualList,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createResource, createSignal, For, Match, on, Show, Switch, untrack } from "solid-js";
import { assistantApi } from "../../api/client";
import { type AssistantPrefsTab, assistantPrefsHref } from "../assistant-navigation";
import type { AiSkillImport } from "../assistant-skill-files";
import { assistantMessages } from "../messages";
import { openLearningActivity } from "../rare-dialogs";
import { useAssistantCopy, useAssistantText } from "../ui-copy";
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
 * with Cloud's `SettingsBar`, its memories are rows with their deeds in a menu, the learning activity one press away.
 * Chat, Skills, System prompt, Approvals and API access are sections of the same form (`assistant-prefs-tabs.port.tsx`);
 * the personal draft survives a tab change. A Skill and its grants share the same review and save action. Styles: `styles/project.port.css` (head `.gp-*`, sections `.gs-*`) and `styles/prefs.port.css`.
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

/** A memory's row with its line; on the phone the port's stacked row grows the list's slot, which the list measures. */
const MEMORY_ROW = 51;

export default function AssistantPrefsV2(props: {
  basePath: string;
  tab: AssistantPrefsTab;
  onTab: (tab: AssistantPrefsTab, options?: { replace?: boolean }) => void;
  /** The Skill whose editor the Skills tab shows (`new` for one not stored yet), or the list. */
  skill?: string | null;
  /** Opens a Skill's editor, or the list (`null`); `replace` keeps the address's place in the history. */
  onSkill?: (skillId: string | null, options?: { replace?: boolean }) => void;
  /** The settings the server read for this page, so its first picture shows them; without them the page reads them. */
  initial?: AssistantPrefsSeed | null;
}) {
  const text = useAssistantText();
  const copy = useAssistantCopy();
  /** The search field: it has the focus again after "clear the search", which leaves with its state. */
  let searchField: HTMLInputElement | HTMLTextAreaElement | undefined;
  const locale = useLocale();
  // Each read is one number; `false` while the server's settings stand, so the page reads nothing on its first picture
  // and shows no loader (a resource whose source is 0 still loads).
  const [reads, setReads] = createSignal<number | false>(props.initial ? false : 1);
  const [read] = createResource(reads, async (): Promise<AssistantPrefsSeed> => {
    const [prefs, access] = await Promise.all([
      assistantApi.getPrefs(),
      loadOpenAiApiAccess().catch((error: unknown) => {
        if (props.tab === "api-access") throw error;
        return undefined;
      }),
    ]);
    return { prefs, access };
  });
  const data = () => (reads() === false ? (props.initial ?? undefined) : read.error ? undefined : read());
  createEffect(() => {
    if (props.tab !== "api-access") return;
    const known = data();
    if (known?.access === null) props.onTab("personalization", { replace: true });
    // The status could not be read on another tab: read it now, and say so here if it fails again.
    else if (known && !known.access && !read.loading) untrack(refetch);
  });
  const refetch = () => setReads((count) => (count === false ? 0 : count) + 1);
  const v2 = () => assistantV2Messages.resolve([locale()]).t;
  const settings = createSettings();
  // Personalization: the list and its deeds, and the two switches as the page's draft.
  const memory = createPersonalization();
  const valuesOf = (prefs: AssistantPrefsSeed["prefs"]): PersonalizationForm => ({
    memoryEnabled: prefs.memoryEnabled,
    memoryLearningEnabled: prefs.memoryLearningEnabled,
    name: prefs.about.name,
    role: prefs.about.role,
    answerStyle: prefs.about.answerStyle,
  });
  const formOf = (prefs: AssistantPrefsSeed["prefs"]) => createDraft(valuesOf(prefs));
  // The server's settings make the draft at once, so the server's page and the first render in the browser both show
  // "Über dich" and the switches filled (an effect does not run on the server). Settings the browser reads later (no
  // seed) make it when they come.
  const [draft, setDraft] = createSignal(props.initial ? formOf(props.initial.prefs) : undefined);
  createEffect(() => {
    const prefs = data()?.prefs;
    if (prefs && !draft()) setDraft(formOf(prefs));
  });
  const personalChanges = createMemo(() => {
    const form = draft();
    if (!form) return [];
    const changes: string[] = [];
    const review = (label: string, before: string, after: string) => changes.push(label + " · " + (before || "—") + " → " + (after || "—"));
    const stored = form.stored();
    const value = form.value();
    if (form.changed("name")) review(v2().aboutName, stored.name, value.name);
    if (form.changed("role")) review(v2().aboutRole, stored.role, value.role);
    const style = (style: AiAnswerStyle | null) => (style ? v2().aboutStyleOf({ style }) : v2().aboutStyleNone);
    if (form.changed("answerStyle")) review(v2().aboutStyle, style(stored.answerStyle), style(value.answerStyle));
    const state = (on: boolean) => (on ? v2().prefsOn : v2().prefsOff);
    if (form.changed("memoryEnabled")) review(v2().prefsUse, state(stored.memoryEnabled), state(value.memoryEnabled));
    if (form.changed("memoryLearningEnabled"))
      review(v2().prefsLearn, state(stored.memoryLearningEnabled), state(value.memoryLearningEnabled));
    return changes;
  });
  settings.add({
    changes: personalChanges,
    discard: () => draft()?.discard(),
    verify: async () => {
      const form = draft();
      if (!form) return;
      const latest = valuesOf(await assistantApi.getPrefs());
      const labels = {
        name: v2().aboutName,
        role: v2().aboutRole,
        answerStyle: v2().aboutStyle,
        memoryEnabled: v2().prefsUse,
        memoryLearningEnabled: v2().prefsLearn,
      };
      for (const key of ["name", "role", "answerStyle", "memoryEnabled", "memoryLearningEnabled"] as const) {
        if (form.changed(key) && latest[key] !== form.stored()[key]) throw new Error(labels[key] + " · " + v2().prefsConflict);
      }
    },
    save: async () => {
      const form = draft();
      if (!form) return;
      const value = form.value();
      const stored = form.stored();
      const about = {
        ...(form.changed("name") ? { name: value.name } : {}),
        ...(form.changed("role") ? { role: value.role } : {}),
        ...(form.changed("answerStyle") ? { answerStyle: value.answerStyle } : {}),
      };
      const saved = await assistantApi.updatePrefs({
        ...(value.memoryEnabled !== stored.memoryEnabled ? { memoryEnabled: value.memoryEnabled } : {}),
        ...(value.memoryLearningEnabled !== stored.memoryLearningEnabled ? { memoryLearningEnabled: value.memoryLearningEnabled } : {}),
        ...(Object.keys(about).length ? { about } : {}),
      });
      toast.success(v2().prefsSaved);
      form.saved(valuesOf(saved), value);
    },
  });
  const dateOf = (iso: string) => new Intl.DateTimeFormat(locale(), { day: "2-digit", month: "2-digit" }).format(new Date(iso));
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
          (opener ?? scroll.querySelector<HTMLInputElement>('.gs input[type="search"]'))?.focus({ preventScroll: true });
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
  let accessFor: string | undefined;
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
        const access = accessFor === skillId;
        accessFor = undefined;
        return createSkillEditor({
          settings,
          access,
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
    accessFor = request.access ? request.skillId : undefined;
    imported = request.imported;
    props.onSkill?.(request.skillId ?? "new");
  };
  const choose = async (tab: AssistantPrefsTab) => {
    // The Skills tab is also the way back from a Skill's editor to the list.
    if (tab === props.tab && !(tab === "skills" && props.skill)) return;
    if (settings.busy() || settings.question()) return;
    // The personal form lives across tabs. Leaving an individual Skill closes its editor.
    if (skillEditor() && !(await settings.confirmDiscard(() => settings.changes().length > personalChanges().length))) return;
    if (tab === props.tab) props.onSkill?.(null);
    else props.onTab(tab);
  };
  const tabs = (): { id: AssistantPrefsTab; label: string; icon: string }[] => [
    { id: "personalization", label: text("Personalization"), icon: "user-cog" },
    { id: "chat", label: text("Chat"), icon: "message-circle" },
    { id: "skills", label: text("Skills"), icon: "sparkles" },
    { id: "system-prompt", label: text("System prompt"), icon: "code" },
    { id: "approvals", label: text("Approvals"), icon: "shield-check" },
    ...(data()?.access !== null ? [{ id: "api-access" as const, label: text("API access"), icon: "api" }] : []),
  ];

  return (
    <Pane label={assistantMessages.resolve([locale()]).t.personalize}>
      <Show when={!read.loading} fallback={<Loading rows={4} lines={2} />}>
        <Show
          when={data()}
          fallback={
            <Failed
              title={text("Settings not loaded")}
              text={text("You can {action}.")}
              retryLabel={text("try again")}
              onRetry={() => void refetch()}
            />
          }
        >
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
                    </div>
                    <dl class="gp-facts">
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
                          // The link took the click; the workspace moves the address, after checking for edits to a Skill.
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
                <div ref={scroll} class="gp-body gp-body--settings" data-dirty={settings.dirty() ? "" : undefined}>
                  <Switch>
                    <Match when={props.tab === "personalization" || (props.tab === "api-access" && !loaded().access) ? draft() : undefined}>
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
                              <h2 id="gs-memories">{v2().prefsMemories}</h2>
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
                                      <Check
                                        switch
                                        labelHidden
                                        label={entry.label}
                                        checked={form().value()[entry.key]}
                                        disabled={memory.busy()}
                                        onChange={(checked) => form().set(entry.key, checked)}
                                      />
                                    </li>
                                  )}
                                </For>
                              </ul>
                              <Show when={memory.searchable()}>
                                <div class="gs-find">
                                  <Input
                                    ref={(element) => (searchField = element)}
                                    type="search"
                                    icon="search"
                                    label={v2().prefsSearch}
                                    placeholder={v2().prefsSearch}
                                    value={memory.query()}
                                    onInput={memory.setQuery}
                                  />
                                  <button type="button" class="gs-btn" disabled={memory.busy()} onClick={() => void memory.addMemory()}>
                                    <i class="ti ti-plus" aria-hidden="true" />
                                    {v2().prefsAdd}
                                  </button>
                                </div>
                              </Show>
                              <Show
                                when={memory.items()}
                                fallback={
                                  <Show when={memory.memories.error()} fallback={<Loading rows={3} lines={2} />}>
                                    <Failed
                                      title={text("Memories not loaded")}
                                      titleLevel={3}
                                      text={text("You can {action}.")}
                                      retryLabel={text("try again")}
                                      onRetry={() => void memory.refetch()}
                                    />
                                  </Show>
                                }
                              >
                                {(items) => (
                                  <Show
                                    when={items().length > 0}
                                    fallback={
                                      <Empty
                                        illustration={<Illustration name={memory.query().trim() ? "search" : "welcome"} />}
                                        title={
                                          memory.query().trim() ? copy().noMatchFor({ query: memory.query().trim() }) : v2().prefsNoneTitle
                                        }
                                        titleLevel={3}
                                        text={memory.query().trim() ? text("You can {action} or enter another term.") : v2().prefsNone}
                                        inlineAction={
                                          memory.query().trim()
                                            ? {
                                                label: text("clear the search"),
                                                onClick: () => {
                                                  memory.setQuery("");
                                                  searchField?.focus();
                                                },
                                              }
                                            : { label: v2().prefsNoneAdd, busy: memory.busy(), onClick: () => void memory.addMemory() }
                                        }
                                      />
                                    }
                                  >
                                    <div
                                      class="gs-memories"
                                      aria-busy={memory.busy() || memory.memories.loading() || memory.memories.refreshing()}
                                    >
                                      <VirtualList
                                        items={items()}
                                        rowKey={(item) => item.id}
                                        label={v2().prefsMemories}
                                        rowHeight={MEMORY_ROW}
                                        paging={memory.paging}
                                        loadingShape={{ lead: "avatar", action: true }}
                                        row={(item, index) => (
                                          <div class="gs-r" data-first={index() === 0 ? "" : undefined}>
                                            <span class="gs-mark" aria-hidden="true">
                                              <i class={item().priority === "pinned" ? "ti ti-pin" : "ti ti-bulb"} />
                                            </span>
                                            <span class="gs-main gs-main--line">
                                              <span class="gs-nm" title={item().content}>
                                                {item().content}
                                              </span>
                                              <span class="gs-meta">
                                                {item().source === "user" ? v2().prefsFromYou : v2().prefsLearned} ·{" "}
                                                {dateOf(item().updatedAt)}
                                              </span>
                                            </span>
                                            <Menu
                                              label={text("Actions for") + " " + item().content.slice(0, 60)}
                                              items={[
                                                { label: v2().prefsEdit, icon: "pencil", onClick: () => void memory.editMemory(item()) },
                                                {
                                                  label: item().priority === "pinned" ? v2().prefsUnpin : v2().prefsPin,
                                                  icon: item().priority === "pinned" ? "pinned-off" : "pin",
                                                  onClick: () => void memory.togglePinned(item()),
                                                },
                                                "separator",
                                                {
                                                  label: v2().prefsDelete,
                                                  icon: "trash",
                                                  danger: true,
                                                  onClick: () => void memory.removeMemory(item()),
                                                },
                                              ]}
                                            />
                                          </div>
                                        )}
                                      />
                                    </div>
                                  </Show>
                                )}
                              </Show>
                              <Show when={!memory.searchable()}>
                                <div>
                                  <button type="button" class="gs-btn" disabled={memory.busy()} onClick={() => void memory.addMemory()}>
                                    <i class="ti ti-plus" aria-hidden="true" />
                                    {v2().prefsAdd}
                                  </button>
                                </div>
                              </Show>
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
      <SettingsBar settings={settings} />
    </Pane>
  );
}
