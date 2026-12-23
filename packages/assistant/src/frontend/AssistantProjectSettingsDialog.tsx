import type { GrantableLevel } from "@k2b/cloud/access/ui";
import { AccessEditor } from "@k2b/cloud/access/v2";
import type { AiProject, AiProjectAccess } from "@k2b/cloud/ai";
import { AiModelField } from "@k2b/cloud/ai/v2";
import { coreClient } from "@k2b/cloud/clients/core";
import { AuthenticatedPrincipalSchema, type Principal } from "@k2b/cloud/contracts";
import type { AiModelRequest, AiPeopleModels } from "@k2b/cloud/shared";
import { query } from "@k2b/stdlib/solid";
import {
  createDraft,
  createSettings,
  describeChanges,
  Failed,
  Field,
  Input,
  Loading,
  openDialog,
  SettingsDialog,
  useLocale,
} from "@k2b/ui/v2";
import { onCleanup, Show } from "solid-js";
import {
  type AssistantLiveHub,
  type AssistantLiveInvalidation,
  AssistantLiveProvider,
  matchesAssistantInvalidation,
  useAssistantLive,
} from "./assistant-live";
import { useAssistantText } from "./ui-copy";
import { assistantV2Messages } from "./v2/assistant-v2-messages";

const readError = async (response: Pick<Response, "json">, fallback: string) => {
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  return body?.message || fallback;
};

/** The models a Project can default to and who has access, read on the server for v2's settings page. */
export type AssistantProjectSettingsSeed = { models: AiPeopleModels; access: AiProjectAccess[] };

export type ProjectFields = { name: string; description: string; instructions: string; defaultModel: AiModelRequest | null };

/** Saves a Project's fields; a refused save throws with the server's reason. */
export const saveProjectFields = async (projectId: string, fields: ProjectFields, failed: string) => {
  const response = await coreClient.ai.projects[":projectId"].$patch({
    param: { projectId },
    json: {
      name: fields.name.trim(),
      description: fields.description.trim(),
      instructions: fields.instructions.trim(),
      defaultModel: fields.defaultModel,
    },
  });
  if (!response.ok) throw new Error(await readError(response, failed));
};

export const createProjectSettings = (props: {
  project: AiProject;

  /** What the server read for v2's page, so its first picture shows the models and who has access. */
  initial?: AssistantProjectSettingsSeed | null;
}) => {
  const text = useAssistantText();
  const locale = useLocale();
  const t = () => assistantV2Messages.resolve([locale()]).t;
  const project = props.project;
  const form = createSettings();
  const draft = createDraft<ProjectFields>({
    name: project.name,
    description: project.description,
    instructions: project.instructions,
    defaultModel: project.defaultModel ?? null,
  });
  const modelName = (value: AiModelRequest | null) => (!value ? text("No Project default") : "class" in value ? value.class : value.id);
  form.add({
    changes: () => [
      ...describeChanges(draft, { name: t().settingsName, description: t().settingsDescription }),
      ...(draft.changed("instructions") ? [text("Instructions")] : []),
      ...(draft.changed("defaultModel")
        ? [t().settingsModel + " · " + modelName(draft.stored().defaultModel) + " → " + modelName(draft.value().defaultModel)]
        : []),
    ],
    invalid: () => !draft.value().name.trim() || props.project.permission === "read",
    discard: draft.discard,
    save: async () => {
      const fields = draft.value();
      await saveProjectFields(project.id, fields, text("Failed to save Project"));
      draft.saved(
        { ...fields, name: fields.name.trim(), description: fields.description.trim(), instructions: fields.instructions.trim() },
        fields,
      );
    },
  });

  const models = query.create({
    source: () => props.project.id,
    ...(props.initial ? { initial: { source: props.project.id, data: props.initial.models } } : {}),
    load: async (_, { abortSignal }) => {
      const response = await coreClient.ai.models.$get({}, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(text("Models could not be loaded."));
      return (await response.json()) as AiPeopleModels;
    },
  });
  const loadEntries = async (signal: AbortSignal) => {
    const response = await coreClient.ai.projects[":projectId"].access.$get({ param: { projectId: project.id } }, { init: { signal } });
    if (!response.ok) throw new Error(await readError(response, text("Failed to load Project access")));
    return (await response.json()).access;
  };
  const access = query.create<string | null, AiProjectAccess[], AssistantLiveInvalidation>({
    source: () => (props.project.permission === "admin" ? props.project.id : null),
    ...(props.initial && props.project.permission === "admin" ? { initial: { source: props.project.id, data: props.initial.access } } : {}),
    load: async (projectId, { abortSignal }) => (projectId ? loadEntries(abortSignal) : []),
  });
  const accessOwner = new AbortController();
  onCleanup(() => accessOwner.abort());
  const accessFailed = () => text("Could not update Project access");
  const grantAccess = async (principal: Principal, permission: GrantableLevel) => {
    const response = await coreClient.ai.projects[":projectId"].access.$post(
      {
        param: { projectId: props.project.id },
        json: { principal: AuthenticatedPrincipalSchema.parse(principal), permission },
      },
      { init: { signal: accessOwner.signal } },
    );
    if (!response.ok) throw new Error(await readError(response, accessFailed()));

    return (await response.json()).access;
  };
  const updateAccess = async (accessId: string, permission: GrantableLevel) => {
    const response = await coreClient.ai.projects[":projectId"].access[":accessId"].$patch(
      {
        param: { projectId: props.project.id, accessId },
        json: { permission },
      },
      { init: { signal: accessOwner.signal } },
    );
    if (!response.ok) throw new Error(await readError(response, accessFailed()));
  };
  const revokeAccess = async (accessId: string) => {
    const response = await coreClient.ai.projects[":projectId"].access[":accessId"].$delete(
      {
        param: { projectId: props.project.id, accessId },
      },
      { init: { signal: accessOwner.signal } },
    );
    if (!response.ok) throw new Error(await readError(response, accessFailed()));
  };
  const live = useAssistantLive();
  const unregister = live.register({
    matches: matchesAssistantInvalidation(["project-detail"], { projectId: props.project.id }),
    invalidate: (invalidation) => access.invalidate(invalidation),
  });
  onCleanup(unregister);

  return { text, t, models, access, loadEntries, grantAccess, updateAccess, revokeAccess, draft, form };
};

export function ProjectAccess(props: { state: ReturnType<typeof createProjectSettings>; project: AiProject }) {
  const { access, form, text, grantAccess, updateAccess, revokeAccess } = props.state;
  return (
    <Show when={props.project.permission === "admin"}>
      <Show when={access.error()}>
        <Failed
          title={text("Access not loaded")}
          titleLevel={3}
          text={text("You can {action}.")}
          retryLabel={text("try again")}
          onRetry={() => void access.refresh()}
        />
      </Show>
      <Show when={access.data()} fallback={access.loading() ? <Loading rows={2} /> : null}>
        {(entries) => (
          <AccessEditor
            settings={form}
            target={{ type: "core.ai.project", id: props.project.id }}
            resourceName={props.project.name}
            loadEntries={props.state.loadEntries}
            initialEntries={entries()}
            allowPublic={false}
            grantAccess={grantAccess}
            updateAccess={updateAccess}
            revokeAccess={revokeAccess}
          />
        )}
      </Show>
    </Show>
  );
}

/** The side panel opens the same settings in a dialog. The full project has a linked page. */
function ProjectSettings(props: { project: AiProject; close: () => void }) {
  const state = createProjectSettings(props);
  const { draft, form, t, text, models } = state;
  const readOnly = () => props.project.permission === "read";
  return (
    <SettingsDialog
      settings={form}
      title={text("Project settings")}
      meta={draft.stored().name}
      onClose={props.close}
      tabs={[
        {
          id: "general",
          label: t().settingsGeneral,
          icon: "folder",
          content: () => (
            <>
              <Field
                name="project-name"
                label={t().settingsName}
                required
                error={!draft.value().name.trim() ? t().settingsNameRequired : undefined}
              >
                <Input value={draft.value().name} maxLength={120} disabled={readOnly()} onInput={(name) => draft.set("name", name)} />
              </Field>
              <Field name="project-description" label={t().settingsDescription}>
                <Input
                  multiline
                  rows={2}
                  maxLength={500}
                  disabled={readOnly()}
                  value={draft.value().description}
                  onInput={(value) => draft.set("description", value)}
                />
              </Field>
              <AiModelField
                label={t().settingsModel}
                noneLabel={text("No Project default")}
                state={
                  models.data() ? { status: "ready", models: models.data()! } : models.error() ? { status: "error" } : { status: "loading" }
                }
                onRetry={() => void models.refresh()}
                value={draft.value().defaultModel}
                onChange={(value) => draft.set("defaultModel", value)}
                disabled={readOnly()}
              />
            </>
          ),
        },
        {
          id: "instructions",
          label: t().projectInstructions,
          icon: "file-text",
          content: () => (
            <Field name="project-instructions" label={t().projectInstructions} hint={t().settingsInstructionsHint}>
              <Input
                multiline
                rows={10}
                maxLength={16000}
                disabled={readOnly()}
                value={draft.value().instructions}
                onInput={(value) => draft.set("instructions", value)}
              />
            </Field>
          ),
        },
        ...(props.project.permission === "admin"
          ? [
              {
                id: "access",
                label: text("Access"),
                icon: "shield",
                content: () => <ProjectAccess state={state} project={props.project} />,
              },
            ]
          : []),
      ]}
    />
  );
}

export const openAssistantProjectSettingsDialog = (project: AiProject, live: AssistantLiveHub) =>
  openDialog<void>((close) => (
    <AssistantLiveProvider value={live}>
      <ProjectSettings project={project} close={close} />
    </AssistantLiveProvider>
  ));
