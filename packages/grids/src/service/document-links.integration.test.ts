import { beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { testFor, testInfra } from "../../../../scripts/fixtures/test-infra";
import { insertTestDocumentArtifact, testShortId } from "../integration-test-utils";
import { migrate } from "../migrate";
import {
  createDocumentLink,
  getDocument,
  listDocumentLinksForDocument,
  recordDocumentLinkAccess,
  resolveDocumentLinkDownload,
  revokeDocumentLink,
} from "./documents";

const postgresTest = testFor("database");

const uuid = () => Bun.randomUUIDv7();

type DocumentLinkFixture = {
  baseId: string;
  tableId: string;
  recordId: string;
  snapshotId: string;
  documentId: string;
  artifactFileId: string;
};

const insertFixture = async (): Promise<DocumentLinkFixture> => {
  const baseId = uuid();
  const tableId = uuid();
  const recordId = uuid();
  const snapshotId = uuid();
  const templateId = uuid();
  const documentId = uuid();
  const documentNumber = `INV-${documentId.slice(0, 8)}`;

  await sql`
    INSERT INTO grids.bases (id, short_id, name)
    VALUES (${baseId}::uuid, ${testShortId()}, 'Document link integration')
  `;
  await sql`
    INSERT INTO grids.tables (id, short_id, base_id, name, position)
    VALUES (${tableId}::uuid, ${testShortId()}, ${baseId}::uuid, 'Invoices', 0)
  `;
  await sql`INSERT INTO grids.records (id, short_id, table_id, data) VALUES (${recordId}::uuid, ${testShortId()}, ${tableId}::uuid, '{}'::jsonb)`;
  await sql`
    INSERT INTO grids.document_templates (id, short_id, table_id, name, source, renderer_kind, html, number_template, filename_template)
    VALUES (${templateId}::uuid, ${testShortId()}, ${tableId}::uuid, 'Invoice', 'from table Invoices', 'html', '<p>Invoice</p>', 'INV-{{ series.value }}', '{{ document.number }}.pdf')
  `;
  await sql`
    INSERT INTO grids.record_snapshots (id, short_id, base_id, table_id, record_id, root, graph)
    VALUES (
      ${snapshotId}::uuid,
      ${testShortId()},
      ${baseId}::uuid,
      ${tableId}::uuid,
      ${recordId}::uuid,
      ${{ id: recordId, tableId, data: { Name: "Invoice 1" } }}::jsonb,
      ${{ rootId: `${tableId}:${recordId}`, records: {} }}::jsonb
    )
  `;
  const artifact = await insertTestDocumentArtifact({ documentId, baseId, tableId, recordId, filename: "invoice-1.pdf" });
  await sql`
    INSERT INTO grids.documents (primary_artifact_key,
      id, short_id, template_id, snapshot_id, base_id, table_id, record_id,
      document_number, filename, tags, template_snapshot, render_data,
      renderer_kind, renderer_version, template_revision, issued_actor
    )
    VALUES ('pdf',
      ${documentId}::uuid,
      ${testShortId()},
      ${templateId}::uuid,
      ${snapshotId}::uuid,
      ${baseId}::uuid,
      ${tableId}::uuid,
      ${recordId}::uuid,
      ${documentNumber},
      'invoice-1.pdf',
      '{}'::text[],
      ${{ renderer: { kind: "html", body: "<p>{{ document.number }}</p>", numberTemplate: "INV-{{ series.value }}", filenameTemplate: "{{ document.number }}.pdf" } }}::jsonb,
      ${{ document: { number: documentNumber, createdAt: "2026-07-07T00:00:00.000Z" } }}::jsonb,
      'html', ${artifact.rendererVersion}, ${artifact.templateRevision}, '{"kind":"system"}'::jsonb
    )
  `;
  await artifact.attach();

  return { baseId, tableId, recordId, snapshotId, documentId, artifactFileId: artifact.fileId };
};

const cleanupFixture = async (fixture: DocumentLinkFixture): Promise<void> => {
  void fixture;
};

beforeAll(async () => {
  if (testInfra.database) await migrate();
});

describe("document links integration", () => {
  postgresTest("creates hashed expiring links and rejects revoked links", async () => {
    const fixture = await insertFixture();
    try {
      const document = await getDocument(fixture.documentId);
      if (!document) throw new Error("Fixture Document missing");

      const rejectedExport = await createDocumentLink({
        document: {
          ...document,
          primaryArtifactKey: "page",
          artifacts: [{ ...document.artifacts[0]!, key: "page", mimeType: "text/html" }],
        },
        input: { expiresIn: "30d" },
        actorId: null,
      });
      expect(rejectedExport.ok).toBe(false);
      if (!rejectedExport.ok) expect(rejectedExport.error.code).toBe("BAD_INPUT");
      expect(await listDocumentLinksForDocument(document.id)).toEqual([]);
      const csvExport = await createDocumentLink({
        document: {
          ...document,
          primaryArtifactKey: "csv",
          artifacts: [{ ...document.artifacts[0]!, key: "csv", mimeType: "text/csv" }],
        },
        input: { expiresIn: "1d" },
        actorId: null,
      });
      expect(csvExport.ok).toBe(true);

      const sharerId = uuid();
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
        VALUES (${sharerId}::uuid, ${`share-${sharerId}`}, 'local', 'user', '  Mia Lindqvist  ')`;
      const created = await createDocumentLink({
        document,
        input: { expiresIn: "30d", comment: "Customer copy" },
        actorId: sharerId,
      });
      expect(created.ok).toBe(true);
      if (!created.ok) throw new Error(created.error.message);
      expect(created.data.token.startsWith("gdl_")).toBe(true);
      expect(created.data.link.comment).toBe("Customer copy");
      expect(new Date(created.data.link.expiresAt).getTime()).toBeGreaterThan(Date.now());

      const [stored] = await sql<Array<{ token_hash: string }>>`
        SELECT token_hash
        FROM grids.document_links
        WHERE id = ${created.data.link.id}::uuid
      `;
      expect(stored?.token_hash).toBeTruthy();
      expect(stored?.token_hash).not.toBe(created.data.token);

      const listed = await listDocumentLinksForDocument(document.id);
      expect(listed.map((link) => link.id)).toContain(created.data.link.id);

      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          const resolved = await resolveDocumentLinkDownload(created.data.token);
          expect(resolved.ok).toBe(true);
          if (resolved.ok) {
            expect(resolved.data.document.id).toBe(document.id);
            expect(resolved.data.link.accessCount).toBe(0);
            expect(resolved.data.sharedBy).toBe("Mia Lindqvist");
          }
        });
        // Token (with the sharer's display name), document, and artifacts: no extra identity lookup.
        expect(statements).toHaveLength(3);
      } finally {
        await meter.close();
      }

      const accessed = await recordDocumentLinkAccess(created.data.link.id);
      expect(accessed.ok).toBe(true);
      if (accessed.ok) {
        expect(accessed.data.accessCount).toBe(1);
        expect(accessed.data.lastAccessedAt).toBeTruthy();
      }

      const revoked = await revokeDocumentLink({ linkId: created.data.link.id, actorId: null });
      expect(revoked.ok).toBe(true);
      if (revoked.ok) expect(revoked.data.revokedAt).toBeTruthy();

      const afterRevoke = await resolveDocumentLinkDownload(created.data.token);
      expect(afterRevoke.ok).toBe(false);
      const accessAfterRevoke = await recordDocumentLinkAccess(created.data.link.id);
      expect(accessAfterRevoke.ok).toBe(false);
    } finally {
      await cleanupFixture(fixture);
    }
  });
});
