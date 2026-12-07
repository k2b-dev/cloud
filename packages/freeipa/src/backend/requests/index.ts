import { createHash, randomBytes } from "node:crypto";
import { sql } from "@k2b/cloud";
import type { SourceAccount } from "@k2b/cloud/contracts";
import { type accountSource, logger } from "@k2b/cloud/services";
import { password } from "@k2b/stdlib";
import type { RequestDirectory, Target } from "./directory";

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
  | "entry_changed"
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
    /** `key` names one approval attempt: a later attempt sends its own new password. */
    welcome: (
      key: string,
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
 * request waits as `unconfirmed` until it holds the proof, so administrators never see one without it.
 */
export const requestForAccount = async (deps: RequestDeps, person: Person, input: RequestInput): Promise<Outcome<{ request: string }>> => {
  if (!(await open(deps))) return refuse("disabled");
  if (!person.signIn) return refuse("reauthenticate");
  if (!person.email) return refuse("refused", { source: "invalid_input" });
  // A request that stopped before it got the proof holds no proof; it gives way to the new one.
  await sql`DELETE FROM freeipa.account_requests WHERE account = ${person.id}::uuid AND status = 'unconfirmed'`;
  let id: string;
  try {
    const [row] = await sql<{ id: string }[]>`INSERT INTO freeipa.account_requests
        (account, handle, email, given_name, family_name, display_name, phone, comment, status, email_confirmed_at)
      VALUES (${person.id}::uuid, ${person.handle}, ${normalize(person.email)}, ${input.givenName}, ${input.familyName},
        ${input.displayName ?? null}, ${input.phone ?? null}, ${input.comment ?? null}, 'unconfirmed', now())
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
  const [ready] = await sql`UPDATE freeipa.account_requests SET status = 'pending', ticket = ${ticket.data.ticket}::uuid
    WHERE id = ${id}::uuid AND status = 'unconfirmed' RETURNING id`;
  if (!ready) {
    // A newer request of the person replaced this one meanwhile.
    await deps.source.dropTicket({ ticket: ticket.data.ticket });
    return refuse("already_requested");
  }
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

/** An approval attempt: it holds the request while every update names it, and knows the entry it may lock. */
type Claim = { row: Row; attempt: string; target: Target | null };

/** Refreshes the claim before the next step; false once another attempt took the request over. */
const hold = async (claim: Claim) =>
  (
    await sql`UPDATE freeipa.account_requests SET claimed_at = now()
      WHERE id = ${claim.row.id}::uuid AND attempt = ${claim.attempt}::uuid AND status = 'approving' RETURNING id`
  ).length > 0;

/**
 * Ends an attempt that did not finish: the request's entry is locked, so nobody signs in with an account Core did not
 * take, and the request waits again, as `open` once its entry exists, else as `pending`. `forget` gives up a
 * username no entry was made for. An attempt that lost the request to another one changes nothing.
 */
const stop = async (
  deps: RequestDeps,
  claim: Claim,
  code: RequestFailure,
  extra: Omit<RequestError, "code"> = {},
  forget = false,
): Promise<Outcome<never>> => {
  if (!(await hold(claim))) return refuse("not_pending");
  const locked = !claim.target || (await deps.directory.lock(claim.target));
  if (!locked) log.error("The FreeIPA entry of an unfinished approval stays unlocked", { request: claim.row.id });
  await sql`UPDATE freeipa.account_requests SET status = CASE WHEN external_id IS NULL THEN 'pending' ELSE 'open' END,
      handle = CASE WHEN ${forget} AND external_id IS NULL AND account IS NULL THEN NULL ELSE handle END,
      creating_at = CASE WHEN ${forget} AND external_id IS NULL THEN NULL ELSE creating_at END,
      failure = ${locked ? code : "entry_unlocked"}, claimed_at = NULL, attempt = NULL
    WHERE id = ${claim.row.id}::uuid AND attempt = ${claim.attempt}::uuid AND status = 'approving'`;
  return refuse(code, extra);
};

/**
 * An administrator approves a request. It holds no database lock while FreeIPA answers: the request is claimed by
 * one attempt, every later update names that attempt, and an attempt that stopped can be taken over after five
 * minutes. Every step can run again: the username is kept before FreeIPA creates the entry, and the entry carries the
 * request's marker, so a later attempt finds it. Core takes the entry as a new account (a person without one) or
 * moves the person's Core account with the proof from the request. Until the welcome mail is out, any failure locks
 * the entry, and the request waits for an administrator to approve again or decline.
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
  const claim: Claim = { row, attempt, target: null };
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

/** Core takes the account: as a new one, or the person's Core account moves with the proof. Core's refusal, or null. */
const intoCore = async (deps: RequestDeps, row: Row, observedAt: string, account: SourceAccount): Promise<string | null> => {
  if (!row.account) {
    const stored = await deps.source.upsert({ observedAt, account });
    return stored.ok ? (stored.data.conflicts[0]?.code ?? null) : stored.error.code;
  }
  if (!row.ticket) return "ticket_invalid";
  const moved = await deps.source.changeSource({ direction: "takeover", ticket: row.ticket, observedAt, account });
  if (moved.ok) return null;
  // An earlier attempt reached Core and may have moved the account with the proof before it stopped. Then Core holds
  // the entry as an account already, and an update creates nothing and meets no conflict. An account that did not
  // move still has the username, so the update is a conflict, never a second account.
  if (moved.error.code !== "ticket_invalid" || !row.core_at) return moved.error.code;
  const known = await deps.source.upsert({ observedAt, account });
  if (!known.ok) return known.error.code;
  if (known.data.accounts.created > 0) log.error("Core created an account for a request to move one", { request: row.id });
  return known.data.accounts.created === 0 && known.data.conflicts.length === 0 ? null : moved.error.code;
};

const approveClaimed = async (
  deps: RequestDeps,
  claim: Claim,
  input: { handle?: string },
  actor: string,
  locale: string,
): Promise<Outcome<{ handle: string }>> => {
  const { row, attempt } = claim;
  const marker = `Cloud account request ${row.id}`;
  // A person's account keeps its username; so does a request once FreeIPA was asked to create its entry.
  const handle = row.account || row.creating_at ? row.handle : (input.handle ?? null);
  if (!handle) return stop(deps, claim, "handle_required");
  if (row.creating_at) claim.target = { handle, marker, externalId: row.external_id };

  // Reserved before the entry is read, so Core orders the account against every snapshot.
  const status = await deps.source.status();
  if (!status.ok) return stop(deps, claim, "unavailable");
  if (!status.data.owned || !status.data.next) return stop(deps, claim, "disabled");

  const secret = temporaryPassword();
  let target: Target;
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
    if (!row.creating_at) {
      const [kept] = await sql`UPDATE freeipa.account_requests SET handle = ${handle}, creating_at = now(), claimed_at = now()
        WHERE id = ${row.id}::uuid AND attempt = ${attempt}::uuid AND status = 'approving' RETURNING id`;
      if (!kept) return refuse("not_pending");
      claim.target = { handle, marker, externalId: null };
    }
    const created = await deps.directory.create({
      handle,
      marker,
      givenName: row.given_name,
      familyName: row.family_name,
      displayName: nameOf(row),
      email: row.email,
      password: secret,
      expiresAt: await deps.expiry(),
    });
    if (created.kind === "exists") {
      // Another entry has the name: it is not this request's to lock, and the administrator picks another name.
      claim.target = null;
      return stop(deps, claim, "entry_exists", {}, true);
    }
    if (created.kind === "unavailable") return stop(deps, claim, "directory_unavailable");
    target = { handle, marker, externalId: created.externalId };
    claim.target = target;
    const [stored] = await sql`UPDATE freeipa.account_requests SET external_id = ${created.externalId}, claimed_at = now()
      WHERE id = ${row.id}::uuid AND attempt = ${attempt}::uuid AND status = 'approving' RETURNING id`;
    if (!stored) return refuse("not_pending");
  } else {
    target = { handle, marker, externalId: row.external_id };
    if (!(await hold(claim))) return refuse("not_pending");
    const reopened = await deps.directory.reopen(target, secret);
    if (reopened === "other") {
      claim.target = null;
      return stop(deps, claim, "entry_changed");
    }
    if (reopened === "unavailable") return stop(deps, claim, "directory_unavailable");
  }

  if (!(await hold(claim))) return refuse("not_pending");
  const provisioned = await deps.directory.provision(target);
  if (provisioned.kind === "other") {
    claim.target = null;
    return stop(deps, claim, "entry_changed");
  }
  if (provisioned.kind === "unavailable") return stop(deps, claim, "directory_unavailable");
  if (provisioned.kind === "out_of_scope") return stop(deps, claim, "refused", { source: "out_of_scope" });
  const { account } = provisioned;

  const [reaching] = await sql`UPDATE freeipa.account_requests SET core_at = now(), claimed_at = now()
    WHERE id = ${row.id}::uuid AND attempt = ${attempt}::uuid AND status = 'approving' RETURNING id`;
  if (!reaching) return refuse("not_pending");
  const refusal = await intoCore(deps, row, status.data.next.observedAt, account);
  if (refusal === "account_source_unavailable") return stop(deps, claim, "unavailable");
  if (refusal) return stop(deps, claim, "refused", { source: refusal });

  // The person learns the password before the request counts as done; a failed mail leaves the entry locked.
  if (!(await hold(claim))) return refuse("not_pending");
  const expiresAt = account.expiresAt ? new Date(account.expiresAt) : null;
  await deps.mail.welcome(`${row.id}:${attempt}`, row.email, { handle, password: secret, expiresAt }, locale);
  const [done] = await sql`UPDATE freeipa.account_requests SET status = 'completed', ticket = NULL, failure = NULL,
      claimed_at = NULL, attempt = NULL, processed_by = ${actor}::uuid, processed_at = now()
    WHERE id = ${row.id}::uuid AND attempt = ${attempt}::uuid AND status = 'approving' RETURNING id`;
  return done ? ok({ handle }) : refuse("not_pending");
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
