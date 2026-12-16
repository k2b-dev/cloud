import { AccessEditor } from "@k2b/cloud/access/v2";
import { mutation } from "@k2b/stdlib/solid";
import { toast } from "@k2b/ui";
import {
  Button,
  createDraft,
  createSettings,
  describeChanges,
  Field,
  Input,
  Notice,
  Section,
  Select,
  Setting,
  SettingsDialog,
  useLocale,
} from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { ConfigurableFolderRole, FolderDisplay, Mailbox } from "../../contracts";
import type { MailboxSettingsContext } from "../../settings-context";
import { readApiError } from "./api-response";
import { codeSummaryText, MailboxDeleteDialog, type MailboxDeleteOutcome } from "./MailboxDeleteDialog";
import MailCalendarSettings from "./MailCalendarSettings";
import MailComposeSettings from "./MailComposeSettings";
import { MailConnectionSettings } from "./MailConnectionSettings";
import MailFolderSettings from "./MailFolderSettings";
import { MailIdentitySettings } from "./MailIdentitySettings";
import MailOrganizationSettings from "./MailOrganizationSettings";
import { readMailUserPreferences, writeMailUserPreferences } from "./MailSettingsStore";
import { mailSettingsMessages } from "./mail-settings-messages";
import { mailboxAccessLevels, mailboxAccessScope } from "./mailbox-access-levels";

const normalizeInitialTab = (tab: string | undefined, canWrite: boolean, canAdmin: boolean, hasCalendar: boolean): string => {
  const aliases: Record<string, string> = {
    preferences: "writing",
    compose: "writing",
    general: "mailbox",
    connections: "delivery",
    identities: "identity",
  };
  const requested = aliases[tab ?? ""] ?? tab;
  const allowed = new Set([
    "reading",
    "organization",
    ...(canWrite ? ["writing"] : []),
    ...(canAdmin ? ["mailbox", "identity", "delivery", "folders", "access", "danger", ...(hasCalendar ? ["calendar"] : [])] : []),
  ]);
  if (requested && allowed.has(requested)) return requested;
  return canAdmin ? "mailbox" : canWrite ? "writing" : "reading";
};

export default function MailboxSettings(props: {
  context: MailboxSettingsContext;
  initialTab?: string;
  currentUserEmail: string | null;
  reloading: boolean;
  reloadError?: string;
  onReload: () => Promise<void>;
  onContextChange: (update: (context: MailboxSettingsContext) => MailboxSettingsContext) => void;
  onWorkspaceChange: () => void;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const canWrite = () => props.context.permission === "write" || props.context.permission === "admin";
  const canAdmin = () => props.context.permission === "admin";
  const admin = () => props.context.admin!;
  const settings = createSettings();
  const mailboxId = props.context.mailbox.id;
  const { readingFormat, composeFormat, undoSeconds } = readMailUserPreferences(mailboxId);
  const preferences = createDraft({ readingFormat, composeFormat, undoSeconds });
  const fields = (mailbox: Mailbox) => ({
    name: mailbox.name,
    description: mailbox.description ?? "",
    internalDomains: mailbox.composeSafety.internalDomains.join(", "),
    largeRecipientThreshold: mailbox.composeSafety.largeRecipientThreshold,
  });
  const draft = createDraft(fields(props.context.mailbox));
  const name = () => draft.value().name;
  const description = () => draft.value().description;
  const internalDomains = () => draft.value().internalDomains;
  const largeRecipientThreshold = () => draft.value().largeRecipientThreshold;
  const [childDirtyStates, setChildDirtyStates] = createSignal<Record<string, boolean>>({});

  const healthPresentation = createMemo(() => {
    const health = props.context.mailbox.health;
    if (health === "active") return null;
    if (health === "paused")
      return { title: messages().healthPausedTitle, message: messages().healthPausedMessage, tone: "warning" as const };
    if (health === "degraded") {
      const timedOut =
        props.context.mailbox.healthReason?.toLowerCase().includes("failed to establish connection in required time") === true;
      return timedOut
        ? { title: messages().healthSlowTitle, message: messages().healthSlowMessage, tone: "warning" as const }
        : { title: messages().healthDegradedTitle, message: messages().healthDegradedMessage, tone: "warning" as const };
    }
    if (health === "auth_required")
      return { title: messages().healthAuthTitle, message: messages().healthAuthMessage, tone: "warning" as const };
    if (health === "connection_required" || health === "disconnected") {
      return {
        title: messages().healthConnectTitle,
        message: health === "connection_required" ? messages().healthConnectionRequiredMessage : messages().healthDisconnectedMessage,
        tone: "warning" as const,
      };
    }
    if (health === "verifying")
      return { title: messages().healthVerifyingTitle, message: messages().healthVerifyingMessage, tone: "info" as const };
    if (health === "bootstrapping")
      return { title: messages().healthBootstrappingTitle, message: messages().healthBootstrappingMessage, tone: "info" as const };
    return { title: messages().healthReconnectingTitle, message: messages().healthReconnectingMessage, tone: "info" as const };
  });
  // The service and the database accept 1 to 160 characters.
  const mailboxNameError = () =>
    !name().trim() ? messages().nameRequired : name().trim().length > 160 ? messages().mailboxNameTooLong : undefined;
  const setChildDirty = (key: string, dirty: boolean) =>
    setChildDirtyStates((current) => (current[key] === dirty ? current : { ...current, [key]: dirty }));
  settings.add({
    changes: () =>
      describeChanges(preferences, {
        readingFormat: messages().defaultMessageFormat,
        composeFormat: messages().composeFormat,
        undoSeconds: messages().undoSendWindow,
      }),
    discard: preferences.discard,
    invalid: () => preferences.value().undoSeconds < 0 || preferences.value().undoSeconds > 60,
    save: async () => {
      const values = preferences.value();
      const saved = writeMailUserPreferences(mailboxId, {
        ...(preferences.changed("composeFormat") ? { composeFormat: values.composeFormat } : {}),
        ...(preferences.changed("readingFormat") ? { readingFormat: values.readingFormat } : {}),
        ...(preferences.changed("undoSeconds") ? { undoSeconds: values.undoSeconds } : {}),
      });
      preferences.saved({ readingFormat: saved.readingFormat, composeFormat: saved.composeFormat, undoSeconds: saved.undoSeconds });
    },
  });
  const saveMailboxSettings = mutation.create<Mailbox, void>({
    mutation: async (_input, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"].$patch(
        {
          param: { mailboxId: props.context.mailbox.id },
          json: {
            name: name().trim(),
            description: description().trim() || null,
            composeSafety: {
              internalDomains: [
                ...new Set(
                  internalDomains()
                    .split(/[,\s]+/u)
                    .map((domain) => domain.trim().toLowerCase())
                    .filter(Boolean),
                ),
              ],
              largeRecipientThreshold: largeRecipientThreshold(),
            },
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedUpdateMailboxSettings));
      return response.json();
    },
    onSuccess: (mailbox) => {
      draft.saved(fields(mailbox));
      props.onContextChange((context) => ({ ...context, mailbox }));
      toast.success(messages().mailboxSettingsSaved);
      props.onWorkspaceChange();
    },
  });

  const updateFolderRole = mutation.create<
    { role: ConfigurableFolderRole; folderId: string },
    { role: ConfigurableFolderRole; folderId: string }
  >({
    mutation: async (input, { abortSignal }) => {
      const route = apiClient.mailboxes[":mailboxId"]["folder-roles"][":role"];
      const param = { mailboxId: props.context.mailbox.id, role: input.role };
      const response = input.folderId
        ? await route.$put({ param, json: { folderId: input.folderId } }, { init: { signal: abortSignal } })
        : await route.$delete({ param }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readApiError(response, messages().failedUpdateFolderRole));
      return input;
    },
    onSuccess: ({ role, folderId }) => {
      props.onContextChange((context) =>
        context.admin
          ? {
              ...context,
              admin: {
                ...context.admin,
                folders: context.admin.folders.map((folder) => {
                  const configuredRole = folder.id === folderId ? role : folder.configuredRole === role ? null : folder.configuredRole;
                  // The effective role follows the mapping, like the server's, so icons and standard names follow it too.
                  return { ...folder, configuredRole, role: configuredRole ?? folder.providerRole };
                }),
              },
            }
          : context,
      );
      toast.success(messages().folderRoleUpdated);
      props.onWorkspaceChange();
    },
    onError: (error) => toast.error(error.message, { title: messages().mailboxSettings }),
  });

  const setFolderVisibility = (folderId: string, display: FolderDisplay) => {
    props.onContextChange((context) =>
      context.admin
        ? {
            ...context,
            admin: {
              ...context.admin,
              folders: context.admin.folders.map((folder) => (folder.id === folderId ? { ...folder, display } : folder)),
            },
          }
        : context,
    );
  };

  const codeRowText = () => {
    const code = props.context.admin?.code;
    if (!code) return messages().codeUnknown;
    return code.exists ? codeSummaryText(messages(), code) : messages().codeNone;
  };
  settings.add({
    changes: () =>
      describeChanges(draft, {
        name: messages().name,
        description: messages().description,
        internalDomains: messages().internalEmailDomains,
        largeRecipientThreshold: messages().largeRecipientWarning,
      }),
    invalid: () => !canAdmin() || !!mailboxNameError() || largeRecipientThreshold() < 5 || largeRecipientThreshold() > 200,
    discard: draft.discard,
    save: async () => {
      if ((await saveMailboxSettings.mutate()) !== "success") throw saveMailboxSettings.error();
    },
  });

  const remove = async (): Promise<MailboxDeleteOutcome> => {
    if (settings.dirty()) return "refused";
    settings.setLocked(true);
    try {
      const response = await apiClient.mailboxes[":mailboxId"].$delete({ param: { mailboxId } });
      return response.ok ? "deleted" : response.status >= 400 && response.status < 500 ? "refused" : "unknown";
    } catch {
      return "unknown";
    } finally {
      settings.setLocked(false);
    }
  };
  const accessDialog = new AbortController();
  const access = () => (
    <AccessEditor
      settings={settings}
      target={{ type: "mail.mailbox", id: mailboxId }}
      resourceName={props.context.mailbox.name}
      loadEntries={async (signal) => {
        const response = await apiClient.mailboxes[":mailboxId"].access.$get({ param: { mailboxId } }, { init: { signal } });
        if (!response.ok) throw new Error(await readApiError(response, messages().failedLoadMailboxSettings));
        return response.json();
      }}
      initialEntries={admin().accessEntries}
      allowAuthenticated={false}
      allowedLevels={mailboxAccessLevels(locale())}
      grantAccess={async (principal, permission, _display, scope) => {
        const response = await apiClient.mailboxes[":mailboxId"].access.$post(
          {
            param: { mailboxId },
            json: { principal, permission, scope: mailboxAccessScope(scope) },
          },
          { init: { signal: accessDialog.signal } },
        );
        if (!response.ok) throw new Error(await readApiError(response, messages().failedGrantAccess));
        props.onWorkspaceChange();
        return response.json();
      }}
      updateAccess={async (accessId, permission, scope) => {
        const response = await apiClient.mailboxes[":mailboxId"].access[":accessId"].$patch(
          {
            param: { mailboxId, accessId },
            json: { permission, scope: mailboxAccessScope(scope) },
          },
          { init: { signal: accessDialog.signal } },
        );
        if (!response.ok) throw new Error(await readApiError(response, messages().failedUpdateAccess));
        props.onWorkspaceChange();
      }}
      revokeAccess={async (accessId) => {
        const response = await apiClient.mailboxes[":mailboxId"].access[":accessId"].$delete(
          { param: { mailboxId, accessId } },
          { init: { signal: accessDialog.signal } },
        );
        if (!response.ok) throw new Error(await readApiError(response, messages().failedRevokeAccess));
        props.onWorkspaceChange();
      }}
    />
  );
  onCleanup(() => {
    accessDialog.abort();
    saveMailboxSettings.abort();
    updateFolderRole.abort();
  });
  const general = () => (
    <>
      <Section title={messages().identity}>
        <Field name="mailbox-name" label={messages().name} hint={messages().mailboxNameDescription} required error={mailboxNameError()}>
          <Input label={messages().name} value={name()} onInput={(v) => draft.set("name", v)} />
        </Field>
        <Field name="mailbox-description" label={messages().description} hint={messages().optionalCollaboratorContext}>
          <Input label={messages().description} multiline rows={3} value={description()} onInput={(v) => draft.set("description", v)} />
        </Field>
      </Section>
      <Section title={messages().sendingSafeguards} summary={messages().sendingSafeguardsDescription}>
        <Setting name="internal-domains" label={messages().internalEmailDomains} hint={messages().internalEmailDomainsDescription}>
          <Input value={internalDomains()} placeholder="example.org, subsidiary.example" onInput={(v) => draft.set("internalDomains", v)} />
        </Setting>
        <Setting
          compact
          name="recipient-threshold"
          label={messages().largeRecipientWarning}
          hint={messages().largeRecipientWarningDescription}
        >
          <Input
            type="number"
            min={5}
            max={200}
            value={String(largeRecipientThreshold())}
            onInput={(v) => draft.set("largeRecipientThreshold", Number(v))}
          />
        </Setting>
      </Section>
      <Section
        title={messages().codeSection}
        summary={codeRowText()}
        actions={[{ icon: "code", label: messages().codeOpen, href: `/app/mail/${mailboxId}/code` }]}
      />
    </>
  );
  const reading = () => (
    <Section title={messages().messageDisplay} summary={messages().messageSafetyDescription}>
      <Setting compact name="reading-format" label={messages().defaultMessageFormat} hint={messages().browserOnlyPreference}>
        <Select
          label={messages().defaultMessageFormat}
          value={preferences.value().readingFormat}
          onChange={(value) => preferences.set("readingFormat", value === "html" || value === "plain" ? value : "automatic")}
          options={[
            { value: "automatic", label: messages().automaticRecommended },
            { value: "html", label: messages().htmlOriginalColors },
            { value: "plain", label: messages().plainText },
          ]}
        />
      </Setting>
    </Section>
  );
  const writing = () => (
    <Show when={props.context.compose}>
      {(compose) => (
        <>
          <Section title={messages().myWritingDefaults} summary={messages().browserOnlyDefaults}>
            <Setting compact name="compose-format" label={messages().composeFormat} hint={messages().composeFormatDescription}>
              <Select
                label={messages().composeFormat}
                value={preferences.value().composeFormat}
                onChange={(value) => preferences.set("composeFormat", value === "plain" ? "plain" : "markdown")}
                options={[
                  { value: "markdown", label: "Markdown" },
                  { value: "plain", label: messages().plainText },
                ]}
              />
            </Setting>
            <Setting compact name="undo" label={messages().undoSendWindow} hint={messages().undoSendDescription}>
              <Input
                type="number"
                min={0}
                max={60}
                value={String(preferences.value().undoSeconds)}
                onInput={(v) => preferences.set("undoSeconds", Number(v))}
              />
            </Setting>
          </Section>
          <MailComposeSettings
            mailboxId={props.context.mailbox.id}
            permission={props.context.permission === "admin" ? "admin" : "write"}
            initialTemplates={compose().templates}
            initialDefaults={compose().defaults}
            initialStyle={compose().style}
            identities={compose().identities}
            onTemplatesChange={(templates) =>
              props.onContextChange((context) => (context.compose ? { ...context, compose: { ...context.compose, templates } } : context))
            }
          />
        </>
      )}
    </Show>
  );
  const delivery = () => (
    <>
      <Show when={healthPresentation()}>
        {(health) => (
          <Notice tone={health().tone === "warning" ? "warn" : "note"}>
            {health().title} · {health().message}
          </Notice>
        )}
      </Show>
      <Section title={messages().connectedAccount} summary={messages().connectedAccountDescription}>
        <MailConnectionSettings
          mailbox={props.context.mailbox}
          admin={admin()}
          currentUserEmail={props.currentUserEmail}
          reloading={props.reloading}
          onReload={props.onReload}
          onWorkspaceChange={props.onWorkspaceChange}
        />
      </Section>
    </>
  );
  const identity = () => (
    <MailIdentitySettings
      mailbox={props.context.mailbox}
      admin={admin()}
      mailboxSignatures={
        props.context.compose?.templates.filter((template) => template.kind === "signature" && template.scope === "mailbox") ?? []
      }
      currentUserEmail={props.currentUserEmail}
      reloading={props.reloading}
      onDirtyChange={(dirty) => setChildDirty("identity", dirty)}
      onReload={props.onReload}
      onWorkspaceChange={props.onWorkspaceChange}
    />
  );
  const folders = () => (
    <MailFolderSettings
      mailboxId={props.context.mailbox.id}
      folders={admin().folders}
      reloading={props.reloading}
      onReload={props.onReload}
      onWorkspaceChange={props.onWorkspaceChange}
      onFolderVisibilityChange={setFolderVisibility}
      onFolderRoleChange={async (role, folderId) => {
        if ((await updateFolderRole.mutate({ role, folderId })) !== "success") throw updateFolderRole.error();
      }}
      folderRolePending={updateFolderRole.loading()}
    />
  );
  const organization = () => (
    <MailOrganizationSettings
      mailboxId={props.context.mailbox.id}
      permission={props.context.permission}
      initial={props.context.organization}
      onDirtyChange={(dirty) => setChildDirty("organization", dirty)}
      onWorkspaceChange={props.onWorkspaceChange}
    />
  );
  const deleteMailbox = async () => {
    const deleted = await settings.openDetail<boolean>((close) => (
      <MailboxDeleteDialog
        address={props.context.compose?.identities[0]?.fromAddress ?? props.context.mailbox.name}
        mails={admin().messageCount ?? null}
        folders={admin().folders.length}
        accessEntries={admin().accessEntries.length}
        code={admin().code ?? null}
        close={close}
        remove={remove}
      />
    ));
    if (deleted) props.onDeleted();
  };
  const danger = () => (
    <Section title={messages().deleteMailbox} summary={messages().deleteMailboxGroupDescription}>
      <Button danger disabled={settings.dirty() || Object.values(childDirtyStates()).some(Boolean)} onClick={() => void deleteMailbox()}>
        {messages().deleteMailbox}
      </Button>
    </Section>
  );
  return (
    <SettingsDialog
      notice={
        props.reloadError ? (
          <Notice tone="bad" primary={{ label: messages().retry, onClick: () => void props.onReload() }}>
            {props.reloadError}
          </Notice>
        ) : undefined
      }
      settings={settings}
      title={messages().mailboxSettings}
      icon="mail"
      meta={props.context.mailbox.name}
      initialTab={normalizeInitialTab(props.initialTab, canWrite(), canAdmin(), props.context.integrations.spacesCalendar)}
      onClose={props.onClose}
      busy={props.reloading}
      unsaved={Object.values(childDirtyStates()).some(Boolean)}
      tabs={[
        ...(canAdmin() && props.context.admin
          ? [{ id: "mailbox", icon: "id", group: messages().mailbox, label: messages().general, content: general }]
          : []),
        { id: "reading", icon: "mail-opened", group: messages().personal, label: messages().reading, content: reading },
        ...(canWrite() && props.context.compose
          ? [{ id: "writing", icon: "pencil", group: messages().personal, label: messages().writing, content: writing }]
          : []),
        { id: "organization", icon: "tags", label: messages().organization, content: organization },
        ...(canAdmin() && props.context.admin
          ? [
              { id: "identity", icon: "user", group: messages().delivery, label: messages().sender, content: identity },
              { id: "delivery", icon: "send", group: messages().delivery, label: messages().accountsAndIdentities, content: delivery },
              { id: "folders", icon: "folders", group: messages().delivery, label: messages().folders, content: folders },
              ...(props.context.integrations.spacesCalendar
                ? [
                    {
                      id: "calendar",
                      icon: "calendar-event",
                      group: messages().delivery,
                      label: messages().calendarInvitations,
                      content: () => <MailCalendarSettings mailboxId={mailboxId} settings={settings} />,
                    },
                  ]
                : []),
              { id: "access", icon: "shield", group: messages().sharing, label: messages().access, content: access },
              { id: "danger", icon: "trash", group: messages().lifecycle, label: messages().dangerZone, content: danger },
            ]
          : []),
      ]}
    />
  );
}
