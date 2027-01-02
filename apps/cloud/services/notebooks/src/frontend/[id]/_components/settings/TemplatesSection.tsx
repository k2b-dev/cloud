import { mutation as mutations, query } from "@k2b/stdlib/solid";
import { toast } from "@k2b/ui";
import { Empty, Failed, Input, List, Loading, Menu, Row, Section, Setting, useLocale } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "@/api/client";
import { PAGE_TEMPLATE_NAME_MAX_LENGTH, type PageTemplateSummary } from "@/lib/page-templates";
import { buildNoteUrl } from "../../../params";
import type { Notebook } from "../sidebar/types";
import { notebookSettingsMessages } from "./messages";
import { readErrorMessage } from "./utils";

/**
 * The notebook's page templates: its own ones, which writers open, rename and delete, and the built-in ones. Saving a
 * note as a template happens on the note itself, where its text is.
 */
export function TemplatesSection(props: { settings: import("@k2b/ui/v2").Settings; notebook: Notebook; canWrite: boolean }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  // client-only: this panel mounts when the user opens settings or visits its tab.
  const templates = query.create({
    enabled: () => !isServer,
    source: () => props.notebook.id,
    load: async (notebookId, { abortSignal }): Promise<PageTemplateSummary[]> => {
      const res = await apiClient[":id"]["page-templates"].$get({ param: { id: notebookId } }, { init: { signal: abortSignal } });
      if (!res.ok) throw new Error(await readErrorMessage(res, t().templatesLoadFailed));
      return await res.json();
    },
  });
  const own = () => (templates.data() ?? []).filter((template) => !template.builtIn);
  const builtIn = () => (templates.data() ?? []).filter((template) => template.builtIn);

  const rename = mutations.create<PageTemplateSummary, { template: PageTemplateSummary; name: string }>({
    mutation: async ({ template, name }, { abortSignal }) => {
      const res = await apiClient[":id"]["page-templates"][":templateId"].$patch(
        { param: { id: props.notebook.id, templateId: template.id }, json: { name } },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) throw new Error(await readErrorMessage(res, t().templateChangeFailed));
      return await res.json();
    },
    onSuccess: () => void templates.refresh(),
    onError: (error) => toast.error(error.message),
  });
  const remove = mutations.create<PageTemplateSummary, PageTemplateSummary>({
    mutation: async (template, { abortSignal }) => {
      const res = await apiClient[":id"]["page-templates"][":templateId"].$delete(
        { param: { id: props.notebook.id, templateId: template.id } },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) throw new Error(await readErrorMessage(res, t().templateChangeFailed));
      return template;
    },
    onSuccess: (template) => {
      toast.success(t().templateDeleted({ name: template.name }));
      void templates.refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  onCleanup(() => {
    rename.abort();
    remove.abort();
  });
  const busy = () => rename.loading() || remove.loading();

  const [editing, setEditing] = createSignal<PageTemplateSummary>();
  const [name, setName] = createSignal("");
  const askRename = (template: PageTemplateSummary) => {
    setEditing(template);
    setName(template.name);
  };
  const taken = () =>
    own().some(
      (other) => other.id !== editing()?.id && other.name.toLocaleLowerCase(locale()) === name().trim().toLocaleLowerCase(locale()),
    );
  const askDelete = async (template: PageTemplateSummary) => {
    if (
      await props.settings.ask({
        title: t().deleteTemplate,
        body: t().deleteTemplateConfirm({ name: template.name }),
        confirm: t().delete,
        danger: true,
        cancel: t().cancel,
      })
    )
      void remove.mutate(template);
  };
  props.settings.add({
    changes: () => (editing() && editing()?.name !== name().trim() ? [t().templateName + " · " + editing()?.name + " → " + name()] : []),
    invalid: () => taken() || !name().trim(),
    discard: () => setEditing(undefined),
    save: async () => {
      const template = editing();
      if (!template) return;
      if ((await rename.mutate({ template, name: name().trim() })) !== "success") throw rename.error();
      setEditing(undefined);
    },
  });

  return (
    <Show
      when={templates.data()}
      fallback={
        <Show when={templates.error()} fallback={<Loading rows={3} lead="icon" />}>
          <Failed text={t().templatesNotLoaded} onRetry={() => void templates.refresh()} />
        </Show>
      }
    >
      <Show when={editing()}>
        <Setting
          name="template-name"
          label={t().templateName}
          error={taken() ? t().templateNameTaken : undefined}
          action={{ label: t().cancel, onClick: () => setEditing(undefined) }}
        >
          <Input value={name()} onInput={setName} maxLength={PAGE_TEMPLATE_NAME_MAX_LENGTH} />
        </Setting>
      </Show>
      <Section level={3} title={t().ownTemplates}>
        <Show when={own().length} fallback={<Empty quiet text={t().noOwnTemplates} />}>
          <List label={t().ownTemplates}>
            <For each={own()}>
              {(template) => (
                <Row
                  icon={template.icon.replace(/^ti ti-/, "")}
                  lines={[template.name]}
                  // A template that is a note opens in the editor, for the people who may change it.
                  {...(template.isNote && props.canWrite ? { href: buildNoteUrl(props.notebook.id, template.id, "write") } : {})}
                  end={
                    props.canWrite ? (
                      <Menu
                        label={t().templateActions({ name: template.name })}
                        items={[
                          { label: t().rename, icon: "pencil", disabled: busy() || !!editing(), onClick: () => askRename(template) },
                          {
                            label: t().delete,
                            icon: "trash",
                            danger: true,
                            disabled: busy() || !!editing(),
                            onClick: () => void askDelete(template),
                          },
                        ]}
                      />
                    ) : undefined
                  }
                />
              )}
            </For>
          </List>
        </Show>
      </Section>
      <Section level={3} title={t().builtInTemplates}>
        <List label={t().builtInTemplates}>
          <For each={builtIn()}>
            {(template) => (
              <Row
                icon={template.icon.replace(/^ti ti-/, "")}
                lines={template.description ? [template.name, template.description] : [template.name]}
              />
            )}
          </For>
        </List>
      </Section>
    </Show>
  );
}
