import { createHash, randomBytes } from "node:crypto";
import { sql } from "@k2b/cloud";
import type { SourceAccount } from "@k2b/cloud/contracts";
import { type accountSource, logger } from "@k2b/cloud/services";
import { password } from "@k2b/stdlib";
import type { RequestDirectory } from "./directory";

const log = logger("freeipa:requests");

/** How long a confirmation link works, and how long an unconfirmed request keeps its email. */
const CONFIRM_HOURS = 24;
/** An approval that stopped, for example with its process, can be taken over after this time. */
const CLAIM_MINUTES = 5;
/** Expired unconfirmed requests removed per new request: bounded work that keeps the table small. */
const CLEANUP_BATCH = 100;
export const REQUEST_PAGE = 50;

/** What a person sends; the names become the directory entry. */
export type RequestInput = {
  givenName: string;
  familyName: string;
  displayName?: string;
  phone?: string;
  comment?: string;
};

export type RequestStatus = "unconfirmed" | "pending" | "approving" | "open" | "completed" | "denied" | "withdrawn";

/** A request as administrators see it; never the ticket or the confirmation token. */
export type AccountRequest = {
  id: string;
  account: string | null;
  handle: string | null;
  email: string;
  givenName: string;
  familyName: string;
  displayName: string | null;
  phone: string | null;
  comment: string | null;
  status: RequestStatus;
  failure: string | null;
  createdAt: string;
};

export type RequestFailure =
  | "disabled"
  | "not_found"
  | "already_requested"
  | "not_pending"
  | "reauthenticate"
  | "handle_required"
  | "handle_taken"
  | "email_taken"
  | "entry_exists"
  | "directory_unavailable"
  | "refused"
  | "unavailable";

/** `source` names Core's refusal, such as `ticket_invalid` or the code of an account conflict. */
export type RequestError = { code: RequestFailure; suggestion?: string; source?: string };
export type Outcome<T> = { ok: true; data: T } | { ok: false; error: RequestError };
const ok = <T>(data: T): Outcome<T> => ({ ok: true, data });

type Source = Pick<
  typeof accountSource,
  "status" | "emailTaken" | "reserveHandle" | "upsert" | "changeSource" | "ticketForRequest" | "dropTicket"
>;

/** What the flows use; tests replace the directory, Core, and the mail. */
export type RequestDeps = {
  source: Source;
  directory: RequestDirectory;
  /** Whether the administrators accept requests (`freeipa.account_requests`). */
  accepting: () => Promise<boolean>;
  /** Core's expiry for a new FreeIPA account, or null for none. */
  expiry: () => Promise<Date | null>;
  mail: {
    confirm: (email: string, token: string, locale: string) => Promise<void>;
    signIn: (email: string, locale: string) => Promise<void>;
    denied: (request: string, email: string, reason: string, locale: string) => Promise<void>;
    welcome: (
      request: string,
      email: string,
      entry: { handle: string; password: string; expiresAt: Date | null },
      locale: string,
    ) => Promise<void>;
  };
};

type Row = {
  id: string;
  account: string | null;
  handle: string | null;
  email: string;
  given_name: string;
  family_name: string;
  display_name: string | null;
  phone: string | null;
  comment: string | null;
  status: RequestStatus;
  ticket: string | null;
  external_id: string | null;
  failure: string | null;
  created_at: Date;
};

const view = (row: Row): AccountRequest => ({
  id: row.id,
  account: row.account,
  handle: row.handle,
  email: row.email,
  givenName: row.given_name,
  familyName: row.family_name,
  displayName: row.display_name,
  phone: row.phone,
  comment: row.comment,
  status: row.status,
  failure: row.failure,
  createdAt: row.created_at.toISOString(),
});

const refuse = (code: RequestFailure, extra: Omit<RequestError, "code"> = {}): Outcome<never> => ({
  ok: false,
  error: { code, ...extra },
});
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const normalize = (email: string) => email.trim().toLowerCase();
const nameOf = (row: Pick<Row, "display_name" | "given_name" | "family_name">) =>
  row.display_name?.trim() || `${row.given_name} ${row.family_name}`.trim();
/** A temporary password; FreeIPA asks for a new one at the first sign-in. */
const temporaryPassword = () => password.random({ length: 20, uppercase: true, numbers: true, symbols: true });
const isUniqueViolation = (error: unknown) => (error as { errno?: string; code?: string })?.errno === "23505";

/** Owner and switch: requests reach FreeIPA only while this application writes Core's FreeIPA accounts. */
const open = async (deps: RequestDeps) => {
  if (!(await deps.accepting())) return false;
  const status = await deps.source.status();
  return status.ok && status.data.owned;
};

/**
 * A person without an account asks for one. The answer never tells whether an account with the email exists: an
 * email that has one gets a mail asking to sign in and request there, any other gets a confirmation link, and a
 * request already open for the email gets nothing new. The request reaches the administrators once confirmed.
 */
export const requestWithoutAccount = async (
  deps: RequestDeps,
  input: RequestInput & { email: string },
  locale: string,
): Promise<Outcome<{ accepted: true }>> => {
  if (!(await open(deps))) return refuse("disabled");
  const email = normalize(input.email);
  await sql`DELETE FROM freeipa.account_requests WHERE id IN (
      SELECT id FROM freeipa.account_requests
      WHERE status = 'unconfirmed' AND created_at < now() - make_interval(hours => ${CONFIRM_HOURS})
      ORDER BY created_at LIMIT ${CLEANUP_BATCH})`;
  const taken = await deps.source.emailTaken({ email });
  if (!taken.ok) return refuse("unavailable");
  if (taken.data.taken) {
    await deps.mail.signIn(email, locale);
    return ok({ accepted: true as const });
  }
  const token = randomBytes(32).toString("base64url");
  // A new link replaces one that was not used; a confirmed request stays as it is.
  const [stored] = await sql<{ id: string }[]>`INSERT INTO freeipa.account_requests
      (email, given_name, family_name, display_name, phone, comment, status, confirm_token_hash)
    VALUES (${email}, ${input.givenName}, ${input.familyName}, ${input.displayName ?? null}, ${input.phone ?? null},
      ${input.comment ?? null}, 'unconfirmed', ${tokenHash(token)})
    ON CONFLICT (email) WHERE status IN ('unconfirmed', 'pending', 'approving', 'open') DO UPDATE SET
      given_name = EXCLUDED.given_name, family_name = EXCLUDED.family_name, display_name = EXCLUDED.display_name,
      phone = EXCLUDED.phone, comment = EXCLUDED.comment, confirm_token_hash = EXCLUDED.confirm_token_hash, created_at = now()
    WHERE freeipa.account_requests.status = 'unconfirmed'
    RETURNING id`;
  if (stored) await deps.mail.confirm(email, token, locale);
  return ok({ accepted: true as const });
};

/** The link from the confirmation mail: the request reaches the administrators. A used or old link does nothing. */
export const confirmEmail = async (token: string): Promise<{ confirmed: boolean }> => {
  const [confirmed] = await sql`UPDATE freeipa.account_requests
    SET status = 'pending', email_confirmed_at = now(), confirm_token_hash = NULL
    WHERE confirm_token_hash = ${tokenHash(token)} AND status = 'unconfirmed'
      AND created_at >= now() - make_interval(hours => ${CONFIRM_HOURS})
    RETURNING id`;
  return { confirmed: !!confirmed };
};

/** The signed-in person: their Core account, and their browser sign-in for Core's proof. */
export type Person = { id: string; handle: string; email: string | null; signIn: { userId: string; sid: string } | null };

/**
 * A signed-in person asks for a FreeIPA account for their Core account. Core issues its proof for moving the account
 * now, bound to this request and the person's current sign-in; it needs a sign-in from the last ten minutes.
 */
export const requestForAccount = async (deps: RequestDeps, person: Person, input: RequestInput): Promise<Outcome<{ request: string }>> => {
  if (!(await open(deps))) return refuse("disabled");
  if (!person.signIn) return refuse("reauthenticate");
  if (!person.email) return refuse("refused", { source: "invalid_input" });
  let id: string;
  try {
    const [row] = await sql<{ id: string }[]>`INSERT INTO freeipa.account_requests
        (account, handle, email, given_name, family_name, display_name, phone, comment, status, email_confirmed_at)
      VALUES (${person.id}::uuid, ${person.handle}, ${normalize(person.email)}, ${input.givenName}, ${input.familyName},
        ${input.displayName ?? null}, ${input.phone ?? null}, ${input.comment ?? null}, 'pending', now())
      RETURNING id`;
    id = row!.id;
  } catch (error) {
    if (isUniqueViolation(error)) return refuse("already_requested");
    throw error;
  }
  const ticket = await deps.source.ticketForRequest(person.signIn, { request: id });
  if (!ticket.ok) {
    await sql`DELETE FROM freeipa.account_requests WHERE id = ${id}::uuid`;
    if (ticket.error.code === "reauthenticate") return refuse("reauthenticate");
    if (ticket.error.code === "account_source_unavailable") return refuse("unavailable");
    return refuse("refused", { source: ticket.error.code });
  }
  await sql`UPDATE freeipa.account_requests SET ticket = ${ticket.data.ticket}::uuid WHERE id = ${id}::uuid`;
  return ok({ request: id });
};

/** The signed-in person's open request, if any. */
export const requestOf = async (account: string): Promise<AccountRequest | null> => {
  const [row] = await sql<Row[]>`SELECT * FROM freeipa.account_requests
    WHERE account = ${account}::uuid AND status IN ('pending', 'approving', 'open')`;
  return row ? view(row) : null;
};

/** The person withdraws a request no administrator is working on; Core's proof ends with it. */
export const withdraw = async (deps: Pick<RequestDeps, "source">, account: string): Promise<{ withdrawn: boolean }> => {
  const [row] = await sql<{ ticket: string | null }[]>`WITH previous AS (
      SELECT id, ticket FROM freeipa.account_requests WHERE account = ${account}::uuid AND status = 'pending' FOR UPDATE)
    UPDATE freeipa.account_requests r SET status = 'withdrawn', ticket = NULL, processed_at = now()
    FROM previous WHERE r.id = previous.id
    RETURNING previous.ticket::text AS ticket`;
  if (row?.ticket) await deps.source.dropTicket({ ticket: row.ticket });
  return { withdrawn: !!row };
};

/** Requests that wait for an administrator, oldest first; `after` continues from the last request of a page. */
export const listRequests = async (after?: string): Promise<{ requests: AccountRequest[]; next: string | null }> => {
  const rows = await sql<Row[]>`SELECT * FROM freeipa.account_requests
    WHERE status IN ('pending', 'approving', 'open')
      AND (${after ?? null}::uuid IS NULL OR (created_at, id) > (
        SELECT created_at, id FROM freeipa.account_requests WHERE id = ${after ?? null}::uuid))
    ORDER BY created_at, id LIMIT ${REQUEST_PAGE + 1}`;
  const page = rows.slice(0, REQUEST_PAGE);
  return { requests: page.map(view), next: rows.length > REQUEST_PAGE ? (page.at(-1)?.id ?? null) : null };
};

/** Gives an approval back: a request whose entry exists waits as `open`, else as `pending`. */
const release = async (id: string, failure: string | null) => {
  await sql`UPDATE freeipa.account_requests SET status = CASE WHEN external_id IS NULL THEN 'pending' ELSE 'open' END,
      failure = ${failure}, claimed_at = NULL
    WHERE id = ${id}::uuid AND status = 'approving'`;
};

/**
 * An administrator approves a request. It holds no database lock while FreeIPA answers: the request is claimed
 * first, so a second approval is refused, and every step can run again. Core reserves the username; FreeIPA creates
 * the entry, and Core takes it as a new account (a person without one) or moves the person's Core account with
 * the proof from the request. Should Core refuse after the entry exists, the entry is locked and the request
 * waits as `open` until an administrator approves again or declines.
 */
export const approve = async (
  deps: RequestDeps,
  id: string,
  input: { handle?: string },
  actor: string,
  locale: string,
): Promise<Outcome<{ handle: string }>> => {
  const [row] = await sql<Row[]>`UPDATE freeipa.account_requests SET status = 'approving', claimed_at = now()
    WHERE id = ${id}::uuid AND (status IN ('pending', 'open')
      OR (status = 'approving' AND claimed_at < now() - make_interval(mins => ${CLAIM_MINUTES})))
    RETURNING *`;
  if (!row) {
    const [exists] = await sql`SELECT 1 FROM freeipa.account_requests WHERE id = ${id}::uuid`;
    return refuse(exists ? "not_pending" : "not_found");
  }
  try {
    return await approveClaimed(deps, row, input, actor, locale);
  } catch (error) {
    await release(id, "unavailable");
    throw error;
  }
};

const approveClaimed = async (
  deps: RequestDeps,
  row: Row,
  input: { handle?: string },
  actor: string,
  locale: string,
): Promise<Outcome<{ handle: string }>> => {
  const stop = async (code: RequestFailure, extra: Omit<RequestError, "code"> = {}) => {
    await release(row.id, code);
    return refuse(code, extra);
  };
  // A person's account keeps its username; a created entry keeps its own.
  const handle = row.account || row.external_id ? row.handle : (input.handle ?? null);
  if (!handle) return stop("handle_required");
  const status = await deps.source.status();
  if (!status.ok || !status.data.owned || !status.data.next) return stop("disabled");
  if (!row.account) {
    const taken = await deps.source.emailTaken({ email: row.email });
    if (!taken.ok) return stop("unavailable");
    if (taken.data.taken) return stop("email_taken");
  }
  const reserved = await deps.source.reserveHandle({ kind: "account", handle, ...(row.account ? { account: row.account } : {}) });
  if (!reserved.ok) {
    if (reserved.error.code === "handle_taken")
      return stop("handle_taken", reserved.error.suggestion ? { suggestion: reserved.error.suggestion } : {});
    if (reserved.error.code === "account_source_unavailable") return stop("unavailable");
    return stop("refused", { source: reserved.error.code });
  }

  const secret = temporaryPassword();
  const expiresAt = await deps.expiry();
  let externalId = row.external_id;
  if (externalId) {
    if (!(await deps.directory.reopen(handle, secret))) return stop("directory_unavailable");
  } else {
    const created = await deps.directory.create({
      handle,
      givenName: row.given_name,
      familyName: row.family_name,
      displayName: nameOf(row),
      email: row.email,
      password: secret,
      expiresAt,
    });
    if (created.kind === "exists") return stop("entry_exists");
    if (created.kind === "unavailable") return stop("directory_unavailable");
    externalId = created.externalId;
    // Stored at once: a later attempt reuses this entry instead of creating a second one.
    await sql`UPDATE freeipa.account_requests SET external_id = ${externalId}, handle = ${handle} WHERE id = ${row.id}::uuid`;
  }

  const account: SourceAccount = {
    externalId,
    handle,
    profile: "user",
    givenName: row.given_name,
    familyName: row.family_name,
    displayName: nameOf(row),
    email: row.email,
    expiresAt: expiresAt?.toISOString() ?? null,
    locked: false,
    admin: false,
  };
  const { observedAt } = status.data.next;
  const stored = row.account
    ? row.ticket
      ? await deps.source.changeSource({ direction: "takeover", ticket: row.ticket, observedAt, account })
      : null
    : await deps.source.upsert({ observedAt, account });
  const refusal = !stored
    ? "ticket_invalid"
    : !stored.ok
      ? stored.error.code
      : "conflicts" in stored.data && stored.data.conflicts.length
        ? (stored.data.conflicts[0]?.code ?? "invalid_input")
        : null;
  if (refusal) {
    if (refusal === "account_source_unavailable") return stop("unavailable");
    // Nobody signs in with an entry Core did not take; the request waits for an administrator.
    if (!(await deps.directory.lock(handle))) log.error("A FreeIPA entry Core did not take stays unlocked", { request: row.id });
    return stop("refused", { source: refusal });
  }

  await sql`UPDATE freeipa.account_requests SET status = 'completed', ticket = NULL, failure = NULL, claimed_at = NULL,
      processed_by = ${actor}::uuid, processed_at = now()
    WHERE id = ${row.id}::uuid`;
  await deps.mail.welcome(row.id, row.email, { handle, password: secret, expiresAt }, locale);
  return ok({ handle });
};

/** An administrator declines a request; with a reason, the person gets it by email. Core's proof ends with it. */
export const deny = async (
  deps: RequestDeps,
  id: string,
  reason: string | undefined,
  actor: string,
  locale: string,
): Promise<Outcome<{ denied: true }>> => {
  const [row] = await sql<{ email: string; ticket: string | null }[]>`WITH previous AS (
      SELECT id, ticket FROM freeipa.account_requests WHERE id = ${id}::uuid AND status IN ('pending', 'open') FOR UPDATE)
    UPDATE freeipa.account_requests r SET status = 'denied', denied_reason = ${reason ?? null}, ticket = NULL,
      processed_by = ${actor}::uuid, processed_at = now()
    FROM previous WHERE r.id = previous.id
    RETURNING r.email, previous.ticket::text AS ticket`;
  if (!row) {
    const [exists] = await sql`SELECT 1 FROM freeipa.account_requests WHERE id = ${id}::uuid`;
    return refuse(exists ? "not_pending" : "not_found");
  }
  if (row.ticket) await deps.source.dropTicket({ ticket: row.ticket });
  if (reason?.trim()) await deps.mail.denied(id, row.email, reason.trim(), locale);
  return ok({ denied: true as const });
};
