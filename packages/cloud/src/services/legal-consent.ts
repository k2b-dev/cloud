import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { sql } from "../runtime/clients";
import { isAccountAllowed } from "./account-category-policy";
import { isAccountExpired } from "./account-model";
import { audit } from "./audit";
import { verifySessionToken } from "./identity";
import { getIdentityRuntimeConfig } from "./identity/runtime-config";
import { LEGAL_DOCUMENT_KEYS, type LegalDocument, legalDocuments } from "./legal-documents";
import { toPgTextArray } from "./postgres";
import { session } from "./session";
import { sharedWorkstationIdleSeconds, withinIdleLimit } from "./session/shared-workstation";
import { loadJwtSessionUser } from "./session/user";
import * as settings from "./settings";

/** A document as the consent page shows it: when it last changed, whether it changed since the person agreed, and what
 * the operator says is new. */
export type LegalReviewDocument = LegalDocument & { updatedAt: Date | null; changed: boolean; changes: string[] };

/** Acceptance at a browser sign-in: first use, and again after the terms or privacy policy changed. A sign-in is
 * pending while the person has not agreed to the current version; agreeing ends the wait of every pending sign-in of
 * that person. Sessions that already run keep working until their next sign-in. */
export const legalConsent = {
  documents: legalDocuments,

  /** The current documents beside the person's last acceptance, for the consent page. */
  review: async (userId: string): Promise<{ version: string; acceptedAt: Date | null; documents: LegalReviewDocument[] }> => {
    const current = await legalDocuments();
    const source = (document: LegalDocument) => `legal.${document.kind}.${document.mode === "external" ? "url" : "content"}`;
    const keys = current.documents.flatMap((document) => [
      `legal.${document.kind}.mode`,
      source(document),
      `legal.${document.kind}.changes`,
    ]);
    const [[acceptance], stamps, notes] = await Promise.all([
      sql<{ accepted_at: Date; documents: string }[]>`
        SELECT accepted_at, documents::text AS documents FROM auth.legal_acceptances WHERE user_id = ${userId}::uuid
      `,
      sql<{ key: string; updated_at: Date }[]>`
        SELECT key, updated_at FROM settings.entries WHERE key = ANY(${toPgTextArray(keys)}::text[])
      `,
      Promise.all(current.documents.map((document) => settings.get<string>(`legal.${document.kind}.changes`))),
    ]);
    const stamp = (key: string) => stamps.find((row) => row.key === key)?.updated_at ?? null;
    const accepted = acceptance ? (JSON.parse(acceptance.documents) as LegalDocument[]) : [];
    const acceptedAt = acceptance?.accepted_at ?? null;
    return {
      version: current.version,
      acceptedAt,
      documents: current.documents.map((document, index) => {
        const times = [stamp(`legal.${document.kind}.mode`), stamp(source(document))].filter((time) => time !== null);
        const changed =
          acceptedAt !== null &&
          !accepted.some((old) => old.kind === document.kind && old.mode === document.mode && old.value === document.value);
        // A note written before the person last agreed tells of an older change, not of this one.
        const noteAt = stamp(`legal.${document.kind}.changes`);
        const fresh = changed && noteAt !== null && noteAt >= acceptedAt;
        return {
          ...document,
          updatedAt: times.length ? new Date(Math.max(...times.map((time) => time.getTime()))) : null,
          changed,
          changes: fresh ? changeLines(notes[index] ?? "") : [],
        };
      }),
    };
  },

  // Deliberately separate from ordinary session authentication. Callers must
  // never use this identity to authorize application data or issue credentials.
  pending: async (c: Context) => {
    const token = session.getToken(c);
    const claims = token ? await verifySessionToken(token) : null;
    if (!claims) return null;
    const { groupsAdmin } = await getIdentityRuntimeConfig();
    const user = await loadJwtSessionUser({
      userId: claims.sub,
      sid: claims.sid,
      authEpoch: claims.auth_epoch,
      groupsAdmin,
      allowPendingLegalConsent: true,
    });
    if (!user || isAccountExpired(user.accountExpires)) return null;
    const [row] = await sql<
      { pending: boolean }[]
    >`SELECT legal_pending AS pending FROM auth.session_families WHERE sid = ${claims.sid}::uuid`;
    return row?.pending ? { user, sid: claims.sid, authEpoch: claims.auth_epoch } : null;
  },

  accept: async (c: Context, version: string) => {
    const pending = await legalConsent.pending(c);
    if (!pending) throw new HTTPException(401, { message: "Sign in again to continue." });
    const stale = () => new HTTPException(409, { message: "The documents changed. Reload and review them again." });
    // a quick answer for a page that shows an older version; the decision below is made under the locks
    if ((await legalDocuments()).version !== version) throw stale();
    const familyIdle = withinIdleLimit(sql`sf.last_input_at`, await sharedWorkstationIdleSeconds());
    await sql.begin(async (tx) => {
      const [user] = await tx<{ id: string; provider: "local" | "ipa"; profile: "guest" | "user"; pending: boolean }[]>`
        SELECT u.id, u.provider, u.profile, sf.legal_pending AS pending FROM auth.users u JOIN auth.session_families sf ON sf.user_id = u.id
        JOIN auth.signing_keys sk ON sk.kid = sf.signing_kid AND sk.state <> 'revoked'
        WHERE u.id = ${pending.user.id}::uuid AND sf.sid = ${pending.sid}::uuid
          AND u.auth_epoch = ${pending.authEpoch} AND sf.auth_epoch = u.auth_epoch
          AND sf.revoked_at IS NULL AND sf.expires_at > now() AND ${familyIdle}
          AND (u.account_expires IS NULL OR u.account_expires > now())
        FOR UPDATE OF u, sf
      `;
      if (!user || !(await isAccountAllowed(user, tx))) throw new HTTPException(401, { message: "Sign in again to continue." });
      // an acceptance of this account that came first (another tab, a double submit) already let this sign-in go on
      if (!user.pending) return;
      // The documents as stored now, held until this acceptance commits: the administration's save of a document
      // takes the same advisory locks, and every write locks its row. A version published meanwhile is refused here,
      // so no sign-in that waits for newer documents is let through by an acceptance of older ones.
      for (const key of LEGAL_DOCUMENT_KEYS) await tx`SELECT pg_advisory_xact_lock(hashtext(${`settings:${key}`}))`;
      await tx`SELECT key FROM settings.entries WHERE key = ANY(${toPgTextArray(LEGAL_DOCUMENT_KEYS)}::text[]) FOR SHARE`;
      const stored = await settings.readStates(LEGAL_DOCUMENT_KEYS, tx);
      const current = await legalDocuments(async (key) => stored.get(key)?.value);
      if (current.version !== version) throw stale();
      const documents = JSON.stringify(current.documents);
      await tx`
        INSERT INTO auth.legal_acceptances (user_id, session_id, document_version, documents)
        VALUES (${pending.user.id}::uuid, ${pending.sid}::uuid, ${current.version}, ${documents}::text::jsonb)
        ON CONFLICT (user_id) DO UPDATE SET accepted_at = now(), session_id = EXCLUDED.session_id,
          document_version = EXCLUDED.document_version, documents = EXCLUDED.documents
      `;
      // The person agreed to the newest documents, which settles every earlier version a sign-in of theirs waits for.
      // Sign-in holds the same user row while it decides, so no sign-in falls between the two.
      await tx`
        UPDATE auth.session_families SET legal_pending = false
        WHERE user_id = ${pending.user.id}::uuid AND legal_pending AND revoked_at IS NULL
      `;
      // The acceptance row keeps only the latest agreement; the audit log keeps each one.
      await audit.record(
        {
          action: "auth.legal.accept",
          outcome: "allowed",
          actor: { userId: pending.user.id },
          target: { type: "user", id: pending.user.id },
          metadata: { version: current.version, documents: current.documents.map((document) => document.kind) },
        },
        tx,
      );
    });
  },
};

/** The operator's note on what is new, one point per line; list markers at a line's start are dropped. */
const changeLines = (note: string) =>
  note
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*•]\s+)?/, "").trim())
    .filter(Boolean);
