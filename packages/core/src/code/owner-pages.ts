import { sql } from "@k2b/cloud";
import { CODE_LIST_MAX_ITEMS, CodeCheckedVersionManifestSchema, type CodeOwnerPages, codeOwnerPages } from "@k2b/cloud/contracts";
import type { z } from "zod";
import { type CodeContext, codePermission, codePerson, readCodeOwner } from "./access";
import { describeCodePages } from "./page-links";
import { type CodeRow, mapCode } from "./store";

/**
 * One owner snapshot for API, CLI and host navigation. The unique resource-owner index bounds the Code lookup;
 * one active manifest and the normal Code permission check serve every page, without per-page SQL or execution.
 */
export async function readCodeOwnerPages(input: z.infer<typeof codeOwnerPages.input>, context: CodeContext): Promise<CodeOwnerPages> {
  const person = codePerson(context);
  const empty: CodeOwnerPages = { pages: [], hasMore: false };
  if (person.profile !== "user") return empty;
  const [row] = await sql<(CodeRow & { manifest: unknown })[]>`SELECT c.*,v.manifest FROM code.codes c
    JOIN code.versions v ON v.code_id=c.id AND v.id=c.active_version_id
    WHERE c.owner_kind='resource' AND c.owner_type=${input.owner.type} AND c.owner_id=${input.owner.id}
      AND c.service_account_id IS NOT NULL
      AND (c.state='active' OR (c.state='paused' AND c.pause_reason='manual'))
      AND NOT EXISTS(SELECT 1 FROM code.version_revocations r WHERE r.version_id=v.id)`;
  if (!row) return empty;
  const manifest = CodeCheckedVersionManifestSchema.safeParse(row.manifest);
  if (!manifest.success || !row.active_version_id) return empty;
  const code = mapCode(row);
  // Resolve the owner once, also for explicit Code shares: a deleted owner must disappear before cleanup arrives.
  // This request-local answer is reused by the canonical permission check, never accepted from the caller.
  const readContext: CodeContext = { ...context, ownerReaderAnswer: null };
  if (!(await readCodeOwner(code.owner, readContext))) return empty;
  const permission = await codePermission(code, readContext);
  if (!permission) return empty;
  const links = describeCodePages(code.id, { id: row.active_version_id, manifest: manifest.data }, { codeId: code.id, person, permission });
  context.signal?.throwIfAborted();
  return { pages: links.pages.slice(0, CODE_LIST_MAX_ITEMS), hasMore: links.pages.length > CODE_LIST_MAX_ITEMS };
}
