import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";
import type { ComposeFormattingWarning, SenderIdentity } from "../../contracts";
import type { MailboxSettingsContext } from "../../settings-context";

const root = mkdtempSync(join(tmpdir(), "mailbox-settings-render-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: MailboxSettings } = await import("./MailboxSettings.tsx");

import { context, mailboxId, now, type RenderOptions } from "./mailbox-settings.test-fixture";

const renderSettings = (
  permission: MailboxSettingsContext["permission"],
  initialTab?: string,
  options?: RenderOptions,
  admin?: Partial<NonNullable<MailboxSettingsContext["admin"]>>,
) =>
  renderToString(() =>
    createComponent(MailboxSettings, {
      context: (() => {
        const value = context(permission, options);
        return value.admin && admin ? { ...value, admin: { ...value.admin, ...admin } } : value;
      })(),
      initialTab,
      currentUserEmail: "user@example.test",
      reloading: false,
      onReload: async () => undefined,
      onContextChange: () => undefined,
      onWorkspaceChange: () => undefined,
      onClose: () => undefined,
      onDeleted: () => undefined,
    }),
  );

describe("Mailbox settings composition", () => {
  test("groups administrator categories and renders one panel footer", () => {
    const html = renderSettings("admin");

    for (const group of ["Personal", "Mailbox", "Delivery", "Sharing", "Lifecycle"]) expect(html).toContain(group);
    expect(html).toContain(">Support</p>");
    const code = html.indexOf("/app/mail/" + mailboxId + "/code");
    expect(code).toBeGreaterThan(html.indexOf('name="mailbox-name"'));
    expect(code).toBeGreaterThan(0);
    expect(html).toContain('data-k2-part="Section"');
    expect(html).toContain('<div class="k2-settings-actions">');
    expect(html.match(/<div class="k2-settings-actions">/g)).toHaveLength(1);
    expect(html).not.toContain("Mailbox admins");
  });

  test("keeps writer controls separate from administrator settings", () => {
    const html = renderSettings("write", "writing");

    expect(html).toContain("Writing");
    expect(html).toContain("My writing defaults");
    expect(html).toContain("Signatures and snippets");

    expect(html).toContain("Organization");
    expect(html).not.toContain('name="mailbox-name"');
    expect(html).not.toContain("Accounts &amp; identities");
    expect(html).not.toContain("Danger zone");
  });

  test("tells mailbox managers which values of the saved email design email ignores", () => {
    expect(renderSettings("admin", "writing")).not.toContain("no longer accepts");
    const styleWarnings: ComposeFormattingWarning[] = [
      { code: "ignored_mailbox_css", property: "font-family" },
      { code: "ignored_mailbox_css", property: "background" },
    ];
    expect(renderSettings("admin", "writing", { styleWarnings })).toContain(
      "This design contains values that email no longer accepts: font-family, background. Messages still send without them.",
    );
    expect(renderSettings("admin", "writing", { styleWarnings: [{ code: "ignored_mailbox_css" }] })).toContain(
      "Mail uses the built-in design because the mailbox email design cannot be applied.",
    );
  });

  // N4-summary-allgemein: a mailbox does not offer "All signed-in people", so its access summary does not name it.
  test("the access summary leaves out General, which a mailbox does not offer", () => {
    const html = renderSettings("admin", "access", undefined, {
      accessEntries: [
        { id: "1", principal: { type: "user", userId: "u1" }, permission: "admin", displayName: "Mia Hoffmann", createdAt: now },
      ],
    });
    expect(html).toContain("Mia Hoffmann");
    expect(html).not.toContain("All signed-in people");
  });

  test("keeps stable deep links and separates Calendar from the General footer", () => {
    expect(renderSettings("admin", "general")).toContain('name="mailbox-name"');
    expect(renderSettings("admin", "connections")).toContain("Connected account");

    const calendar = renderSettings("admin", "calendar", { spacesCalendar: true });
    expect(calendar).toContain("Choose the Space suggested when you add an invitation. Mail never imports events automatically.");
    expect(calendar).toContain("Default destination");
    expect(calendar).not.toContain("No unsaved changes");
  });

  test("keeps connected accounts and sending identities on distinct tabs", () => {
    const html = renderSettings("admin", "delivery");

    expect(html).toContain("Connected account");
    expect(renderSettings("admin", "identities")).toContain("Sending identities");
  });

  test("names why each sending identity cannot send and offers the fix", () => {
    const identity = (
      id: string,
      status: SenderIdentity["status"],
      statusReason: SenderIdentity["statusReason"],
      pendingVerificationCommandId: string | null = null,
    ): SenderIdentity => ({
      id,
      mailboxId,
      label: id,
      displayName: id,
      fromAddress: `${id.toLowerCase()}@example.test`,
      replyTo: null,
      defaultCc: [],
      defaultBcc: [],
      defaultFormat: "markdown",
      defaultPriority: "normal",
      defaultDeliveryReceipt: false,
      defaultReadReceipt: false,
      vcard: null,
      envelopeSender: null,
      defaultSignatureTemplateId: null,
      transport: {
        mode: "mailbox",
        host: null,
        port: null,
        tlsMode: null,
        username: null,
        secret: { kind: null, isSet: false },
        revision: 0,
        status: "active",
        capabilities: { dsn: false, size: false, maxMessageBytes: null },
        lastVerifiedAt: null,
        lastError: null,
      },
      authenticationPolicy: { automation: "disabled" },
      sentFolderId: null,
      draftsFolderId: null,
      isDefault: false,
      status,
      statusReason,
      pendingVerificationCommandId,
      createdAt: now,
      updatedAt: now,
    });
    const html = renderSettings("admin", "identities", undefined, {
      identities: [
        identity("Missing", "unverified", "sent_folder_missing"),
        identity("Refused", "rejected", "provider_rejected"),
        identity("Ready", "verified", null),
        identity("Waiting", "unverified", "verification_pending", "11111111-1111-4111-8111-111111111111"),
      ],
    });

    expect(html).toContain("Sent folder missing");
    expect(html).toContain("Choose Sent folder");
    expect(html).toContain("Rejected by the provider");
    // Verify stays next to Choose Sent folder for a provider that saves sent mail itself. A
    // verification that waits behind synchronization keeps its button in place, disabled.
    expect(html.match(/>Verify</g)).toHaveLength(3);
    expect(html).toContain("Verification waiting");
    expect(html).toContain(">Ready<");
  });

  test("keeps reader settings personal and hides administrator categories", () => {
    const html = renderSettings("read", "reading");

    expect(html).toContain("Message display");
    expect(html).toContain("This preference applies only to this browser.");
    expect(html).not.toContain("Compose");
    expect(html).not.toContain("Accounts &amp; identities");
    expect(html).not.toContain("Danger zone");
  });

  test("shows the folders as one tree with each folder's display, inherited displays, and provider groups", () => {
    type AdminFolder = NonNullable<MailboxSettingsContext["admin"]>["folders"][number];
    const folder = (id: string, name: string, overrides: Partial<AdminFolder> = {}): AdminFolder => ({
      id,
      parentId: null,
      name,
      role: "other",
      providerRole: "other",
      configuredRole: null,
      selectable: true,
      display: "everywhere",
      effectiveDisplay: "everywhere",
      displayInheritedFromFolderId: null,
      displayNeutral: false,
      namespaceKinds: ["personal"],
      discoveryState: "active",
      missingSince: null,
      syncStatus: "current",
      total: 0,
      unread: 0,
      subscribed: true,
      rightsSource: "acl",
      effectiveRights: [],
      canCreateChildren: false,
      canRename: false,
      canDelete: false,
      canManageSubscription: false,
      ...overrides,
    });
    const html = renderSettings("admin", "folders", undefined, {
      folders: [
        folder("Fold01", "Inbox", { role: "inbox", providerRole: "inbox" }),
        folder("Fold02", "Shared", { display: "folder_only", namespaceKinds: ["shared"] }),
        folder("Fold03", "Team", { parentId: "Fold02", namespaceKinds: ["shared"] }),
        folder("Fold04", "Important", { parentId: "Fold03", display: "hidden", namespaceKinds: ["shared"] }),
        folder("Fold05", "Old project", { discoveryState: "missing" }),
        folder("Fold09", "Archive", { subscribed: false }),
        folder("Fold06", "[Gmail]", { selectable: false }),
        folder("Fold07", "Important", { parentId: "Fold06", displayNeutral: true }),
        folder("Fold08", "Sent Mail", { parentId: "Fold06", role: "sent", providerRole: "sent", displayNeutral: true }),
      ],
    });
    const rows = [
      ...html.matchAll(/class="k2b-sr-only">(?:<!--[^>]*-->)*([^<]+)(?:<!--[^>]*-->)*<\/span><span class="mail-folder-tree__main/g),
    ].map((match) => match[1]);

    expect(rows).toEqual([
      "Inbox, Everywhere",
      "Shared, Shared by provider, Only in the folder",
      "Team, Shared by provider, Only in the folder, inherited from Shared",
      "Important, in Shared / Team, Shared by provider, Hidden",
      "Old project, Unavailable",
      "Archive, Not subscribed, Everywhere",
      "[Gmail], Folder group · 2 folders, Everywhere",
      "Important, in [Gmail], Everywhere",
      // A standard folder shows its localized name and keeps the server's name beside it.
      "Sent, Name on the mail server: Sent Mail, Everywhere",
    ]);
    // Groups read as headers: their folders start unindented, and the header counts them.
    expect(html).toContain('data-group="" data-effective="everywhere"');
    expect(html).toContain("Folder group · 2 folders");
    expect(html.match(/style="--mail-folder-depth:0"/g)).toHaveLength(7);
    // Subfolders are lists inside their folder, so assistive technology hears the hierarchy.
    expect(html).toContain('aria-label="Subfolders of Shared"');
    expect(html).toContain('aria-label="Subfolders of [Gmail]"');
    // The default needs no words in the row; deviations and the inherited source do.
    expect(html).toContain('data-kind="default"');
    expect(html).toContain('<span class="mail-folder-tree__state-long">inherited from Shared</span>');
    // The v2 menu mounts its choices on demand. The browser test checks their wording and disabled states.
    expect(html).toContain('aria-haspopup="menu"');
  });
});
