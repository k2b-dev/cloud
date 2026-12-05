import { sql } from "@k2b/cloud";
import { CODE_LIST_MAX_ITEMS, CodeCheckedVersionManifestSchema, type CodeOwnerPages, type codeOwnerPages } from "@k2b/cloud/contracts";
import type { z } from "zod";
import { type CodeContext, codePerson, readCodeOwner } from "./access";
import { describeCodePages } from "./page-links";
import { type CodeRow, mapCode } from "./store";

/**
 * One owner snapshot for API, CLI and host navigation, for every member of the owner. The unique resource-owner index
 * bounds the Code lookup; one active manifest and one live owner read serve every page, without per-page SQL or
 * execution.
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
  // Members of the owner may open its Code's pages: whoever the owner app's canonical reader lets read the owner gets
  // their links (title and path), with or without Code rights; nothing else of the Code. The live read also hides
  // the pages of a deleted owner before cleanup arrives, for explicit Code shares too.
  if (!(await readCodeOwner(code.owner, context))) return empty;
  // As links only, a member's navigation is the one a Code reader gets; it grants no Code read.
  const viewer = { codeId: code.id, person, permission: "reader" as const };
  const links = describeCodePages(code.id, { id: row.active_version_id, manifest: manifest.data }, viewer);
  context.signal?.throwIfAborted();
  return { pages: links.pages.slice(0, CODE_LIST_MAX_ITEMS), hasMore: links.pages.length > CODE_LIST_MAX_ITEMS };
}
