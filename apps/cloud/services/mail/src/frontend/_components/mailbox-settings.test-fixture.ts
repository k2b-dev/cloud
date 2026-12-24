import type { ComposeFormattingWarning } from "../../contracts";
import type { MailboxSettingsContext } from "../../settings-context";

export const now = "2026-08-11T10:00:00.000Z";
export const mailboxId = "00000000-0000-4000-8000-000000000001";
export type RenderOptions = { spacesCalendar?: boolean; styleWarnings?: ComposeFormattingWarning[] };

export const context = (permission: MailboxSettingsContext["permission"], options: RenderOptions = {}): MailboxSettingsContext => ({
  mailbox: {
    id: mailboxId,
    name: "Support",
    description: "Conversations",
    health: "active",
    healthReason: null,
    syncEnabled: true,
    searchBackend: "auto",
    automaticReplyManagementPermission: "admin",
    accessScope: "mailbox",
    draftEditMode: "lock",
    composeSafety: { internalDomains: ["example.test"], largeRecipientThreshold: 20 },
    createdAt: now,
    updatedAt: now,
  },
  permission,
  integrations: { spacesCalendar: options.spacesCalendar ?? false },
  organization: { savedViews: [], localTags: [] },
  compose:
    permission === "read"
      ? null
      : {
          templates: [],
          defaults: [],
          style: { mailboxId, customCss: "", formattingWarnings: options.styleWarnings ?? [], revision: 1, updatedAt: now },
          identities: [],
        },
  admin:
    permission === "admin"
      ? { accessEntries: [], code: null, messageCount: null, bindings: [], connections: [], folders: [], identities: [] }
      : null,
});
