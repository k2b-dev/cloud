import { mutation as mutations, query } from "@k2b/stdlib/solid";
import {
  Button,
  IconButton,
  InlineGuidance,
  MarkdownEditor,
  NoticeCard,
  PanelDialog,
  SettingsCollection,
  SettingsGroup,
  TextInput,
  toast,
  useLocale,
} from "@k2b/ui";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import { describeIgnoredMailboxCss } from "../../compose-formatting-messages";
import {
  type ComposeFormattingWarning,
  type ComposeSignatureDefault,
  type ComposeTemplate,
  type ComposeTemplateKind,
  type ComposeTemplateScope,
  composeTemplateVariables,
  type MailboxComposeStyle,
  type SenderIdentity,
} from "../../contracts";
import { readApiError } from "./api-response";
import { emailDesignPreviewDocument } from "./email-design-preview-document";
import MailboxLogoSettings from "./MailboxLogoSettings";
import { MailDefaultChoice, MailSettingsSelect, useMailSettings } from "./MailSettingsControls";
import { mailSettingsMessages } from "./mail-settings-messages";

const TEMPLATE_VARIABLES = Object.keys(composeTemplateVariables);

/** One notice about the saved design; it stays the same while the CSS is edited, so nothing moves. */
function IgnoredDesignNotice(props: { warnings: ComposeFormattingWarning[] }) {
  const locale = useLocale();
  return (
    <Show when={describeIgnoredMailboxCss(props.warnings, locale())}>
      {(notice) => (
        <InlineGuidance tone="warning" icon="ti ti-alert-triangle">
          {notice()}
        </InlineGuidance>
      )}
    </Show>
  );
}

/** The save met a newer version. The editor shows both and waits for the person's choice. */
class VersionConflict extends Error {}

function VersionChoice(props: { message: string; current: string; load: () => void; overwrite: () => void }) {
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  return (
    <div class="flex min-w-0 flex-col gap-2">
      <NoticeCard
        tone="warning"
        role="alert"
        actions={
          <>
            <Button variant="secondary" size="sm" type="button" onClick={() => props.load()}>
              {messages().loadCurrentVersion}
            </Button>
            <Button variant="secondary" size="sm" type="button" onClick={() => props.overwrite()}>
              {messages().useOwnVersion}
            </Button>
          </>
        }
      >
        {props.message}
      </NoticeCard>
      <p class="m-0 text-sm font-medium">{messages().currentVersion}</p>
      <pre
        class="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-words text-sm"
        role="group"
        tabIndex={0}
        aria-label={messages().currentVersion}
      >
        {props.current.trim() ? props.current : messages().emptyVersion}
      </pre>
    </div>
  );
}

function ComposeTemplateEditor(props: {
  mailboxId: string;
  template: ComposeTemplate | null;
  canCreateMailboxTemplate: boolean;
  close: () => void;
  onSaved: (template: ComposeTemplate) => void;
  onArchive: (template: ComposeTemplate) => Promise<boolean>;
  reloadTemplate: (templateId: string) => Promise<ComposeTemplate | null>;
}) {
  const settings = useMailSettings();
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const [kind, setKind] = createSignal<ComposeTemplateKind>(props.template?.kind ?? "snippet");
  const [scope, setScope] = createSignal<ComposeTemplateScope>(
    props.template?.scope ?? (props.canCreateMailboxTemplate ? "mailbox" : "private"),
  );
  const [name, setName] = createSignal(props.template?.name ?? "");
  const [shortcut, setShortcut] = createSignal(props.template?.shortcut ?? "");
  const [body, setBody] = createSignal(props.template?.body ?? "");
  const [baselineTemplate, setBaselineTemplate] = createSignal(props.template);
  const [conflict, setConflict] = createSignal<ComposeTemplate>();
  const baseline = () =>
    JSON.stringify({
      kind: baselineTemplate()?.kind ?? "snippet",
      scope: baselineTemplate()?.scope ?? (props.canCreateMailboxTemplate ? "mailbox" : "private"),
      name: baselineTemplate()?.name ?? "",
      shortcut: baselineTemplate()?.shortcut ?? "",
      body: baselineTemplate()?.body ?? "",
    });
  const dirty = () => JSON.stringify({ kind: kind(), scope: scope(), name: name(), shortcut: shortcut(), body: body() }) !== baseline();
  const closeSafely = async () => {
    if (!save.loading() && (await settings.discard(dirty))) props.close();
  };

  const save = mutations.create<ComposeTemplate, void>({
    mutation: async (_input, { abortSignal }) => {
      const response = props.template
        ? await apiClient.mailboxes[":mailboxId"]["compose-templates"][":templateId"].$patch(
            {
              param: { mailboxId: props.mailboxId, templateId: props.template.id },
              json: {
                expectedRevision: conflict()?.revision ?? baselineTemplate()?.revision ?? props.template.revision,
                name: name().trim(),
                shortcut: shortcut().trim().toLowerCase(),
                body: body(),
              },
            },
            { init: { signal: abortSignal } },
          )
        : await apiClient.mailboxes[":mailboxId"]["compose-templates"].$post(
            {
              param: { mailboxId: props.mailboxId },
              json: {
                kind: kind(),
                scope: scope(),
                name: name().trim(),
                shortcut: shortcut().trim().toLowerCase(),
                body: body(),
              },
            },
            { init: { signal: abortSignal } },
          );
      if (!response.ok) {
        if (response.status === 409 && props.template) {
          const current = await props.reloadTemplate(props.template.id);
          // Without the newer version there is nothing to compare; the next save asks again.
          if (!current || current.revision === baselineTemplate()?.revision)
            throw new Error(await readApiError(response, messages().failedSaveComposeTemplate));
          setConflict(current);
          throw new VersionConflict(messages().templateConflict);
        }
        throw new Error(await readApiError(response, messages().failedSaveComposeTemplate));
      }
      return response.json();
    },
    onSuccess: (template) => {
      props.onSaved(template);
      toast.success(props.template ? messages().templateUpdated : messages().templateCreated);
      props.close();
    },
    onError: (error) => {
      if (!(error instanceof VersionConflict)) toast.error(error.message, { title: messages().writing });
    },
  });
  onCleanup(() => save.abort());

  return (
    <PanelDialog>
      <PanelDialog.Header
        title={
          props.template
            ? messages().editTemplateKind({ kind: props.template.kind === "signature" ? messages().signature : messages().snippet })
            : messages().newComposeTemplate
        }
        subtitle={messages().templateSubtitle}
        icon={kind() === "signature" ? "ti ti-signature" : "ti ti-bolt"}
        close={() => void closeSafely()}
      />
      <PanelDialog.Body>
        <div class="contents" inert={save.loading()}>
          <Show when={conflict()}>
            {(current) => (
              <VersionChoice
                message={messages().templateConflict}
                current={`${current().name} · /${current().shortcut}\n${current().body}`}
                load={() => {
                  setName(current().name);
                  setShortcut(current().shortcut);
                  setBody(current().body);
                  setBaselineTemplate(current());
                  setConflict(undefined);
                }}
                overwrite={() => void save.mutate()}
              />
            )}
          </Show>
          <PanelDialog.Section title={messages().template} subtitle={messages().templateInsertDescription} icon="ti ti-template">
            <Show when={!props.template}>
              <div class="grid gap-3 sm:grid-cols-2">
                <MailSettingsSelect
                  label={messages().type}
                  description={messages().templateTypeDescription}
                  value={kind}
                  onValueChange={(value) => setKind(value === "signature" ? "signature" : "snippet")}
                  options={[
                    { id: "snippet", label: messages().snippet, icon: "ti ti-bolt" },
                    { id: "signature", label: messages().signature, icon: "ti ti-signature" },
                  ]}
                />
                <MailSettingsSelect
                  label={messages().visibility}
                  description={messages().visibilityDescription}
                  value={scope}
                  onValueChange={(value) => setScope(value === "mailbox" ? "mailbox" : "private")}
                  options={[
                    { id: "private", label: messages().private, icon: "ti ti-lock" },
                    ...(props.canCreateMailboxTemplate ? [{ id: "mailbox", label: messages().mailbox, icon: "ti ti-users" }] : []),
                  ]}
                />
              </div>
            </Show>
            <div class="grid gap-3 sm:grid-cols-2">
              <TextInput
                label={messages().name}
                description={messages().templateNameDescription}
                value={name}
                onValueChange={setName}
                required
              />
              <TextInput
                label={messages().shortcut}
                description={
                  kind() === "signature"
                    ? messages().signatureShortcutDescription
                    : messages().shortcutDescription({ shortcut: shortcut() || messages().shortcutExample })
                }
                value={shortcut}
                onValueChange={setShortcut}
                prefix="/"
                required
              />
            </div>
            <div>
              <p class="mb-1 text-sm font-medium text-primary">{messages().content}</p>
              <p class="mb-2 text-xs text-dimmed">{messages().templateContentDescription}</p>
              <MarkdownEditor value={body} onValueChange={setBody} lines={14} aria-label={messages().templateContent} spellcheck />
            </div>
            <div class="flex flex-col gap-1.5">
              <div class="flex flex-wrap gap-1.5" role="group" aria-label={messages().availableComposeVariables}>
                <For each={TEMPLATE_VARIABLES}>
                  {(variable) => (
                    <button
                      type="button"
                      class="chip text-xs"
                      onClick={() => setBody((value) => `${value}${value && !value.endsWith("\n") ? " " : ""}{{ ${variable} }}`)}
                    >
                      {variable}
                    </button>
                  )}
                </For>
              </div>
              <p class="text-xs text-dimmed">{messages().logoVariableHint}</p>
            </div>
          </PanelDialog.Section>
        </div>
      </PanelDialog.Body>
      <PanelDialog.Footer>
        <Show when={props.template} fallback={<span />}>
          {(template) => (
            <Button
              variant="danger"
              size="sm"
              type="button"
              disabled={save.loading()}
              onClick={() => void props.onArchive(template()).then((archived) => archived && props.close())}
            >
              <i class="ti ti-archive" aria-hidden="true" />
              {messages().archiveAction}
            </Button>
          )}
        </Show>
        <div class="flex items-center gap-2">
          <Button variant="ghost" size="sm" type="button" disabled={save.loading()} onClick={() => void closeSafely()}>
            {messages().cancel}
          </Button>
          <Button
            size="sm"
            type="button"
            disabled={save.loading() || Boolean(conflict()) || !name().trim() || !shortcut().trim() || !body().trim()}
            onClick={() => save.mutate()}
          >
            <i class={`ti ${save.loading() ? "ti-loader-2 animate-spin" : "ti-device-floppy"}`} aria-hidden="true" />
            {messages().saveTemplate}
          </Button>
        </div>
      </PanelDialog.Footer>
    </PanelDialog>
  );
}

function EmailDesignEditor(props: {
  mailboxId: string;
  style: MailboxComposeStyle;
  close: () => void;
  onSaved: (style: MailboxComposeStyle) => void;
}) {
  const settings = useMailSettings();
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const [customCss, setCustomCss] = createSignal(props.style.customCss);
  const [baseline, setBaseline] = createSignal(props.style);
  const [conflict, setConflict] = createSignal<MailboxComposeStyle>();
  const dirty = () => customCss() !== baseline().customCss;
  const closeSafely = async () => {
    if (!save.loading() && (await settings.discard(dirty))) props.close();
  };
  const save = mutations.create<MailboxComposeStyle, void>({
    mutation: async (_input, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["compose-style"].$put(
        {
          param: { mailboxId: props.mailboxId },
          json: { expectedRevision: conflict()?.revision ?? baseline().revision, customCss: customCss() },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) {
        if (response.status === 409) {
          const currentResponse = await apiClient.mailboxes[":mailboxId"]["compose-style"].$get(
            { param: { mailboxId: props.mailboxId } },
            { init: { signal: abortSignal } },
          );
          if (!currentResponse.ok) throw new Error(await readApiError(currentResponse, messages().failedSaveEmailDesign));
          setConflict(await currentResponse.json());
          throw new VersionConflict(messages().emailDesignConflict);
        }
        throw new Error(await readApiError(response, messages().failedSaveEmailDesign));
      }
      return response.json();
    },
    onSuccess: (style) => {
      props.onSaved(style);
      toast.success(messages().emailDesignSaved);
      props.close();
    },
    onError: (error) => {
      if (!(error instanceof VersionConflict)) toast.error(error.message, { title: messages().writing });
    },
  });
  onCleanup(() => save.abort());

  return (
    <PanelDialog>
      <PanelDialog.Header
        title={messages().emailDesign}
        subtitle={messages().emailDesignSubtitle}
        icon="ti ti-palette"
        close={() => void closeSafely()}
      />
      <PanelDialog.Body>
        <div class="contents" inert={save.loading()}>
          <Show when={conflict()}>
            {(current) => (
              <VersionChoice
                message={messages().emailDesignConflict}
                current={current().customCss}
                load={() => {
                  setCustomCss(current().customCss);
                  setBaseline(current());
                  props.onSaved(current());
                  setConflict(undefined);
                }}
                overwrite={() => void save.mutate()}
              />
            )}
          </Show>
          <PanelDialog.Section title={messages().cssAndPreview} subtitle={messages().cssAndPreviewDescription} icon="ti ti-code">
            <IgnoredDesignNotice warnings={props.style.formattingWarnings} />
            <div class="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
              <TextInput
                label={messages().mailboxCss}
                description={messages().unsavedPreviewDescription}
                value={customCss}
                onValueChange={setCustomCss}
                multiline
                lines={16}
                monospace
                placeholder=".mail-content { color: #18181b; }"
              />
              <div class="flex min-w-0 flex-col">
                <p class="mb-1 text-sm font-medium text-primary">{messages().preview}</p>
                <p class="mb-1 text-xs text-dimmed">{messages().unsavedPreviewDescription}</p>
                <iframe
                  title={messages().mailboxEmailDesignPreview}
                  sandbox=""
                  class="paper min-h-[22rem] w-full flex-1 bg-white"
                  srcdoc={emailDesignPreviewDocument(customCss(), {
                    heading: messages().previewHeading,
                    greeting: messages().previewGreeting,
                    body: messages().previewBody,
                    quote: messages().previewQuote,
                    closing: messages().previewClosing,
                    team: messages().previewTeam,
                  })}
                />
              </div>
            </div>
          </PanelDialog.Section>
        </div>
      </PanelDialog.Body>
      <PanelDialog.Footer>
        <span />
        <div class="flex items-center gap-2">
          <Button variant="ghost" size="sm" type="button" disabled={save.loading()} onClick={() => void closeSafely()}>
            {messages().cancel}
          </Button>
          <Button size="sm" type="button" disabled={save.loading() || Boolean(conflict()) || !dirty()} onClick={() => save.mutate()}>
            <i class={`ti ${save.loading() ? "ti-loader-2 animate-spin" : "ti-device-floppy"}`} aria-hidden="true" />
            {messages().saveEmailDesign}
          </Button>
        </div>
      </PanelDialog.Footer>
    </PanelDialog>
  );
}

export default function MailComposeSettings(props: {
  mailboxId: string;
  permission: "write" | "admin";
  initialTemplates: ComposeTemplate[];
  initialDefaults: ComposeSignatureDefault[];
  initialStyle: MailboxComposeStyle;
  identities: SenderIdentity[];
  onTemplatesChange?: (templates: ComposeTemplate[]) => void;
}) {
  const settings = useMailSettings();
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const [style, setStyle] = createSignal(props.initialStyle);
  const templateQuery = query.create({
    source: () => props.mailboxId,
    initial: { source: props.mailboxId, data: props.initialTemplates },
    load: async (mailboxId, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["compose-templates"].$get(
        { param: { mailboxId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedReloadComposeTemplates));
      return response.json();
    },
  });
  const defaultQuery = query.create({
    source: () => props.mailboxId,
    initial: { source: props.mailboxId, data: props.initialDefaults },
    load: async (mailboxId, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["compose-signature-defaults"].$get(
        { param: { mailboxId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedReloadSignatureDefaults));
      return response.json();
    },
  });
  const templates = () => templateQuery.data() ?? [];
  const defaults = () => defaultQuery.data() ?? [];
  const signatures = createMemo(() => templates().filter((template) => template.kind === "signature"));

  const reloadTemplates = async (): Promise<ComposeTemplate[]> => {
    await templateQuery.invalidate();
    const next = templates();
    props.onTemplatesChange?.(next);
    return next;
  };

  const replaceTemplate = () => void reloadTemplates().catch((error) => toast.error(error.message, { title: messages().writing }));

  const openTemplate = (template: ComposeTemplate | null = null) =>
    settings.detail<void>((close) => (
      <ComposeTemplateEditor
        mailboxId={props.mailboxId}
        template={template}
        canCreateMailboxTemplate={props.permission === "admin"}
        close={() => close()}
        onSaved={replaceTemplate}
        onArchive={archiveTemplate}
        reloadTemplate={async (templateId) => (await reloadTemplates()).find((template) => template.id === templateId) ?? null}
      />
    ));

  const archiveTemplateMutation = mutations.create<boolean, ComposeTemplate>({
    mutation: async (template, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["compose-templates"][":templateId"].$delete(
        {
          param: { mailboxId: props.mailboxId, templateId: template.id },
          json: { expectedRevision: template.revision },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) {
        if (response.status === 409) {
          await Promise.all([templateQuery.invalidate(), defaultQuery.invalidate()]);
          throw new Error(messages().archivedTemplateConflict);
        }
        throw new Error(await readApiError(response, messages().failedArchiveComposeTemplate));
      }
      try {
        await Promise.all([templateQuery.invalidate(), defaultQuery.invalidate()]);
        props.onTemplatesChange?.(templates());
      } catch (error) {
        void toast.error(error instanceof Error ? error.message : messages().composeTemplatesRefreshFailed, {
          title: messages().templateArchived,
        });
      }
      return true;
    },
    onSuccess: () => toast.success(messages().templateArchived),
    onError: (error) => toast.error(error.message, { title: messages().writing }),
  });

  const archiveTemplate = async (template: ComposeTemplate) => {
    const confirmed = await settings.confirm(messages().archiveTemplateDescription, {
      title: messages().archiveNamedTemplate({ name: template.name }),
      confirmText: messages().archiveAction,
    });
    if (!confirmed) return false;
    return (await archiveTemplateMutation.mutate(template)) === "success" && archiveTemplateMutation.data() === true;
  };

  const setDefaultMutation = mutations.create<void, { identity: SenderIdentity; scope: "private" | "mailbox"; templateId: string }>({
    mutation: async ({ identity, scope, templateId }, { abortSignal }) => {
      const current = defaults().find(
        (item) => item.senderIdentityId === identity.id && (scope === "private" ? item.userId !== null : item.userId === null),
      );
      const response = await apiClient.mailboxes[":mailboxId"]["sender-identities"][":senderIdentityId"]["compose-signature-default"].$put(
        {
          param: { mailboxId: props.mailboxId, senderIdentityId: identity.id },
          json: { scope, templateId: templateId || null, expectedRevision: current?.revision ?? null },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) {
        if (response.status === 409) {
          await defaultQuery.invalidate();
          throw new Error(messages().signatureDefaultConflict);
        }
        throw new Error(await readApiError(response, messages().failedUpdateSignatureDefault));
      }
      try {
        await defaultQuery.invalidate();
      } catch (error) {
        void toast.error(error instanceof Error ? error.message : messages().signatureDefaultsRefreshFailed, {
          title: messages().signatureDefaultUpdated,
        });
      }
    },
    onSuccess: () => toast.success(messages().signatureDefaultUpdated),
    onError: (error) => toast.error(error.message, { title: messages().writing }),
  });

  const setDefault = async (identity: SenderIdentity, scope: "private" | "mailbox", templateId: string) => {
    if ((await setDefaultMutation.mutate({ identity, scope, templateId })) !== "success") throw setDefaultMutation.error();
  };

  onCleanup(() => {
    archiveTemplateMutation.abort();
    setDefaultMutation.abort();
  });

  const openEmailDesign = () =>
    settings.detail<void>((close) => (
      <EmailDesignEditor mailboxId={props.mailboxId} style={style()} close={() => close()} onSaved={setStyle} />
    ));

  return (
    <div class="flex flex-col gap-6">
      <SettingsCollection
        title={messages().signaturesAndSnippets}
        description={messages().signaturesAndSnippetsDescription}
        empty={messages().noSignaturesOrSnippets}
      >
        <SettingsCollection.Action>
          <Button variant="secondary" size="sm" type="button" class="shrink-0" onClick={() => void openTemplate()}>
            <i class="ti ti-plus" aria-hidden="true" /> {messages().addTemplate}
          </Button>
        </SettingsCollection.Action>
        <For each={templates()}>
          {(template) => (
            <SettingsCollection.Item
              title={template.name}
              description={`/${template.shortcut}`}
              icon={<i class={`ti ${template.kind === "signature" ? "ti-signature" : "ti-bolt"}`} aria-hidden="true" />}
            >
              <SettingsCollection.Item.Status>
                <span class="chip text-xs">{template.kind === "signature" ? messages().signature : messages().snippet}</span>
                <span class="chip text-xs">{template.scope === "mailbox" ? messages().mailbox : messages().private}</span>
              </SettingsCollection.Item.Status>
              <Show when={template.scope === "private" || props.permission === "admin"}>
                <SettingsCollection.Item.Actions>
                  <IconButton
                    type="button"
                    label={messages().editNamed({ name: template.name })}
                    onClick={() => void openTemplate(template)}
                  >
                    <i class="ti ti-pencil" aria-hidden="true" />
                  </IconButton>
                </SettingsCollection.Item.Actions>
              </Show>
            </SettingsCollection.Item>
          )}
        </For>
      </SettingsCollection>

      <Show when={signatures().length > 0 && props.identities.length > 0}>
        <SettingsGroup title={messages().mySignatureOverrides} description={messages().mySignatureOverridesDescription}>
          <div class="flex flex-col gap-3">
            <For each={props.identities.filter((identity) => identity.status === "verified")}>
              {(identity) => {
                const privateDefault = () =>
                  defaults().find((item) => item.senderIdentityId === identity.id && item.userId !== null)?.templateId ?? "";
                return (
                  <MailDefaultChoice
                    label={messages().mySignature({ name: identity.label })}
                    description={messages().overrideIdentitySignature({ address: identity.fromAddress })}
                    value={privateDefault()}
                    labelOf={(id) => signatures().find((signature) => signature.id === id)?.name ?? "—"}
                    save={(value) => setDefault(identity, "private", value)}
                    disabled={setDefaultMutation.loading()}
                    options={signatures().map((template) => ({
                      id: template.id,
                      label: template.name,
                      description: template.scope === "mailbox" ? messages().mailboxSignature : messages().privateSignature,
                    }))}
                    clearable
                  />
                );
              }}
            </For>
          </div>
        </SettingsGroup>
      </Show>

      <Show when={props.permission === "admin"}>
        <SettingsGroup title={messages().emailDesign} description={messages().emailDesignDescription}>
          <SettingsGroup.Action>
            <Button variant="secondary" size="sm" type="button" class="shrink-0" onClick={() => void openEmailDesign()}>
              <i class="ti ti-palette" aria-hidden="true" />
              {messages().editDesign}
            </Button>
          </SettingsGroup.Action>
          <IgnoredDesignNotice warnings={style().formattingWarnings} />
        </SettingsGroup>
      </Show>

      <MailboxLogoSettings mailboxId={props.mailboxId} canManage={props.permission === "admin"} />
    </div>
  );
}
