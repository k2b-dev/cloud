import type { sql } from "@k2b/cloud";
import { fail, ok, type Result } from "@k2b/stdlib";
import { draftAdoptionMessages } from "../draft-adoption-messages";
import { type MailRequestContext, userBackedActor } from "./auth";
import { hasHumanDraftDocumentEdit } from "./draft-document-adoption";
import { mailDraftDocumentLog } from "./draft-document-log";

export const humanDraftEditor = (context: MailRequestContext): boolean => userBackedActor(context) != null;

type Target = { db: typeof sql; mailboxId: string; draftId: string; signal?: AbortSignal };

/** Recover human provenance even when publication outlived its SQL transaction. */
export const refreshDraftAdoption = async ({ db, mailboxId, draftId, signal }: Target): Promise<Date | string | null> => {
  const [row] = await db<
    {
      adopted_at: Date | string | null;
      edit_mode: string;
      doc_state: Uint8Array | null;
      doc_cursor: string | null;
      doc_generation: string | number;
      coverage: string;
    }[]
  >`SELECT adopted_at, edit_mode, doc_state, doc_cursor, doc_generation,
      GREATEST(COALESCE(doc_seq, 0), COALESCE(doc_idle_through, 0))::text AS coverage
    FROM mail.drafts WHERE id = ${draftId}::uuid AND mailbox_id = ${mailboxId}::uuid FOR UPDATE`;
  if (!row || row.adopted_at !== null) return row?.adopted_at ?? null;
  if (row.edit_mode !== "shared" || !row.doc_state) return null;
  const topic = mailDraftDocumentLog.topic();
  const head = await topic.latestCursor({ tenantId: draftId });
  // An idle proof covers absent tenant events in the pruned global prefix.
  // The row lock keeps the pruner from advancing beyond this committed proof.
  const after = Number(row.coverage) > 0 ? topic.cursorAt(Number(row.coverage)) : row.doc_cursor;
  if (!head || (after && topic.cursorSequence(head) <= topic.cursorSequence(after))) return null;
  const edited = await hasHumanDraftDocumentEdit({
    state: row.doc_state,
    generation: String(row.doc_generation),
    events: topic.replay({ tenantId: draftId, after: after ?? topic.cursorAt(0), until: head, signal }),
  });
  if (!edited) return null;
  const [adopted] = await db<{ adopted_at: Date | string }[]>`UPDATE mail.drafts
    SET adopted_at = COALESCE(adopted_at, now())
    WHERE id = ${draftId}::uuid AND mailbox_id = ${mailboxId}::uuid RETURNING adopted_at`;
  return adopted?.adopted_at ?? null;
};

/**
 * Call after access checks, inside the transaction that owns the content write. Gustav never silently replaces a
 * suggestion a person has taken over. A draft a person wrote stays open to Gustav as before, because Gustav changes
 * it only when someone asks.
 */
export const requireDraftContentWrite = async (params: Target & { context: MailRequestContext }): Promise<Result<void>> => {
  const adopted = await refreshDraftAdoption(params);
  if (adopted === null || humanDraftEditor(params.context)) return ok();
  const [draft] = await params.db<{ author_kind: string }[]>`SELECT author_kind FROM mail.drafts
    WHERE id = ${params.draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid`;
  return draft?.author_kind === "service_account"
    ? fail({ code: "DRAFT_ADOPTED", status: 409, message: draftAdoptionMessages.resolve(["en"]).t.adopted })
    : ok();
};
