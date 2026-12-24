import type { DateContext } from "@k2b/stdlib";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import {
  Combobox,
  createDraft,
  Disclosure,
  describeChanges,
  Facts,
  Failed,
  IconInput,
  Input,
  Section,
  Setting,
  type Settings,
  Text,
  useLocale,
} from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { buildNoteTitleTemplateContext, noteTitleTemplateFor, renderNoteTitleTemplate } from "@/lib/note-title-template";
import type { SidebarNote } from "../../../../lib/sidebar-tree";
import type { Notebook } from "../sidebar/types";
import { notebookSettingsMessages } from "./messages";
import type { NoteSelectOption } from "./types";
import { readErrorMessage } from "./utils";

export function GeneralSection(props: {
  notebook: Notebook;
  canWrite: boolean;
  dateConfig: DateContext;
  onNotebookChange: (notebook: Notebook) => void;
  settings: Settings;
}) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  const draft = createDraft({
    name: props.notebook.name,
    description: props.notebook.description ?? "",
    icon: props.notebook.icon ?? "",
    homepageNoteId: props.notebook.homepageNoteId ?? "",
    defaultNoteTitleTemplate: props.notebook.defaultNoteTitleTemplate,
  });
  const base = draft.stored;
  const name = () => draft.value().name;
  const setName = (value: string) => draft.set("name", value);
  const description = () => draft.value().description;
  const setDescription = (value: string) => draft.set("description", value);
  const icon = () => draft.value().icon;
  const setIcon = (value: string) => draft.set("icon", value);
  const homepageNoteId = () => draft.value().homepageNoteId;
  const setHomepageNoteId = (value: string) => draft.set("homepageNoteId", value);
  const defaultNoteTitleTemplate = () => draft.value().defaultNoteTitleTemplate;
  const setDefaultNoteTitleTemplate = (value: string) => draft.set("defaultNoteTitleTemplate", value);
  const titlePreview = createMemo(() => {
    try {
      return {
        title: renderNoteTitleTemplate(
          noteTitleTemplateFor(defaultNoteTitleTemplate(), locale()),
          buildNoteTitleTemplateContext({
            notebook: { id: props.notebook.id, name: name().trim() || props.notebook.name },
            note: { id: "ABC123", depth: 0 },
            dateConfig: props.dateConfig,
          }),
        ),
        error: null,
      };
    } catch (error) {
      return { title: null, error: error instanceof Error ? error.message : t().invalidTitleTemplate };
    }
  });

  // Only the homepage's title is needed up front; every other note is found by searching.
  const storedTitle = query.create({
    source: () => base().homepageNoteId,
    enabled: () => !!base().homepageNoteId,
    load: async (id, { abortSignal }) => {
      const response = await apiClient[":id"].notes[":noteId"].$get(
        { param: { id: props.notebook.id, noteId: id } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().loadNotesFailed);
      return { id, title: (await response.json()).title || t().untitled };
    },
  });
  const selectedLabel = () => {
    const id = homepageNoteId();
    const stored = storedTitle.data();
    return id && stored?.id === id ? stored.title : id ? "#" + id : undefined;
  };
  const [typed, setTyped] = createSignal<string>();
  /** The top level until the person types, then the notes whose title or text match, as the notebook's search finds them. */
  const fetchNotes = async (query: string, signal: AbortSignal): Promise<NoteSelectOption[]> => {
    const q = query.trim();
    const response = q
      ? await apiClient[":id"].notes.$get({ param: { id: props.notebook.id }, query: { q, per_page: "50" } }, { init: { signal } })
      : await apiClient[":id"].tree.levels.$get({ param: { id: props.notebook.id }, query: { levels: ":0:50" } }, { init: { signal } });
    if (!response.ok) throw new Error(t().loadNotesFailed);
    const payload = (await response.json()) as { data?: SidebarNote[]; levels?: Array<{ items: SidebarNote[] }> };
    return (payload.data ?? payload.levels?.[0]?.items ?? []).map((note) => ({
      id: note.id,
      label: note.title || t().untitled,
      description: `#${note.id}`,
      icon: note.lockedAt ? "ti ti-lock" : "ti ti-file-text",
    }));
  };

  const mutation = mutations.create({
    mutation: async (_input: void, { abortSignal }) => {
      if (!name().trim()) throw new Error(t().nameRequired);
      if (titlePreview().error) throw new Error(titlePreview().error!);
      const res = await apiClient[":id"].$patch(
        {
          param: { id: props.notebook.id },
          json: {
            name: name().trim(),
            description: description().trim() || null,
            icon: icon().trim() || null,
            homepageNoteId: homepageNoteId() || null,
            defaultNoteTitleTemplate: defaultNoteTitleTemplate(),
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) throw new Error(await readErrorMessage(res, t().updateFailed));
      return (await res.json()) as Notebook;
    },
    onSuccess: (next) => {
      draft.saved({
        name: next.name,
        description: next.description ?? "",
        icon: next.icon ?? "",
        homepageNoteId: next.homepageNoteId ?? "",
        defaultNoteTitleTemplate: next.defaultNoteTitleTemplate,
      });
      props.onNotebookChange(next);
    },
  });

  onCleanup(mutation.abort);
  props.settings.add({
    changes: () =>
      describeChanges(draft, {
        name: t().name,
        description: t().description,
        icon: t().icon,
        homepageNoteId: t().homepage,
        defaultNoteTitleTemplate: t().defaultTitle,
      }),
    invalid: () => !props.canWrite || !name().trim() || !!titlePreview().error,
    discard: () => {
      draft.discard();
      setTyped(undefined);
    },
    save: async () => {
      if ((await mutation.mutate(undefined)) !== "success") throw mutation.error();
    },
  });
  return (
    <>
      <Setting required name="name" label={t().name} error={!name().trim() ? t().nameRequired : undefined}>
        <Input label={t().name} value={name()} onInput={setName} disabled={!props.canWrite} />
      </Setting>
      <Setting name="description" label={t().description}>
        <Input
          value={description()}
          onInput={setDescription}
          multiline
          rows={1}
          placeholder={t().descriptionPlaceholder}
          disabled={!props.canWrite}
        />
      </Setting>
      <Setting name="icon" label={t().icon}>
        <IconInput value={icon()} onChange={(value) => setIcon(value ?? "")} placeholder={t().searchIcons} disabled={!props.canWrite} />
      </Setting>
      <Section title={t().notes}>
        <Setting name="homepage" label={t().homepage} hint={t().homepageDescription}>
          <Combobox
            label={t().homepage}
            value={typed() ?? selectedLabel() ?? ""}
            allowCustom={false}
            minChars={0}
            limit={50}
            onChange={(text, item) => {
              setTyped(text);
              if (item) {
                setHomepageNoteId(item.value);
              }
            }}
            onClear={() => {
              setTyped(undefined);
              setHomepageNoteId("");
            }}
            load={async (query, { signal, limit }) => ({
              items: (await fetchNotes(query, signal))
                .slice(0, limit)
                .map((note) => ({ label: note.label, value: note.id, meta: note.description })),
            })}
            placeholder={t().selectNote}
            disabled={!props.canWrite}
          />
        </Setting>
        <Show when={storedTitle.error() && homepageNoteId() && homepageNoteId() === base().homepageNoteId && typed() === undefined}>
          <Failed
            title={t().homepageNotLoadedTitle}
            titleLevel={4}
            text={t().tryAgainOffer}
            retryLabel={t().tryAgain}
            onRetry={() => void storedTitle.refresh()}
          />
        </Show>
        <Setting
          name="template"
          required
          label={t().defaultTitle}
          hint={t().defaultTitleDescription}
          error={titlePreview().error ?? undefined}
        >
          <Input
            multiline
            rows={1}
            value={defaultNoteTitleTemplate()}
            onInput={setDefaultNoteTitleTemplate}
            disabled={!props.canWrite}
            maxLength={2000}
          />
        </Setting>
        <Text muted>
          {t().preview} · {titlePreview().title ?? t().unavailable}
        </Text>
        <Disclosure title={t().variables}>
          <Text muted>{t().variableExample}</Text>
          <Facts
            items={[
              { label: "notebook.name", value: t().notebookName },
              { label: "notebook.id", value: t().notebookId },
              { label: "note.id", value: t().noteId },
              { label: "note.depth", value: t().noteDepth },
              { label: "parent.exists", value: t().hasParent },
              { label: "parent.title", value: t().parentTitle },
              { label: "parent.id", value: t().parentId },
              { label: "parent.path", value: t().parentPath },
              { label: "date", value: t().creationDate },
              { label: "time", value: t().creationTime },
              { label: "datetime", value: t().creationDateTime },
              { label: "timezone", value: t().creationZone },
            ]}
          />
        </Disclosure>
      </Section>
      <Show when={!props.canWrite}>
        <Text muted>{t().readOnlySettings}</Text>
      </Show>
    </>
  );
}
