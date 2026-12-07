import { createHash, randomBytes } from "node:crypto";
import { sql } from "@k2b/cloud";
import type { SourceAccount } from "@k2b/cloud/contracts";
import { type accountSource, logger } from "@k2b/cloud/services";
import { password } from "@k2b/stdlib";
import type { Changed, RequestDirectory, Target } from "./directory";

const log = logger("freeipa:requests");

/** How long a confirmation link works, and how long an unconfirmed request keeps its email. */
const CONFIRM_HOURS = 24;
/** An approval that stopped, for example with its process, can be taken over after this time. */
const CLAIM_MINUTES = 5;
/**
 * The deadline of one approval attempt: its FreeIPA steps end with it. It fits the approval route's longest idle time
 * (240 seconds) and ends well before another attempt may take the request over.
 */
export const APPROVAL_SECONDS = 180;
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
  | "entry_changed"
  | "directory_unavailable"
  | "mail_failed"
  | "refused"
  | "unavailable";

/** `source` names Core's refusal, such as `ticket_invalid` or the code of an account conflict. */
export type RequestError = { code: RequestFailure; suggestion?: string; source?: string };
export type Outcome<T> = { ok: true; data: T } | { ok: false; error: RequestError };
const ok = <T>(data: T): Outcome<T> => ({ ok: true, data });

type Source = Pick<
  typeof accountSource,
  "status" | "emailTaken" | "reserveHandle" | "upsert" | "changeSource" | "accountOf" | "ticketForRequest" | "dropTicket"
>;

/** What the flows use; tests replace the directory, Core, and the mail. */
export type RequestDeps = {
  source: Source;
  directory: RequestDirectory;
  /** Whether the administrators accept requests (`freeipa.account_requests`). */
  accepting: () => Promise<boolean>;
  /** Core's expiry for a new FreeIPA account, or null for none. */
  expiry: () => Promise<Date | null>;
  /** Each answers whether the notification service took the mail for delivery. */
  mail: {
    confirm: (email: string, token: string, locale: string) => Promise<boolean>;
    signIn: (email: string, locale: string) => Promise<boolean>;
    denied: (request: string, email: string, reason: string, locale: string) => Promise<boolean>;
    /** `key` names one approval attempt: a later attempt sends its own new password. */
    welcome: (
      key: string,
      email: string,
      entry: { handle: string; password: string; expiresAt: Date | null },
      locale: string,
    ) => Promise<boolean>;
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
  /** The approval attempt that holds the request while it is `approving`. */
  attempt: string | null;
  /** Set before FreeIPA is asked to create the entry: the username stays, and the entry is found by its marker. */
  creating_at: Date | null;
  /** Set before Core is asked to take the account. */
  core_at: Date | null;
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
    if (!(await deps.mail.signIn(email, locale))) log.warn("A sign-in hint for a request was not sent");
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
  // The answer stays the same; the person asks again if no link arrives.
  if (stored && !(await deps.mail.confirm(email, token, locale))) log.warn("A confirmation link was not sent", { request: stored.id });
  return ok({ accepted: true as const });
};

/** The link from the confirmation mail: the request reaches the administrators. A used or old link does nothing. */
export const confirmEmail = async (deps: RequestDeps, token: string): Promise<Outcome<{ confirmed: boolean }>> => {
  if (!(await open(deps))) return refuse("disabled");
  const [confirmed] = await sql`UPDATE freeipa.account_requests
    SET status = 'pending', email_confirmed_at = now(), confirm_token_hash = NULL
    WHERE confirm_token_hash = ${tokenHash(token)} AND status = 'unconfirmed'
      AND created_at >= now() - make_interval(hours => ${CONFIRM_HOURS})
    RETURNING id`;
  return ok({ confirmed: !!confirmed });
};

/** The signed-in person: their Core account, and their browser sign-in for Core's proof. */
export type Person = { id: string; handle: string; email: string | null; signIn: { userId: string; sid: string } | null };

/**
 * A signed-in person asks for a FreeIPA account for their Core account. Core issues its proof for moving the account
 * now, bound to this request and the person's current sign-in; it needs a sign-in from the last ten minutes. The
 * request is stored only with the proof, so administrators never see one without it.
 */
export const requestForAccount = async (deps: RequestDeps, person: Person, input: RequestInput): Promise<Outcome<{ request: string }>> => {
  if (!(await open(deps))) return refuse("disabled");
  const { signIn } = person;
  if (!signIn) return refuse("reauthenticate");
  if (!person.email) return refuse("refused", { source: "invalid_input" });
  const email = normalize(person.email);
  const id = crypto.randomUUID();
  // One submission per account at a time: Core keeps one proof per account, so a second issue would replace the
  // proof of a request that is already stored.
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`freeipa.account_request:${person.id}`}, 0))`;
    const [waiting] = await tx`SELECT 1 FROM freeipa.account_requests
      WHERE (account = ${person.id}::uuid OR email = ${email}) AND status IN ('unconfirmed', 'pending', 'approving', 'open')`;
    if (waiting) return refuse("already_requested");
    const ticket = await deps.source.ticketForRequest(signIn, { request: id });
    if (!ticket.ok) {
      if (ticket.error.code === "reauthenticate") return refuse("reauthenticate");
      if (ticket.error.code === "account_source_unavailable") return refuse("unavailable");
      return refuse("refused", { source: ticket.error.code });
    }
    const [stored] = await tx`INSERT INTO freeipa.account_requests
        (id, account, handle, email, given_name, family_name, display_name, phone, comment, status, email_confirmed_at, ticket)
      VALUES (${id}::uuid, ${person.id}::uuid, ${person.handle}, ${email}, ${input.givenName}, ${input.familyName},
        ${input.displayName ?? null}, ${input.phone ?? null}, ${input.comment ?? null}, 'pending', now(), ${ticket.data.ticket}::uuid)
      ON CONFLICT DO NOTHING RETURNING id`;
    if (stored) return ok({ request: id });
    // A public request for the email arrived meanwhile.
    await deps.source.dropTicket({ ticket: ticket.data.ticket });
    return refuse("already_requested");
  });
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

/** The request's entry, once FreeIPA was asked to create it. */
const targetOf = (row: Row): Target | null =>
  row.creating_at && row.handle ? { handle: row.handle, marker: `Cloud account request ${row.id}`, externalId: row.external_id } : null;

/** An approval attempt: every update names it, and it ends at its deadline, before another attempt may take over. */
type Claim = { row: Row; attempt: string; signal: AbortSignal; target: Target | null };

/** Whether the attempt may take its next step: its time is not up, and no other attempt took the request over. */
const holds = async (claim: Claim) =>
  !claim.signal.aborted &&
  (
    await sql`SELECT 1 FROM freeipa.account_requests
      WHERE id = ${claim.row.id}::uuid AND attempt = ${claim.attempt}::uuid AND status = 'approving'`
  ).length > 0;

/** Stores a step's result, if the attempt still holds the request. */
const advance = async (claim: Claim, set: { handle?: string; creating?: true; externalId?: string; core?: true }) =>
  (
    await sql`UPDATE freeipa.account_requests SET handle = COALESCE(${set.handle ?? null}, handle),
        creating_at = CASE WHEN ${!!set.creating} THEN now() ELSE creating_at END,
        external_id = COALESCE(${set.externalId ?? null}, external_id),
        core_at = CASE WHEN ${!!set.core} THEN now() ELSE core_at END
      WHERE id = ${claim.row.id}::uuid AND attempt = ${claim.attempt}::uuid AND status = 'approving' RETURNING id`
  ).length > 0;

/**
 * Ends an attempt that did not finish. The request's entry is locked first, so a database that fails afterwards
 * cannot leave it open; the request then waits again, as `open` once its entry exists, else as `pending`. `forget`
 * gives up a username no entry was made for. An attempt that lost the request to another one changes nothing.
 */
const stop = async (
  deps: RequestDeps,
  claim: Claim,
  code: RequestFailure,
  extra: Omit<RequestError, "code"> = {},
  forget = false,
): Promise<Outcome<never>> => {
  const [held] = await sql`SELECT 1 FROM freeipa.account_requests
    WHERE id = ${claim.row.id}::uuid AND attempt = ${claim.attempt}::uuid AND status = 'approving'`.catch(() => [true]);
  if (!held) return refuse("not_pending");
  const locked = !claim.target || (await deps.directory.lock(claim.target));
  if (!locked) log.error("The FreeIPA entry of an unfinished approval may be open", { request: claim.row.id });
  await sql`UPDATE freeipa.account_requests SET status = CASE WHEN external_id IS NULL THEN 'pending' ELSE 'open' END,
      handle = CASE WHEN ${forget} AND external_id IS NULL AND account IS NULL THEN NULL ELSE handle END,
      creating_at = CASE WHEN ${forget} AND external_id IS NULL THEN NULL ELSE creating_at END,
      failure = ${locked ? code : "entry_unlocked"}, claimed_at = NULL, attempt = NULL
    WHERE id = ${claim.row.id}::uuid AND attempt = ${claim.attempt}::uuid AND status = 'approving'`;
  return refuse(code, extra);
};

/**
 * An administrator approves a request. It holds no database lock while FreeIPA answers: one attempt claims the
 * request, every later update names it, and it ends at its deadline; another attempt may take a stopped one over
 * only after the claim time, which is longer. FreeIPA creates the entry locked, marked with the request, and only
 * the last step unlocks it, after Core took the account and the welcome mail went out. Every step can run again:
 * the username is kept before the entry is created, and a later attempt finds the entry by its marker.
 */
export const approve = async (
  deps: RequestDeps,
  id: string,
  input: { handle?: string },
  actor: string,
  locale: string,
): Promise<Outcome<{ handle: string }>> => {
  if (!(await deps.accepting())) return refuse("disabled");
  const attempt = crypto.randomUUID();
  const [row] = await sql<Row[]>`UPDATE freeipa.account_requests
    SET status = 'approving', claimed_at = now(), attempt = ${attempt}::uuid
    WHERE id = ${id}::uuid AND (status IN ('pending', 'open')
      OR (status = 'approving' AND claimed_at < now() - make_interval(mins => ${CLAIM_MINUTES})))
    RETURNING *`;
  if (!row) {
    const [exists] = await sql`SELECT 1 FROM freeipa.account_requests WHERE id = ${id}::uuid`;
    return refuse(exists ? "not_pending" : "not_found");
  }
  const claim: Claim = { row, attempt, signal: AbortSignal.timeout(APPROVAL_SECONDS * 1000), target: targetOf(row) };
  try {
    return await approveClaimed(deps, claim, input, actor, locale);
  } catch (error) {
    await stop(deps, claim, "unavailable").catch((cause) =>
      log.error("An unfinished approval was not given back", {
        request: id,
        error: cause instanceof Error ? cause.message : String(cause),
      }),
    );
    throw error;
  }
};

/**
 * Core takes the account: as a new one, or the person's Core account moves with the proof. Returns Core's refusal,
 * or null. An earlier attempt may have moved the account and used the proof before it stopped; Core then names the
 * person's account as the entry's. Asking creates nothing.
 */
const intoCore = async (deps: RequestDeps, row: Row, observedAt: string, account: SourceAccount): Promise<string | null> => {
  if (!row.account) {
    const stored = await deps.source.upsert({ observedAt, account });
    return stored.ok ? (stored.data.conflicts[0]?.code ?? null) : stored.error.code;
  }
  if (!row.ticket) return "ticket_invalid";
  const moved = await deps.source.changeSource({ direction: "takeover", ticket: row.ticket, observedAt, account });
  if (moved.ok) return null;
  if (moved.error.code !== "ticket_invalid" || !row.core_at) return moved.error.code;
  const holder = await deps.source.accountOf({ externalId: account.externalId });
  if (!holder.ok) return holder.error.code;
  return holder.data.account === row.account ? null : moved.error.code;
};

const approveClaimed = async (
  deps: RequestDeps,
  claim: Claim,
  input: { handle?: string },
  actor: string,
  locale: string,
): Promise<Outcome<{ handle: string }>> => {
  const { row, signal } = claim;
  // A person's account keeps its username; so does a request once FreeIPA was asked to create its entry.
  const handle = row.account || row.creating_at ? row.handle : (input.handle ?? null);
  if (!handle) return stop(deps, claim, "handle_required");
  const marker = `Cloud account request ${row.id}`;

  // Reserved before the entry is read, so Core orders the account against every snapshot.
  const first = await deps.source.status();
  if (!first.ok) return stop(deps, claim, "unavailable");
  if (!first.data.owned || !first.data.next) return stop(deps, claim, "disabled");

  if (!row.external_id) {
    // Until the entry exists: no account may have the email, and Core keeps the username for it.
    if (!row.account) {
      const taken = await deps.source.emailTaken({ email: row.email });
      if (!taken.ok) return stop(deps, claim, "unavailable");
      if (taken.data.taken) return stop(deps, claim, "email_taken", {}, true);
    }
    const reserved = await deps.source.reserveHandle({ kind: "account", handle, ...(row.account ? { account: row.account } : {}) });
    if (!reserved.ok) {
      if (reserved.error.code === "handle_taken")
        return stop(deps, claim, "handle_taken", reserved.error.suggestion ? { suggestion: reserved.error.suggestion } : {}, true);
      if (reserved.error.code === "account_source_unavailable") return stop(deps, claim, "unavailable");
      return stop(deps, claim, "refused", { source: reserved.error.code });
    }
    if (!(await holds(claim)) || !(await advance(claim, { handle, creating: true }))) return stop(deps, claim, "unavailable");
    claim.target = { handle, marker, externalId: null };
    const created = await deps.directory.create(
      {
        handle,
        marker,
        givenName: row.given_name,
        familyName: row.family_name,
        displayName: nameOf(row),
        email: row.email,
        expiresAt: await deps.expiry(),
      },
      signal,
    );
    if (created.kind === "exists") {
      // Another entry has the name: it is not this request's to lock, and the administrator picks another name.
      claim.target = null;
      return stop(deps, claim, "entry_exists", {}, true);
    }
    if (created.kind === "unavailable") return stop(deps, claim, "directory_unavailable");
    claim.target = { handle, marker, externalId: created.externalId };
    if (!(await advance(claim, { externalId: created.externalId }))) return stop(deps, claim, "unavailable");
  }
  const target = claim.target ?? { handle, marker, externalId: row.external_id };
  claim.target = target;

  const fails = (changed: Changed) => {
    if (changed === "done") return null;
    if (changed === "other") claim.target = null;
    return stop(deps, claim, changed === "other" ? "entry_changed" : "directory_unavailable");
  };
  // A new temporary password on the locked entry, also for one an earlier attempt created.
  const secret = temporaryPassword();
  if (!(await holds(claim))) return stop(deps, claim, "unavailable");
  const prepared = fails(await deps.directory.prepare(target, secret, signal));
  if (prepared) return prepared;
  if (!(await holds(claim))) return stop(deps, claim, "unavailable");
  const provisioned = await deps.directory.provision(target, signal);
  if (provisioned.kind === "other") {
    claim.target = null;
    return stop(deps, claim, "entry_changed");
  }
  if (provisioned.kind === "unavailable") return stop(deps, claim, "directory_unavailable");
  if (provisioned.kind === "out_of_scope") return stop(deps, claim, "refused", { source: "out_of_scope" });

  // Core takes the account while its entry is still locked.
  if (!(await holds(claim)) || !(await advance(claim, { core: true }))) return stop(deps, claim, "unavailable");
  const refusal = await intoCore(deps, row, first.data.next.observedAt, provisioned.account);
  if (refusal === "account_source_unavailable") return stop(deps, claim, "unavailable");
  if (refusal) return stop(deps, claim, "refused", { source: refusal });

  // The person learns the password before the entry opens; a mail Core did not accept leaves it locked.
  if (!(await holds(claim))) return stop(deps, claim, "unavailable");
  const expiresAt = provisioned.account.expiresAt ? new Date(provisioned.account.expiresAt) : null;
  if (!(await deps.mail.welcome(`${row.id}:${claim.attempt}`, row.email, { handle, password: secret, expiresAt }, locale)))
    return stop(deps, claim, "mail_failed");

  if (!(await holds(claim))) return stop(deps, claim, "unavailable");
  const unlocked = fails(await deps.directory.unlock(target, signal));
  if (unlocked) return unlocked;
  // Core learns that the entry is open, with an observation newer than the first.
  const second = await deps.source.status();
  if (!second.ok || !second.data.next) return stop(deps, claim, "unavailable");
  const opened = await deps.directory.provision(target, signal);
  if (opened.kind !== "account") return stop(deps, claim, "directory_unavailable");
  const stored = await deps.source.upsert({ observedAt: second.data.next.observedAt, account: opened.account });
  if (!stored.ok || stored.data.conflicts.length) return stop(deps, claim, "unavailable");

  const [done] = await sql`UPDATE freeipa.account_requests SET status = 'completed', ticket = NULL, failure = NULL,
      claimed_at = NULL, attempt = NULL, processed_by = ${actor}::uuid, processed_at = now()
    WHERE id = ${row.id}::uuid AND attempt = ${claim.attempt}::uuid AND status = 'approving' RETURNING id`;
  return done ? ok({ handle }) : refuse("not_pending");
};

/**
 * An administrator declines a request; with a reason, the person gets it by email. Core's proof ends with it. An
 * entry an approval made for the request is locked first; while it cannot be, the request stays.
 */
export const deny = async (
  deps: RequestDeps,
  id: string,
  reason: string | undefined,
  actor: string,
  locale: string,
): Promise<Outcome<{ denied: true }>> => {
  const [found] = await sql<Row[]>`SELECT * FROM freeipa.account_requests WHERE id = ${id}::uuid`;
  if (!found) return refuse("not_found");
  if (found.status !== "pending" && found.status !== "open") return refuse("not_pending");
  const target = targetOf(found);
  if (target && !(await deps.directory.lock(target))) return refuse("directory_unavailable");
  const [row] = await sql<{ email: string; ticket: string | null }[]>`WITH previous AS (
      SELECT id, ticket FROM freeipa.account_requests WHERE id = ${id}::uuid AND status IN ('pending', 'open') FOR UPDATE)
    UPDATE freeipa.account_requests r SET status = 'denied', denied_reason = ${reason ?? null}, ticket = NULL,
      processed_by = ${actor}::uuid, processed_at = now()
    FROM previous WHERE r.id = previous.id
    RETURNING r.email, previous.ticket::text AS ticket`;
  if (!row) return refuse("not_pending");
  if (row.ticket) await deps.source.dropTicket({ ticket: row.ticket });
  if (reason?.trim() && !(await deps.mail.denied(id, row.email, reason.trim(), locale)))
    log.warn("The reason for a declined request was not sent", { request: id });
  return ok({ denied: true as const });
};
