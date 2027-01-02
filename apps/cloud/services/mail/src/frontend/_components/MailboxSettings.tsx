import { AccessEditor, ServiceAccounts } from "@k2b/cloud/access/v2";
import type { AccessEntry, PermissionLevel } from "@k2b/cloud/contracts";
import type { DateContext } from "@k2b/stdlib";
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
  Text,
  useLocale,
} from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import { apiClient } from "../../api/client";
import type { ConfigurableFolderRole, FolderDisplay, Mailbox, SenderIdentity } from "../../contracts";
import type { MailboxSettingsContext } from "../../settings-context";
import { readApiError } from "./api-response";
import MailAttachmentLinksSettings from "./MailAttachmentLinksSettings";
import { codeSummaryText, MailboxDeleteDialog, type MailboxDeleteOutcome } from "./MailboxDeleteDialog";
import { createMailboxOverview, MailBrowserSettings, MailboxOverview } from "./MailboxOverview";
import MailboxStatus from "./MailboxStatus";
import MailCalendarSettings from "./MailCalendarSettings";
import MailComposeSettings from "./MailComposeSettings";
import { MailConnectionSettings } from "./MailConnectionSettings";
import MailFolderSettings from "./MailFolderSettings";
import { MailIdentitySettings } from "./MailIdentitySettings";
import MailOrganizationSettings from "./MailOrganizationSettings";
import MailImageSettings from "./MailRemoteContentRulesDialog";
import { readMailUserPreferences, writeMailUserPreferences } from "./MailSettingsStore";
import MailSubscriptions from "./MailSubscriptionDialog";
import { mailSettingsMessages } from "./mail-settings-messages";
import { mailboxAccessLevels, mailboxAccessScope } from "./mailbox-access-levels";

const normalizeInitialTab = (tab: string | undefined, canWrite: boolean, canAdmin: boolean, hasCalendar: boolean): string => {
  const aliases: Record<string, string> = {
    preferences: "writing",
    compose: "writing",
    general: "mailbox",
    connections: "delivery",
  };
  const requested = aliases[tab ?? ""] ?? tab;
  const allowed = new Set([
    "details",
    "subscriptions",
    "images",
    "browser",
    "reading",
    "organization",
    ...(canWrite ? ["writing"] : []),
    ...(canAdmin
      ? [
          "status",
          "links",
          "mailbox",
          "identities",
          "delivery",
          "folders",
          "access",
          "service-accounts",
          "danger",
          ...(hasCalendar ? ["calendar"] : []),
        ]
      : []),
  ]);
  if (requested && allowed.has(requested)) return requested;
  return canAdmin ? "mailbox" : canWrite ? "writing" : "reading";
};

export type MailboxSettingsSource = {
  initialTab?: string;
  initialListKey?: string;
  liveCursor?: string | null;
  dateConfig?: DateContext;
  identities?: readonly SenderIdentity[];
  folderCount?: number;
};

export default function MailboxSettings(
  props: MailboxSettingsSource & {
    overview?: ReturnType<typeof createMailboxOverview>;
    context: MailboxSettingsContext;
    currentUserEmail: string | null;
    reloading: boolean;
    reloadError?: string;
    onReload: () => Promise<void>;
    onContextChange: (update: (context: MailboxSettingsContext) => MailboxSettingsContext) => void;
    onWorkspaceChange: (source?: "status") => void;
    onClose: () => void;
    onDeleted: () => void;
  },
) {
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
  const loadAccessEntries = async (signal: AbortSignal) => {
    const response = await apiClient.mailboxes[":mailboxId"].access.$get({ param: { mailboxId } }, { init: { signal } });
    if (!response.ok) throw new Error(await readApiError(response, messages().failedLoadMailboxSettings));
    return response.json();
  };
  // "Access", "Service accounts" and the overview show the same entries, and a visited tab stays open behind the others.
  // `readAccess` is the one way to read them again for all three: "Service accounts" calls it each time it reads its accounts.
  const [accessRead, setAccessRead] = createSignal<"ready" | "reading" | "failed">("ready");
  /** Somebody changed the access here, and it was not read since. */
  const [changeUnread, setChangeUnread] = createSignal(false);
  let accessReads = 0;
  const showAccess = (accessEntries: AccessEntry[]) => {
    props.onContextChange((context) => (context.admin ? { ...context, admin: { ...context.admin, accessEntries } } : context));
    setChangeUnread(false);
    setAccessRead("ready");
  };
  /** Not `refresh`: that joins a request on its way, which may have left before the change. The overview says itself when it fails. */
  const overviewOutdated = () => void overview?.invalidate().catch(() => undefined);
  const readAccess = async () => {
    const mine = ++accessReads;
    overviewOutdated();
    try {
      const accessEntries = await loadAccessEntries(accessDialog.signal);
      if (mine === accessReads && !accessDialog.signal.aborted) showAccess(accessEntries);
    } catch {
      if (mine === accessReads && !accessDialog.signal.aborted) setAccessRead("failed");
    }
  };
  const readAccessAgain = () => {
    setAccessRead("reading");
    return readAccess();
  };
  /** After a change from here: what was read before it says nothing any more. */
  const accessChanged = () => {
    setChangeUnread(true);
    return readAccessAgain();
  };
  /** Each count is a new section "Service accounts", which reads its accounts again. */
  const [accountsOutdated, setAccountsOutdated] = createSignal(1);
  /**
   * "Access" takes new entries only while nothing is open there. What was read meanwhile is handed over again each time
   * the open changes differ, so discarding shows what is stored now. Nothing is handed over until the entries are read.
   */
  const createStoredAccess = () => {
    // Untracked: the tab must not start over, and lose what is open, when new entries arrive.
    const entries = untrack(() => admin().accessEntries);
    const openChanges = createMemo(() => settings.changes().join("\n"));
    return createMemo<AccessEntry[]>((shown) => {
      openChanges();
      return accessRead() === "ready" ? [...admin().accessEntries] : shown;
    }, entries);
  };
  const access = () => {
    const storedAccess = createStoredAccess();
    return (
      <AccessEditor
        settings={settings}
        target={{ type: "mail.mailbox", id: mailboxId }}
        resourceName={props.context.mailbox.name}
        loadEntries={async (signal) => {
          const entries = await loadAccessEntries(signal);
          // Newer than every reading before it, also when the save stops here because somebody else changed the access.
          if (!signal.aborted) {
            accessReads++;
            showAccess(entries);
            overviewOutdated();
            setAccountsOutdated((count) => count + 1);
          }
          return entries;
        }}
        initialEntries={storedAccess()}
        afterSave={async () => {
          setAccountsOutdated((count) => count + 1);
          await accessChanged();
        }}
        allowAuthenticated={false}
        ownAccounts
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
  };
  /** How far a level reaches. "Access" can limit View and Edit to assigned conversations; Manage is always the whole mailbox. */
  const serviceAccountNote = ({ accountId, level }: { accountId: string | null; level: PermissionLevel }) => {
    if (level === "admin") return messages().accessWholeMailbox;
    // Entries from before a change say nothing about a limit that it set or ended.
    if (accessRead() !== "ready") return undefined;
    const entry = admin().accessEntries.find(
      ({ principal }) => principal.type === "service_account" && principal.serviceAccountId === accountId,
    );
    return entry?.scope === "assigned" ? messages().accessAssignedOnly : messages().accessWholeMailbox;
  };
  const serviceAccounts = () => (
    <Show when={accountsOutdated()} keyed>
      {(_count) => (
        <ServiceAccounts
          type="mail.mailbox"
          id={mailboxId}
          accessNote={serviceAccountNote}
          onRead={readAccess}
          onChange={() => {
            void accessChanged();
            props.onWorkspaceChange();
          }}
        />
      )}
    </Show>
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
      onDirtyChange={(dirty) => setChildDirty("identities", dirty)}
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
        peopleAndGroups={admin().accessEntries.filter((entry) => entry.principal.type !== "service_account").length}
        code={admin().code ?? null}
        close={close}
        remove={remove}
      />
    ));
    if (deleted) props.onDeleted();
  };
  const danger = () => (
    <>
      <Text muted>{messages().deleteMailboxGroupDescription}</Text>
      <Button danger disabled={settings.dirty() || Object.values(childDirtyStates()).some(Boolean)} onClick={() => void deleteMailbox()}>
        {messages().deleteMailbox}
      </Button>
    </>
  );
  const dates = () => props.dateConfig ?? { locale: locale() };
  let overview = props.overview;
  const details = () => {
    // Untracked: a changed context would build the tab again and end the query that `overview` still names.
    overview ??= untrack(() =>
      createMailboxOverview({
        mailboxId,
        folderCount: props.folderCount ?? props.context.admin?.folders.length,
        identities: props.context.compose?.identities ?? props.identities,
      }),
    );
    return <MailboxOverview mailbox={props.context.mailbox} canAdmin={canAdmin()} dateConfig={dates()} details={overview} />;
  };
  return (
    <SettingsDialog
      notice={
        props.reloadError ? (
          <Notice tone="bad" primary={{ label: messages().retry, onClick: () => void props.onReload() }}>
            {props.reloadError}
          </Notice>
        ) : accessRead() === "failed" ? (
          <Notice tone="bad" primary={{ label: messages().retry, onClick: () => void readAccessAgain() }}>
            {changeUnread() ? messages().accessNotReadAgain : messages().accessNotRead}
          </Notice>
        ) : undefined
      }
      settings={settings}
      title={messages().mailboxSettings}
      meta={props.context.mailbox.name}
      initialTab={normalizeInitialTab(props.initialTab, canWrite(), canAdmin(), props.context.integrations.spacesCalendar)}
      onClose={props.onClose}
      busy={props.reloading}
      unsaved={Object.values(childDirtyStates()).some(Boolean)}
      tabs={[
        { id: "details", icon: "info-circle", label: messages().mailbox, content: details },
        ...(canAdmin() && props.context.admin
          ? [
              {
                id: "status",
                icon: "heartbeat",
                label: messages().statusTab,
                content: () => (
                  <MailboxStatus
                    context={props.context}
                    dateConfig={dates()}
                    onReload={props.onReload}
                    onWorkspaceChange={() => props.onWorkspaceChange("status")}
                  />
                ),
              },
            ]
          : []),
        {
          id: "subscriptions",
          icon: "news",
          label: messages().mailingLists,
          content: () => (
            <MailSubscriptions
              mailboxId={mailboxId}
              canWrite={canWrite()}
              initialListKey={props.initialListKey ?? null}
              liveCursor={props.liveCursor ?? null}
            />
          ),
        },
        { id: "images", icon: "photo-shield", label: messages().remoteImages, content: () => <MailImageSettings mailboxId={mailboxId} /> },
        ...(canAdmin() && props.context.admin
          ? [
              {
                id: "links",
                icon: "link",
                label: messages().sharedLinks,
                heading: messages().publicLinksHeading,
                content: () => <MailAttachmentLinksSettings mailboxId={mailboxId} dateConfig={dates()} onRevoke={overviewOutdated} />,
              },
            ]
          : []),
        {
          id: "browser",
          icon: "browser",
          label: messages().emailLinksTab,
          heading: messages().emailLinksHeading,
          content: MailBrowserSettings,
        },
        { id: "reading", icon: "book", group: messages().personal, label: messages().reading, content: reading },
        ...(canWrite() && props.context.compose
          ? [{ id: "writing", icon: "pencil", group: messages().personal, label: messages().writing, content: writing }]
          : []),
        ...(canAdmin() && props.context.admin
          ? [
              { id: "mailbox", icon: "id", group: messages().mailbox, label: messages().general, content: general },
              { id: "identities", icon: "mail", group: messages().mailbox, label: messages().sender, content: identity },
              { id: "delivery", icon: "send", group: messages().mailbox, label: messages().account, content: delivery },
              { id: "folders", icon: "folders", group: messages().mailbox, label: messages().folders, content: folders },
            ]
          : []),
        { id: "organization", icon: "tags", group: messages().mailbox, label: messages().organization, content: organization },
        ...(canAdmin() && props.context.admin
          ? [
              ...(props.context.integrations.spacesCalendar
                ? [
                    {
                      id: "calendar",
                      icon: "calendar",
                      group: messages().mailbox,
                      label: messages().calendarInvitations,
                      content: () => <MailCalendarSettings mailboxId={mailboxId} settings={settings} />,
                    },
                  ]
                : []),
              { id: "access", icon: "users", group: messages().management, label: messages().access, content: access },
              {
                id: "service-accounts",
                icon: "robot",
                group: messages().management,
                label: messages().serviceAccounts,
                content: serviceAccounts,
              },
              { id: "danger", icon: "trash", group: messages().management, label: messages().deleteTab, content: danger },
            ]
          : []),
      ]}
    />
  );
}
