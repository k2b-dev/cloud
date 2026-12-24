import { describe, expect, test } from "bun:test";
import { contactsCapabilities } from "../apps/cloud/services/contacts/src/capabilities";
import { filesCapabilities } from "../apps/cloud/services/filesv2/src/capabilities";
import { gridsCapabilities } from "../apps/cloud/services/grids/src/capabilities";
import { mailCapabilities } from "../apps/cloud/services/mail/src/capabilities";
import { notebooksCapabilities } from "../apps/cloud/services/notebooks/src/capabilities";
import { pulseCapabilities } from "../apps/cloud/services/pulse/src/capabilities";
import { spacesCapabilities } from "../apps/cloud/services/spaces/src/capabilities";
import { venueCapabilities } from "../apps/cloud/services/venue/src/capabilities";
import { weatherCapabilities } from "../apps/cloud/services/weather/src/capabilities";
import { buildAiCapabilityCatalog, buildAiToolCatalog, searchAiTools } from "../packages/cloud/src/ai/capabilities";
import { assertCapabilityManifestEvolution, compileCapabilityManifest } from "../packages/cloud/src/capabilities/testing";
import { generateCodeSdk } from "../packages/cloud/src/code/generator";
import {
  type CapabilityDefinitions,
  type CapabilityManifest,
  CapabilityManifestSchema,
} from "../packages/cloud/src/contracts/capabilities";

const providers: ReadonlyArray<{
  appId: string;
  definitions: CapabilityDefinitions;
  types: string[];
  searches: string[];
}> = [
  {
    appId: "contacts",
    definitions: contactsCapabilities,
    types: ["book", "contact", "note", "tag"],
    searches: ["contact.search"],
  },
  {
    appId: "grids",
    definitions: gridsCapabilities,
    types: ["base", "base-record", "base-table"],
    searches: ["base.search"],
  },
  {
    appId: "mail",
    definitions: mailCapabilities,
    types: [
      "attachment",
      "comment",
      "conversation",
      "delivery",
      "draft",
      "folder",
      "mailbox",
      "mailing-list",
      "message",
      "reminder",
      "sender-identity",
      "tag",
    ],
    searches: ["search"],
  },
  {
    appId: "notebooks",
    definitions: notebooksCapabilities,
    types: ["annotation", "comment", "note", "notebook"],
    searches: ["note.search", "notebook.search"],
  },
  {
    appId: "pulse",
    definitions: pulseCapabilities,
    types: ["base", "source"],
    searches: ["base.search"],
  },
  {
    appId: "spaces",
    definitions: spacesCapabilities,
    types: ["comment", "item", "space"],
    searches: ["item.search", "space.search"],
  },
  { appId: "venue", definitions: venueCapabilities, types: ["assignment", "venue"], searches: ["venue.search"] },
  { appId: "weather", definitions: weatherCapabilities, types: ["location"], searches: ["location.search"] },
];

const frozenManifests = new Map<string, CapabilityManifest>(
  await Promise.all(
    providers.map(
      async ({ appId }) =>
        [
          appId,
          CapabilityManifestSchema.parse(await Bun.file(new URL(`./fixtures/capabilities/v2/${appId}.json`, import.meta.url)).json()),
        ] as const,
    ),
  ),
);

const consumers = [
  ["Core HTTP catalog and dispatcher", "packages/cloud/src/api/capabilities.test.ts"],
  ["browser and server clients", "packages/cloud/src/capabilities/client.test.ts"],
  ["generic CLI", "packages/cloud/src/cli/capabilities.test.ts"],
  ["Universal Search", "packages/cloud/src/api/search.test.ts"],
  ["MCP", "packages/cloud/src/api/mcp.test.ts"],
  ["Assistant discovery and approval", "packages/cloud/src/ai/capabilities.test.ts"],
  ["Assistant execution", "packages/cloud/src/ai/capability-execution.test.ts"],
  ["Mail to Contacts browser integration", "apps/cloud/services/mail/src/frontend/_components/contact-capabilities.ts"],
  ["Mail to Spaces server integration", "apps/cloud/services/mail/src/service/app-integrations.ts"],
  ["Spaces to Mail server integration", "apps/cloud/services/spaces/src/service/mail-integration.ts"],
] as const;

describe("Capability v2 provider conformance", () => {
  for (const provider of providers) {
    test(`${provider.appId} compiles the frozen manifest and focused searches`, () => {
      const manifest = compileCapabilityManifest(provider.appId, provider.definitions);
      const previous = frozenManifests.get(provider.appId);
      if (!previous) throw new Error(`Missing frozen manifest for ${provider.appId}`);
      assertCapabilityManifestEvolution(previous, manifest);
      expect(manifest.protocolVersion).toBe(2);
      expect(manifest.types.map((type) => type.localId)).toEqual(provider.types);
      expect(manifest.queries.filter((query) => query.universalSearch).map((query) => query.localId)).toEqual(provider.searches);
      expect(
        new Set([...manifest.types, ...manifest.queries, ...manifest.actions, ...manifest.commands].map((entry) => entry.localId)).size,
      ).toBe(manifest.types.length + manifest.queries.length + manifest.actions.length + manifest.commands.length);
      for (const action of manifest.actions) {
        if (action.destructive || action.openWorld) {
          expect(action.review, `${provider.appId}.${action.localId} review`).toBe(true);
        }
        expect(["none", "required"]).toContain(action.idempotency);
      }
    });
  }

  test("Mail exposes one internal note creation action over HTTP and in Code", () => {
    const manifest = compileCapabilityManifest("mail", mailCapabilities);
    const ids = manifest.actions.map((action) => action.localId);
    expect(ids).toContain("conversation.note.create");
    expect(ids).not.toContain("conversation.comment.create");
    expect(ids).not.toContain("conversation.summary.write");
    const sdk = generateCodeSdk([manifest], { mode: "personal" });
    const operations = sdk.manifest.operations.map((operation) => operation.capability);
    expect(operations).toContain("mail.conversation.note.create");
    expect(operations).not.toContain("mail.conversation.comment.create");
    expect(operations).not.toContain("mail.conversation.summary.write");
  });

  test("Mail status aliases remain in the manifest while only the set paths appear in the SDK", () => {
    const manifest = compileCapabilityManifest("mail", mailCapabilities);
    const sdk = generateCodeSdk([manifest], { mode: "personal" });
    for (const suffix of ["", ".batch"]) {
      const alias = `conversation.status.update${suffix}`;
      const preferred = `conversation.status.set${suffix}`;
      expect(manifest.actions.find((operation) => operation.localId === alias)?.code).toBe(false);
      expect(manifest.actions.some((operation) => operation.localId === preferred)).toBe(true);
      expect(sdk.manifest.omitted).toContainEqual(expect.objectContaining({ capability: `mail.${alias}`, reason: "code_false" }));
      expect(sdk.manifest.operations.some((operation) => operation.capability === `mail.${preferred}`)).toBe(true);
      expect(sdk.manifest.operations.some((operation) => operation.capability === `mail.${alias}`)).toBe(false);
    }
  });

  test("required-idempotency Actions remain an explicit inventory", () => {
    const required = providers.flatMap(({ appId, definitions }) =>
      compileCapabilityManifest(appId, definitions).actions.flatMap((action) =>
        action.idempotency === "required" ? [`${appId}.${action.localId}`] : [],
      ),
    );
    expect(required).toEqual([
      "contacts.contact.create",
      "contacts.contact.delete",
      "contacts.contact.move",
      "contacts.note.create",
      "grids.file.upload",
      "grids.record.create",
      "grids.record.finalize",
      "grids.record.update",
      "mail.conversation.comment.delete",
      "mail.conversation.keep.release",
      "mail.conversation.mark",
      "mail.conversation.move",
      "mail.conversation.note.create",
      "mail.conversation.reference.ensure",
      "mail.delivery.cancel",
      "mail.draft.attachment.add",
      // A retry must reuse the durable reservation and cannot attach a second copy.
      "mail.draft.attachment.import.v1",
      "mail.draft.attachment.remove",
      "mail.draft.create",
      "mail.draft.discard",
      "mail.draft.send",
      "mail.mailbox.tag.create",
      "mail.mailbox.tag.delete",
      "mail.mailing-list.unsubscribe",
      // The messageDrafts role: a retry returns the same draft.
      "mail.message-draft.create",
      // From a search result: pressing again repeats the same request, and Reply opens the draft it already created.
      "mail.message.archive",
      "mail.message.forward",
      "mail.message.reply",
      "notebooks.annotation.accept",
      "notebooks.annotation.create",
      "notebooks.annotation.delete",
      "notebooks.annotation.reply",
      "notebooks.annotation.undo-accept",
      "notebooks.comment.create",
      "notebooks.comment.delete",
      "notebooks.note.create",
      "pulse.alert.delete",
      "pulse.alert.save",
      "pulse.base.clear_data",
      "pulse.base.create",
      "pulse.base.delete",
      "pulse.ingest.write",
      "pulse.source.create",
      "pulse.source.update",
      "spaces.comment.create",
      "spaces.comment.delete",
      "spaces.comment.update",
      "spaces.event.create",
      "spaces.event.invitation.prepare",
      "spaces.item.delete",
      "spaces.reaction.add",
      "spaces.reaction.remove",
      "spaces.task.checklist.delete",
      "spaces.task.create",
      "spaces.template.delete",
      "venue.assignment.cancel",
      "venue.assignment.signup",
      "venue.assignment.signup_free",
      "weather.location.create",
      "weather.location.delete",
    ]);
    // Files was not a frozen v2 provider. Inventory its write-stream adapters and existing mutations explicitly too.
    // Their required keys preserve upload/versioning receipts when an answer is lost, including file.save.v1.
    expect(
      compileCapabilityManifest("filesv2", filesCapabilities)
        .actions.filter((action) => action.idempotency === "required")
        .map((action) => action.localId),
    ).toEqual([
      "content.create",
      "entry.copy",
      "entry.move",
      "entry.rename",
      "entry.trash",
      "file.save.v1",
      "folder.create",
      "provider.save",
      "trash.restore",
    ]);
  });
});

describe("Capability v2 Assistant discovery", () => {
  const catalog = buildAiCapabilityCatalog(
    providers.map(({ appId, definitions }) => ({
      appId,
      appName: appId,
      appIcon: "",
      appDescription: "",
      endpoint: `http://${appId}`,
      manifest: compileCapabilityManifest(appId, definitions),
    })),
  );
  const toolCatalog = buildAiToolCatalog([], catalog);

  test.each([
    ["find contact by name", "contacts", "contacts.contact.search"],
    ["list address books", "contacts", "contacts.book.list"],
    ["create a contact", "contacts", "contacts.contact.create"],
    ["read message plain text", undefined, "mail.message.content.read"],
    ["mark email unread", "mail", "mail.conversation.mark"],
    ["send draft email", "mail", "mail.draft.send"],
    ["search messages", "mail", "mail.search"],
    ["list grid records", "grids", "grids.records.list"],
    ["create a grid record", "grids", "grids.record.create"],
    ["list note tree", "notebooks", "notebooks.note.tree"],
    ["browse child notes", "notebooks", "notebooks.note.children"],
    ["read note markdown", "notebooks", "notebooks.note.read"],
    ["find backlinks to note", "notebooks", "notebooks.note.links"],
    ["edit note content", "notebooks", "notebooks.note.edit"],
    ["search bases", "pulse", "pulse.base.search"],
    ["run Pulse SQL", "pulse", "pulse.sql.run"],
    ["list comments", "spaces", "spaces.comment.list"],
    ["create a task", "spaces", "spaces.task.create"],
    ["create calendar event", "spaces", "spaces.event.create"],
    ["list people assignable to task", "spaces", "spaces.space.assignee.list"],
    ["list shifts", "venue", "venue.shift.list"],
    ["list my assignments", "venue", "venue.assignment.mine"],
    ["sign up for shift", "venue", "venue.assignment.signup"],
    ["get current weather", "weather", "weather.forecast.current"],
    ["list saved weather locations", "weather", "weather.location.list"],
    ["save a weather location", "weather", "weather.location.create"],
  ] as const)("ranks %s to its expected capability", (query, appId, expectedName) => {
    expect(searchAiTools(toolCatalog, { query, appId }).tools[0]?.name).toBe(expectedName);
  });
});

describe("Capability v2 consumer conformance matrix", () => {
  for (const [surface, evidence] of consumers) {
    test(`${surface} has focused live-checkout coverage`, async () => {
      expect(await Bun.file(new URL(`../${evidence}`, import.meta.url)).exists(), evidence).toBe(true);
    });
  }
});
