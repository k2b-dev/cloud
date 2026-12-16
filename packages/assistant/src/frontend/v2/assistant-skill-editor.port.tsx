import { AccessEditor } from "@k2b/cloud/access/v2";
import type { AiSkill, AiSkillAccess, AiSkillExtraFrontmatter, AiSkillReferenceInput } from "@k2b/cloud/ai";
import { isAiSkillManualOnly } from "@k2b/cloud/ai/browser";
import { LocaleProvider, MarkdownEditor, useLocale } from "@k2b/ui";
import {
  Button,
  confirm,
  createDraft,
  createSettings,
  Dialog,
  type Draft,
  describeChanges,
  Field,
  Input,
  Menu,
  Notice,
  overlayParent,
  Prose,
  type Settings,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createResource, createSignal, For, type JSX, Show, untrack } from "solid-js";
import { render } from "solid-js/web";
import { assistantApi } from "../../api/client";
import { type AiSkillImport, downloadAiSkillMarkdown, downloadAiSkillZip } from "../assistant-skill-files";
import { SkillProjectsSection } from "../SkillProjectsSection";
import { useAssistantCopy, useAssistantText } from "../ui-copy";

/**
 * A Skill's editor on v2: a view of the Skills tab in Gustav's settings, at `?prefs=skills&skill=<id>` (`new` for a
 * new or an imported Skill), ported from the approved mockup (Skill-Editor, screens 1 to 3). A line says which Skill
 * it is and where it comes from, with Exportieren and its menu; sections B hold the Skill, its instructions, its extra
 * information and its use. The draft saves with Cloud's `UnsavedBar` (the page draws it); a Skill the person only reads
 * shows text and one switch that applies at once. The instructions use @k2b/ui's `MarkdownEditor` on purpose: v2 has no
 * Markdown field yet that fits the page's island budget. Styles: `styles/project.port.css` (`.gs-*`) and
 * `styles/prefs.port.css`.
 */

/** What the editor reads for one Skill: the Skill, and for a person who manages it, its grants and its Projects. */
export type SkillEditorSeed = {
  skill: AiSkill;
  access: AiSkillAccess[] | null;
  projects: { id: string | null; name: string | null }[] | null;
};

/** The editor's fields, saved together. */
const symbolNames = {
  sparkles: "Default symbol",
  mail: "Mail",
  book: "Book",
  "file-text": "Document",
  calendar: "Calendar",
  checklist: "Checklist",
  code: "Code",
  "chart-bar": "Chart",
  bulb: "Idea",
  globe: "Globe",
} as const;
const iconOf = (value: unknown) => (typeof value === "string" && Object.hasOwn(symbolNames, value) ? value : "sparkles");

export type SkillForm = {
  icon: string;
  name: string;
  description: string;
  instructions: string;
  manualOnly: boolean;
  references: AiSkillReferenceInput[];
};

// Agent Skills spec field: the Skill starts only when a person selects it.
const MANUAL_ONLY_FIELD = "disable-model-invocation";
const withManualOnly = (extraFrontmatter: AiSkillExtraFrontmatter, manualOnly: boolean): AiSkillExtraFrontmatter => {
  const { [MANUAL_ONLY_FIELD]: _, ...rest } = extraFrontmatter;
  return manualOnly ? { ...rest, [MANUAL_ONLY_FIELD]: true } : rest;
};
const formOf = (skill: Pick<AiSkill, "name" | "description" | "instructions" | "extraFrontmatter" | "references">): SkillForm => ({
  icon: iconOf(skill.extraFrontmatter["cloud-icon"]),
  name: skill.name,
  description: skill.description,
  instructions: skill.instructions,
  manualOnly: isAiSkillManualOnly(skill.extraFrontmatter),
  references: skill.references.map((reference) => ({ path: reference.path, content: reference.content })),
});
const referenceName = (path: string): string => path.replace(/^references\//, "").replace(/\.md$/i, "");
const normalizedReferenceName = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "");
const referencePath = (name: string): string => `references/${normalizedReferenceName(name)}.md`;
/** The size of a text as the person reads it, such as "3 KB". */
const sizeOf = (content: string, locale: string) => {
  const bytes = new TextEncoder().encode(content).length;
  return bytes < 1024 ? `${bytes.toLocaleString(locale)} B` : `${Math.ceil(bytes / 1024).toLocaleString(locale)} KB`;
};
const REFERENCE_MAX_CHARS = 100_000;

/**
 * The editor's state for one Skill: its read (the server's seed first, so the first picture needs no read), its draft,
 * and its save. `skillId` is `new` for a Skill that does not exist yet; `imported` fills it from a file.
 */
export const createSkillEditor = (options: {
  skillId: string;
  access?: boolean;
  settings?: Settings;
  imported?: AiSkillImport;
  seed?: SkillEditorSeed;
  /**
   * The form of the editor before this one, for a Skill it just created: what it shows now and what its save sent. A
   * field changed while the save ran keeps that change here (as `Draft.saved` does).
   */
  carry?: { now: SkillForm; sent: SkillForm };
  /** After a save: the stored Skill, whether it was created by this save, and the form then (`carry` above). */
  onSaved: (skill: AiSkill, created: boolean, carry: { now: SkillForm; sent: SkillForm } | undefined) => void;
  onDeleted: () => void;
}) => {
  const creating = options.skillId === "new";
  const read = async (skillId: string): Promise<SkillEditorSeed> => {
    const skill = await assistantApi.getSkill(skillId);
    if (skill.permission !== "admin") return { skill, access: null, projects: null };
    const [access, projects] = await Promise.all([assistantApi.listSkillAccess(skillId), assistantApi.linkedSkillProjects(skillId)]);
    return { skill, access, projects };
  };
  // `false` while the seed stands or for a new Skill: the first picture reads nothing. A seed without the grants of a
  // Skill the person manages (the Skill just created) shows at once and reads them.
  const complete = options.seed && (options.seed.skill.permission !== "admin" || options.seed.access !== null);
  const [reads, setReads] = createSignal<number | false>(creating || complete ? false : 0);
  const [loaded] = createResource(reads, () => read(options.skillId));
  const [current, setCurrent] = createSignal<SkillEditorSeed | undefined>(options.seed);
  // The revision the draft stands on: a save writes against it. A newer one from a read moves it only while the draft is
  // clean; a dirty draft keeps its base, so its save meets the server's conflict instead of writing over the newer Skill.
  let base = options.seed && options.seed.skill.permission !== "read" ? options.seed.skill.revision : undefined;
  // A resource in error throws when read: every read asks for the error first.
  createEffect(() => {
    const value = loaded.error ? undefined : loaded();
    if (!value) return;
    // A read that left before a save answers with the older Skill: its grants count, the saved Skill stays.
    const now = untrack(current);
    setCurrent(
      now && now.skill.id === value.skill.id && now.skill.revision > value.skill.revision ? { ...value, skill: now.skill } : value,
    );
    const form = untrack(draft);
    if (form && base !== undefined && value.skill.revision > base && !untrack(form.dirty)) {
      form.saved(formOf(value.skill));
      base = value.skill.revision;
    }
  });
  const blank: SkillForm = { icon: "sparkles", name: "", description: "", instructions: "", manualOnly: false, references: [] };
  const [draft, setDraft] = createSignal<Draft<SkillForm> | undefined>(
    creating
      ? createDraft<SkillForm>(blank)
      : options.seed && options.seed.skill.permission !== "read"
        ? createDraft(formOf(options.seed.skill))
        : undefined,
  );
  // The created Skill's form goes on from the editor before: what changed while its save ran stays a change.
  const carried = draft();
  if (options.carry && carried) {
    const { now, sent } = options.carry;
    for (const key of Object.keys(now) as (keyof SkillForm)[])
      if (JSON.stringify(now[key]) !== JSON.stringify(sent[key])) carried.set(key, now[key] as never);
  }
  // An imported Skill is not stored yet, so all its fields are changes: the bar offers to save it at once.
  const fresh = draft();
  if (creating && options.imported && fresh) {
    const filled = formOf(options.imported);
    fresh.set("icon", filled.icon);
    fresh.set("name", filled.name);
    fresh.set("description", filled.description);
    fresh.set("instructions", filled.instructions);
    fresh.set("manualOnly", filled.manualOnly);
    fresh.set("references", filled.references);
  }
  createEffect(() => {
    const value = current();
    if (value && !draft() && value.skill.permission !== "read") {
      base = value.skill.revision;
      setDraft(createDraft(formOf(value.skill)));
    }
  });
  return {
    settings: options.settings ?? createSettings(),
    access: options.access,
    creating,
    imported: options.imported,
    current,
    loading: () => loaded.loading,
    failed: () => Boolean(loaded.error),
    /** Reads again; a read that runs takes no second one. */
    retry: () => {
      if (!loaded.loading) setReads((count) => (count === false ? 0 : count) + 1);
    },
    draft,
    readOnly: () => current()?.skill.permission === "read",
    /** The UnsavedBar's save: create or update; resolves with what is stored now. */
    save: async (value: SkillForm): Promise<SkillForm> => {
      const existing = current()?.skill;
      const extraFrontmatter = withManualOnly(existing?.extraFrontmatter ?? options.imported?.extraFrontmatter ?? {}, value.manualOnly);
      if (value.icon !== iconOf(extraFrontmatter["cloud-icon"])) {
        if (value.icon === "sparkles") delete extraFrontmatter["cloud-icon"];
        else extraFrontmatter["cloud-icon"] = value.icon;
      }
      const fields = {
        name: value.name.trim(),
        description: value.description.trim(),
        instructions: value.instructions,
        extraFrontmatter,
        references: value.references,
      };
      const saved = existing
        ? await assistantApi.updateSkill(existing.id, base ?? existing.revision, fields)
        : await assistantApi.createSkill(fields);
      base = saved.revision;
      setCurrent({ skill: saved, access: current()?.access ?? null, projects: current()?.projects ?? null });
      const form = draft();
      options.onSaved(saved, !existing, form ? { now: form.value(), sent: value } : undefined);
      return formOf(saved);
    },
    onDeleted: options.onDeleted,
  };
};
export type SkillEditor = ReturnType<typeof createSkillEditor>;

/** A reference to add (with its name) or to change, as a v2 dialog; resolves with it, `null` to remove it, or nothing. */
const openReferenceDialog = (
  locale: string,
  skillName: string,
  reference: AiSkillReferenceInput | undefined,
  existingPaths: readonly string[],
  readOnly: boolean,
): Promise<AiSkillReferenceInput | null | undefined> =>
  new Promise((resolve) => {
    const host = document.createElement("div");
    host.className = "k2-ui";
    host.style.display = "contents";
    overlayParent().append(host);
    let stop = () => {};
    const close = (value?: AiSkillReferenceInput | null) => {
      stop();
      host.remove();
      resolve(value);
    };
    stop = render(
      (): JSX.Element => (
        <LocaleProvider locale={locale}>
          <ReferenceDialog skillName={skillName} reference={reference} existingPaths={existingPaths} readOnly={readOnly} close={close} />
        </LocaleProvider>
      ),
      host,
    );
  });

function ReferenceDialog(props: {
  skillName: string;
  reference?: AiSkillReferenceInput;
  existingPaths: readonly string[];
  readOnly: boolean;
  close: (value?: AiSkillReferenceInput | null) => void;
}) {
  const text = useAssistantText();
  const copy = useAssistantCopy();
  const locale = useLocale();
  const [name, setName] = createSignal(props.reference ? referenceName(props.reference.path) : "");
  const [content, setContent] = createSignal(props.reference?.content ?? "");
  const duplicate = () => props.existingPaths.some((path) => path !== props.reference?.path && path === referencePath(name()));
  const invalid = () => !normalizedReferenceName(name()) || duplicate();
  const remove = async () => {
    const agreed = await confirm({
      title: copy().removeFromSkill({ name: referenceName(props.reference!.path) }),
      confirm: text("Remove reference"),
      danger: true,
    });
    if (agreed) props.close(null);
  };
  return (
    <Dialog
      title={text("Extra info")}
      meta={props.skillName}
      wide
      open
      onOpenChange={(open) => !open && props.close()}
      foot={
        <>
          <Show when={props.reference && !props.readOnly}>
            <Button icon="trash" onClick={() => void remove()}>
              {text("Remove reference")}
            </Button>
          </Show>
          <Button onClick={() => props.close()}>{text(props.readOnly ? "Close" : "Cancel")}</Button>
          <Show when={!props.readOnly}>
            <Button variant="primary" disabled={invalid()} onClick={() => props.close({ path: referencePath(name()), content: content() })}>
              {text("Apply")}
            </Button>
          </Show>
        </>
      }
    >
      <Field
        label={text("Reference name")}
        hint={text("Gustav finds it under this name.")}
        error={duplicate() ? text("A reference with this name already exists.") : undefined}
      >
        <Input value={name()} maxLength={186} disabled={props.readOnly} autofocus={!props.reference} onInput={setName} />
      </Field>
      <Field label={text("Content")} hint={`${sizeOf(content(), locale())} · ${text("up to 200 KB")}`}>
        <MarkdownEditor
          font="sans"
          value={content}
          onValueChange={setContent}
          placeholder={text("Add supporting context.")}
          lines={12}
          maxLength={REFERENCE_MAX_CHARS}
          disabled={props.readOnly}
        />
      </Field>
    </Dialog>
  );
}

/** The editor's view: its line, then its sections. Placed by the settings page in its Canvas. */
export function SkillEditorView(props: { editor: SkillEditor; onBack?: () => void }) {
  const text = useAssistantText();
  const copy = useAssistantCopy();
  const locale = useLocale();
  const toast = useToast();
  const e = props.editor;
  const skill = () => e.current()?.skill;
  const form = () => e.draft()?.value();
  const set = <K extends keyof SkillForm>(key: K, value: SkillForm[K]) => e.draft()?.set(key, value);
  const name = () => form()?.name || skill()?.name || "";
  const dateOf = (iso: string) => new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  const meta = () => {
    const s = skill();
    if (!s) return e.imported ? text("Imported, not saved yet") : text("New Skill, not saved yet");
    const from = s.source ? copy().fromApp({ app: s.source.appName }) : text(s.permission === "read" ? "Shared with you" : "Your Skill");
    return `${from} · ${s.permission === "read" ? text("read only") : `${text("last changed")} ${dateOf(s.updatedAt)}`}`;
  };
  const exportZip = async () => {
    const s = skill();
    if (!s) return;
    try {
      await downloadAiSkillZip(s);
    } catch {
      toast(text("Failed to load skill"), { status: "bad", retry: () => exportZip() });
    }
  };
  const remove = async () => {
    const s = skill();
    if (!s) return;
    const agreed = await confirm({ title: copy().deleteNamed({ name: s.name }), confirm: text("Delete"), danger: true });
    if (!agreed) return;
    try {
      await assistantApi.deleteSkill(s.id);
    } catch {
      toast(text("Failed to delete skill"), { status: "bad", retry: () => remove() });
      return;
    }
    toast(text("Skill deleted"), { status: "ok" });
    e.onDeleted();
  };
  const [enabling, setEnabling] = createSignal(false);
  const [enabled, setEnabled] = createSignal<boolean>();
  const use = async (next: boolean) => {
    const s = skill();
    if (!s || enabling()) return;
    setEnabled(next);
    setEnabling(true);
    try {
      await assistantApi.setSkillEnabled(s.id, next);
    } catch {
      setEnabled(!next);
      toast(text("Failed to update skill preference"), { status: "bad" });
    } finally {
      setEnabling(false);
    }
  };
  e.settings.add({
    changes: () => {
      const draft = e.draft();
      if (!draft) return [];
      // Keep the text of instructions and reference files out of the review.
      const fields = describeChanges(draft, { name: text("Skill name"), icon: text("Skill icon") });
      if (draft.changed("description")) fields.push(text("Description"));
      if (draft.changed("instructions")) fields.push(text("Instructions"));
      if (draft.changed("manualOnly")) fields.push(text("Start only when selected"));
      if (draft.changed("references")) fields.push(text("Extra info"));
      return fields;
    },
    discard: () => e.draft()?.discard(),
    save: async () => {
      const draft = e.draft();
      if (!draft) return;
      const sent = draft.value();
      draft.saved(await e.save(sent), sent);
    },
  });
  const [editingAccess, setEditingAccess] = createSignal(!!e.access);
  const accessHeading = (heading: HTMLHeadingElement) => {
    queueMicrotask(() => {
      if (!heading.isConnected) return;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: "start" });
    });
  };
  const editReference = async (reference?: AiSkillReferenceInput) => {
    const references = form()?.references ?? skill()?.references ?? [];
    const next = await openReferenceDialog(
      locale(),
      name(),
      reference,
      references.map((item) => item.path),
      e.readOnly(),
    );
    if (next === undefined || e.readOnly()) return;
    if (next === null)
      set(
        "references",
        references.filter((item) => item.path !== reference?.path),
      );
    else if (reference)
      set(
        "references",
        references.map((item) => (item.path === reference.path ? next : item)),
      );
    else set("references", [...references, next]);
  };
  const references = () => form()?.references ?? skill()?.references ?? [];
  const permissionWord = (entry: AiSkillAccess) =>
    text(entry.permission === "admin" ? "Can manage" : entry.permission === "write" ? "Can edit" : "Can view");
  return (
    <div class="gs" data-port="">
      <Show
        when={e.creating || skill()}
        fallback={
          <p class="gs-none" role={e.failed() ? "alert" : undefined}>
            {e.failed() ? text("Could not load skill") : text("Loading skill")}{" "}
            <Show when={e.failed()}>
              <button
                type="button"
                class="gs-link"
                disabled={e.loading()}
                aria-busy={e.loading() ? "true" : undefined}
                onClick={() => e.retry()}
              >
                {text("Retry")}
              </button>
            </Show>
          </p>
        }
      >
        <div class="gs-skill-line">
          <Show when={props.onBack}>
            {(back) => <Button variant="ghost" icon="chevron-left" label={text("Back to Skills")} onClick={() => back()()} />}
          </Show>
          <Show
            when={!skill()?.source && !e.readOnly() && form()}
            fallback={
              <span class="gs-mark" aria-hidden="true">
                <i class={skill()?.source?.appIcon ?? `ti ti-${skill()?.icon ?? "sparkles"}`} />
              </span>
            }
          >
            {(value) => (
              <Menu
                icon={value().icon}
                label={text("Skill icon")}
                items={[
                  {
                    title: text("Skill icon"),
                    choice: value().icon,
                    onChoose: (icon) => set("icon", iconOf(icon)),
                    items: Object.entries(symbolNames).map(([icon, label]) => ({ value: icon, icon, label: text(label) })),
                  },
                ]}
              />
            )}
          </Show>
          <span class="gs-main gs-main--line">
            <span class="gs-nm gs-strong" title={name()}>
              {name() || text("New Skill")}
            </span>
            <span class="gs-meta" title={meta()}>
              {meta()}
            </span>
          </span>
          <Show when={skill()}>
            {(s) => (
              <>
                <Menu
                  label={`${text("Actions for")} ${s().name}`}
                  items={[
                    { label: text("Export ZIP"), icon: "download", onClick: () => void exportZip() },
                    ...(s().referenceCount === 0
                      ? [{ label: text("Download SKILL.md"), icon: "file-type-md", onClick: () => void downloadAiSkillMarkdown(s()) }]
                      : []),
                    ...(s().permission === "admin"
                      ? ["separator" as const, { label: text("Delete"), icon: "trash", danger: true, onClick: () => void remove() }]
                      : []),
                  ]}
                />
              </>
            )}
          </Show>
        </div>
        <Show when={e.imported?.skipped.length}>
          <Notice tone="note" title={text("Some files are not imported")}>
            {copy().skippedSkillFiles({ paths: e.imported!.skipped.join(", ") })}
          </Notice>
        </Show>
        <Show when={!e.readOnly() && skill()?.source}>
          {(source) => (
            <Notice tone="warn" title={copy().appSkillOverride({ app: source().appName })}>
              {text("Your changes replace the app's version for everyone until an administrator resets it.")}
            </Notice>
          )}
        </Show>
        <section class="gs-sec" aria-labelledby="gs-skill">
          <div class="gs-shead">
            <h2 id="gs-skill">{text("Skill")}</h2>
            <p class="gs-desc">
              {e.readOnly() && skill()?.source
                ? text("The app keeps this Skill up to date. You can use it or turn it off for you.")
                : text("Name and description decide when Gustav loads it.")}
            </p>
          </div>
          <div class="gs-fields">
            <Show
              when={form()}
              fallback={
                <Field label={text("Description")}>
                  <p class="gs-text">{skill()?.description}</p>
                </Field>
              }
            >
              {(values) => (
                <>
                  <Field
                    label={text("Skill name")}
                    hint={text("Lowercase letters, numbers and hyphens, as after “/” in the message field.")}
                  >
                    <Input
                      value={values().name}
                      maxLength={64}
                      placeholder="weekly-status"
                      autofocus={e.creating}
                      onInput={(value) => set("name", value)}
                    />
                  </Field>
                  <Field label={text("Description")} hint={text("Start with an action and say when it applies.")}>
                    <Input
                      multiline
                      rows={3}
                      value={values().description}
                      maxLength={1024}
                      placeholder={text("Create weekly status reports from recent work. Use when asked for progress updates.")}
                      onInput={(value) => set("description", value)}
                    />
                  </Field>
                </>
              )}
            </Show>
          </div>
        </section>
        <section class="gs-sec" aria-labelledby="gs-instructions">
          <div class="gs-shead">
            <h2 id="gs-instructions">{text("Instructions")}</h2>
            <p class="gs-desc">{text(e.readOnly() ? "How Gustav works with this Skill." : "What Gustav does once the Skill is loaded.")}</p>
          </div>
          <div class="gs-fields gs-wide">
            <Show when={form()} fallback={<Prose markdown={skill()?.instructions ?? ""} />}>
              <MarkdownEditor
                font="sans"
                value={() => form()?.instructions ?? ""}
                onValueChange={(value) => set("instructions", value)}
                placeholder={text("Explain the workflow, constraints, and expected output.")}
                lines={8}
                maxLength={100_000}
              />
            </Show>
          </div>
        </section>
        <Show when={!e.readOnly() || references().length > 0}>
          <section class="gs-sec" aria-labelledby="gs-references">
            <div class="gs-shead">
              <h2 id="gs-references">
                {text("Extra info")}
                <Show when={references().length}>{(count) => <em>{count()}</em>}</Show>
              </h2>
              <p class="gs-desc">{text("Longer material Gustav reads only when it needs it: lists, templates, examples.")}</p>
            </div>
            <div class="gs-fields gs-wide">
              <Show when={references().length > 0}>
                <ul class="gs-rows">
                  <For each={references()}>
                    {(reference) => (
                      <li class="gs-r">
                        <span class="gs-mark" aria-hidden="true">
                          <i class="ti ti-file-text" />
                        </span>
                        <span class="gs-main gs-main--line">
                          <button type="button" class="gs-nm gs-open" onClick={() => void editReference(reference)}>
                            {referenceName(reference.path)}
                          </button>
                          <span class="gs-meta">{sizeOf(reference.content, locale())}</span>
                        </span>
                        <Menu
                          label={copy().referenceAction({ name: referenceName(reference.path), readOnly: e.readOnly() })}
                          items={[
                            {
                              label: text(e.readOnly() ? "View reference" : "Edit reference"),
                              icon: e.readOnly() ? "eye" : "pencil",
                              onClick: () => void editReference(reference),
                            },
                          ]}
                        />
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
              <Show when={!e.readOnly()}>
                <div>
                  <button type="button" class="gs-btn" onClick={() => void editReference()}>
                    <i class="ti ti-plus" aria-hidden="true" />
                    {text("Add reference")}
                  </button>
                </div>
              </Show>
            </div>
          </section>
        </Show>
        <section class="gs-sec" aria-labelledby="gs-use">
          <div class="gs-shead">
            <h2 id="gs-use">{text("Use")}</h2>
            <p class="gs-desc">{text(e.readOnly() ? "What you can set for you." : "When Gustav uses it and who else may use it.")}</p>
          </div>
          <div class="gs-fields gs-wide">
            <ul class="gs-rows">
              <Show
                when={form()}
                fallback={
                  <li class="gs-r">
                    <span class="gs-main">
                      <span class="gs-nm gs-inline">{text("Use for me")}</span>
                      <span class="gs-meta">{text("Off: Gustav no longer loads it in your chats.")}</span>
                    </span>
                    <button
                      type="button"
                      role="switch"
                      class="gs-toggle"
                      aria-checked={enabled() ?? skill()?.enabled ?? true}
                      aria-label={text("Use for me")}
                      disabled={enabling()}
                      onClick={() => void use(!(enabled() ?? skill()?.enabled ?? true))}
                    />
                  </li>
                }
              >
                {(values) => (
                  <li class="gs-r">
                    <span class="gs-main">
                      <span class="gs-nm gs-inline">{text("Start only when selected")}</span>
                      <span class="gs-meta">{text("Gustav does not choose this Skill automatically. Select it with / in a message.")}</span>
                    </span>
                    <button
                      type="button"
                      role="switch"
                      class="gs-toggle"
                      aria-checked={values().manualOnly}
                      aria-label={text("Start only when selected")}
                      onClick={() => set("manualOnly", !values().manualOnly)}
                    />
                  </li>
                )}
              </Show>
              <Show when={!editingAccess()}>
                <For each={e.current()?.access ?? []}>
                  {(entry) => (
                    <li class="gs-r">
                      <span class="gs-mark" aria-hidden="true">
                        <i class={entry.principal.type === "group" ? "ti ti-users" : "ti ti-user"} />
                      </span>
                      <span class="gs-main gs-main--line">
                        <span class="gs-nm">{entry.displayName ?? text("Unknown")}</span>
                        <span class="gs-meta">{permissionWord(entry)}</span>
                      </span>
                    </li>
                  )}
                </For>
                <For each={e.current()?.projects ?? []}>
                  {(project) => (
                    <li class="gs-r">
                      <span class="gs-mark" aria-hidden="true">
                        <i class="ti ti-folder" />
                      </span>
                      <span class="gs-main gs-main--line">
                        <span class="gs-nm">{project.name ?? text("Project without access to its details")}</span>
                        <span class="gs-meta">{text("through the Project · can view and use")}</span>
                      </span>
                    </li>
                  )}
                </For>
              </Show>
            </ul>
            {/* A Skill the person manages whose grants could not be read (again): says so beside what it shows, with a
                retry that runs once at a time. */}
            <Show when={e.failed() && e.current()?.skill.permission === "admin"}>
              <p class="gs-none" role="alert">
                {text("Could not load access")}{" "}
                <button
                  type="button"
                  class="gs-link"
                  disabled={e.loading()}
                  aria-busy={e.loading() ? "true" : undefined}
                  onClick={() => e.retry()}
                >
                  {text("Retry")}
                </button>
              </p>
            </Show>
            <Show when={e.current()?.access && !editingAccess()}>
              <div>
                <Button
                  icon="users"
                  onClick={() => {
                    setEditingAccess(true);
                    e.retry();
                  }}
                >
                  {text("Manage access")}
                </Button>
              </div>
            </Show>
          </div>
        </section>
        <Show when={editingAccess() && e.current()?.access && skill()?.permission === "admin" && skill()?.id} keyed>
          {(id) => (
            <section aria-labelledby="gs-access" class="gs-sec">
              <div class="gs-shead">
                <h2 tabindex="-1" ref={accessHeading} id="gs-access">
                  {text("Manage access")}
                </h2>
              </div>
              <div class="gs-fields gs-wide">
                <AccessEditor
                  settings={e.settings}
                  target={{ type: "core.ai.skill", id }}
                  resourceName={name()}
                  initialEntries={e.current()?.access ?? undefined}
                  loadEntries={() => assistantApi.listSkillAccess(id)}
                  allowPublic={false}
                  grantAccess={(principal, permission) => assistantApi.grantSkillAccess(id, principal, permission)}
                  updateAccess={(accessId, permission) => assistantApi.updateSkillAccess(id, accessId, permission)}
                  revokeAccess={(accessId) => assistantApi.revokeSkillAccess(id, accessId)}
                  afterSave={async () => e.retry()}
                  extraSections={
                    <Show when={e.current()?.projects?.length}>
                      <SkillProjectsSection
                        projects={e.current()?.projects ?? []}
                        title={text("Access through projects")}
                        summary={text("Members of these projects can read and use this Skill. Editing permissions stay unchanged.")}
                        unnamed={text("Project without access to its details")}
                      />
                    </Show>
                  }
                />
              </div>
            </section>
          )}
        </Show>
      </Show>
    </div>
  );
}
