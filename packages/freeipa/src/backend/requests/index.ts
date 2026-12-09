import { createHash, randomBytes } from "node:crypto";
import { sql } from "@k2b/cloud";
import type { SourceAccount } from "@k2b/cloud/contracts";
import { type accountSource, LASTING_ACCESS_SIGN_IN_SECONDS, logger } from "@k2b/cloud/services";
import { password } from "@k2b/stdlib";
import type { Changed, RequestDirectory, Target } from "./directory";
import { type Held, withRequestLock } from "./lock";

const log = logger("freeipa:requests");

/** How long a confirmation link works, and how long an unconfirmed request keeps its email. */
const CONFIRM_HOURS = 24;
/**
 * The deadline of one approval: its FreeIPA steps end with it, and it stops before its next step. It fits the approval
 * route's longest idle time (240 seconds), so the administrator gets the answer.
 */
export const APPROVAL_SECONDS = 180;
/**
 * How long a FreeIPA write may still land after the step that sent it stopped waiting for the answer: at most one
 * approval's deadline. A request waits this long after an approval that ended without every answer, so a late write
 * of it never meets the next approval or decline.
 */
const SETTLE_SECONDS = APPROVAL_SECONDS;
/**
 * A signed-in submission older than this can no longer get Core's proof: its sign-in is past Core's ten minutes. One
 * minute more covers clocks. Its row then gives way to a new submission.
 */
const SUBMISSION_SECONDS = LASTING_ACCESS_SIGN_IN_SECONDS + 60;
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
  /** Core's code when `failure` is `refused`, such as `local_linux_identity`. */
  failureSource: string | null;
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
  | "settling"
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
  failure_source: string | null;
  /** The approval that works on the request while it is `approving`. */
  settles_at: Date | null;
  attempt: string | null;
  /** Set before FreeIPA is asked to create the entry: the username stays, and the entry is found by its marker. */
  creating_at: Date | null;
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
  failureSource: row.failure_source,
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
 * request waits as `unconfirmed` until it holds the proof, so administrators never see one without it.
 */
export const requestForAccount = async (deps: RequestDeps, person: Person, input: RequestInput): Promise<Outcome<{ request: string }>> => {
  if (!(await open(deps))) return refuse("disabled");
  const { signIn } = person;
  if (!signIn) return refuse("reauthenticate");
  if (!person.email) return refuse("refused", { source: "invalid_input" });
  // A submission that stopped before it got the proof gives way once its sign-in can no longer get one.
  await sql`DELETE FROM freeipa.account_requests WHERE account = ${person.id}::uuid AND status = 'unconfirmed'
    AND created_at < now() - make_interval(secs => ${SUBMISSION_SECONDS})`;
  // The row is the person's one submission at a time: Core keeps one proof per account, so a second issue would
  // replace the proof of the first.
  const [row] = await sql<{ id: string }[]>`INSERT INTO freeipa.account_requests
      (account, handle, email, given_name, family_name, display_name, phone, comment, status, email_confirmed_at)
    VALUES (${person.id}::uuid, ${person.handle}, ${normalize(person.email)}, ${input.givenName}, ${input.familyName},
      ${input.displayName ?? null}, ${input.phone ?? null}, ${input.comment ?? null}, 'unconfirmed', now())
    ON CONFLICT DO NOTHING RETURNING id`;
  if (!row) return refuse("already_requested");
  const ticket = await deps.source.ticketForRequest(signIn, { request: row.id });
  if (!ticket.ok) {
    await sql`DELETE FROM freeipa.account_requests WHERE id = ${row.id}::uuid AND status = 'unconfirmed'`;
    if (ticket.error.code === "reauthenticate") return refuse("reauthenticate");
    if (ticket.error.code === "account_source_unavailable") return refuse("unavailable");
    return refuse("refused", { source: ticket.error.code });
  }
  const [ready] = await sql`UPDATE freeipa.account_requests SET status = 'pending', ticket = ${ticket.data.ticket}::uuid
    WHERE id = ${row.id}::uuid AND status = 'unconfirmed' RETURNING id`;
  if (ready) return ok({ request: row.id });
  await deps.source.dropTicket({ ticket: ticket.data.ticket });
  return refuse("already_requested");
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

const markerOf = (id: string) => `Cloud account request ${id}`;

/** The request's entry, once FreeIPA was asked to create it. */
const targetOf = (row: Row): Target | null =>
  row.creating_at && row.handle ? { handle: row.handle, marker: markerOf(row.id), externalId: row.external_id } : null;

/**
 * An approval holds the request's lock for its whole run, so no other approval or decline acts on the request
 * meanwhile. `held` tells whether the lock still holds; `signal` ends its FreeIPA steps at the route's deadline.
 */
type Claim = { row: Row; attempt: string; held: Held; signal: AbortSignal; target: Target | null; unanswered: boolean };

/** Whether the approval may take its next step. */
const holds = async (claim: Claim) => !claim.signal.aborted && (await claim.held());

/** Stores a step's result. */
const advance = async (claim: Claim, set: { handle?: string; creating?: true; externalId?: string }) => {
  await sql`UPDATE freeipa.account_requests SET handle = COALESCE(${set.handle ?? null}, handle),
      creating_at = CASE WHEN ${!!set.creating} THEN now() ELSE creating_at END,
      external_id = COALESCE(${set.externalId ?? null}, external_id)
    WHERE id = ${claim.row.id}::uuid AND attempt = ${claim.attempt}::uuid`;
};

/**
 * Ends an approval that did not finish: the request's entry is locked, and the request waits again, as `open` once
 * its entry exists, else as `pending`. `forget` gives up a username no entry was made for. An approval whose lock
 * ended changes nothing more; the entry stays as the next approval finds it.
 */
const stop = async (
  deps: RequestDeps,
  claim: Claim,
  code: RequestFailure,
  extra: Omit<RequestError, "code"> = {},
  forget = false,
): Promise<Outcome<never>> => {
  // FreeIPA may still apply a write whose answer did not come. Kept on the claim, so a later stop of the same
  // approval, after an error in this one, still leaves the request settling.
  if (code === "directory_unavailable") claim.unanswered = true;
  // Without its lock the approval leaves the request settling as claimed: its last writes may still land.
  if (!(await claim.held())) {
    await relockDeclined(deps, claim);
    return refuse("unavailable");
  }
  // The lock's deadline starts before its settle time is stored, so it ends within it. Only an approval that still
  // owns the request sends it.
  const deadline = AbortSignal.timeout(APPROVAL_SECONDS * 1000);
  if (claim.target && !((await settleFrom(claim.row.id, { status: "approving", attempt: claim.attempt })) && (await claim.held())))
    return refuse("unavailable");
  const locked = !claim.target || (await deps.directory.lock(claim.target, deadline));
  if (!locked) {
    // A lock without an answer may still land; a later stop of this approval keeps that, too.
    claim.unanswered = true;
    log.error("The FreeIPA entry of an unfinished approval may be open", { request: claim.row.id });
  }
  await sql`UPDATE freeipa.account_requests SET status = CASE WHEN external_id IS NULL THEN 'pending' ELSE 'open' END,
      handle = CASE WHEN ${forget} AND external_id IS NULL AND account IS NULL THEN NULL ELSE handle END,
      creating_at = CASE WHEN ${forget} AND external_id IS NULL THEN NULL ELSE creating_at END,
      failure = ${locked ? code : "entry_unlocked"}, failure_source = ${(locked && extra.source) || null},
      claimed_at = NULL, attempt = NULL,
      settles_at = CASE WHEN ${claim.unanswered} THEN now() + make_interval(secs => ${SETTLE_SECONDS}) END
    WHERE id = ${claim.row.id}::uuid AND attempt = ${claim.attempt}::uuid`;
  return refuse(code, extra);
};

/**
 * Keeps the request settling while a FreeIPA write sent now may still land: for a step's deadline and the settle time
 * after it. Stored before the write, so it holds also when the process stops before the answer.
 */
const settleFrom = async (id: string, as: { status: string; attempt: string | null }, owner = as.attempt) =>
  (
    await sql`UPDATE freeipa.account_requests
      SET settles_at = now() + make_interval(secs => ${APPROVAL_SECONDS + SETTLE_SECONDS}), attempt = ${owner}::uuid
      WHERE id = ${id}::uuid AND status = ${as.status} AND attempt IS NOT DISTINCT FROM ${as.attempt}::uuid
      RETURNING id`
  ).length > 0;

/** Why a request cannot be decided now. */
const unavailableAs = async (id: string): Promise<RequestFailure> => {
  const [found] = await sql<{ status: string }[]>`SELECT status FROM freeipa.account_requests WHERE id = ${id}::uuid`;
  if (!found) return "not_found";
  return ["pending", "open", "approving"].includes(found.status) ? "settling" : "not_pending";
};

/**
 * An approval that lost its lock leaves the request to the next holder, but a FreeIPA write it sent before may land
 * after that holder declined the request and locked the entry. The entry of a declined request is locked again.
 */
const relockDeclined = async (deps: RequestDeps, claim: Claim) => {
  if (!claim.target) return;
  const [now] = await sql<{ status: string }[]>`SELECT status FROM freeipa.account_requests WHERE id = ${claim.row.id}::uuid`;
  if (now?.status === "denied" && !(await deps.directory.lock(claim.target, AbortSignal.timeout(APPROVAL_SECONDS * 1000))))
    log.error("The FreeIPA entry of a declined request may be open", { request: claim.row.id });
};

/**
 * An administrator approves a request. The approval holds the request's lock, not a row lock, while FreeIPA and Core
 * answer; a second approval or a decline meanwhile is refused. A request left `approving` by a process that stopped
 * can be approved again at once: the lock ended with that process. FreeIPA creates the entry locked, marked with
 * the request, and only the last step unlocks it, after Core took the account and the welcome mail went out. Every
 * step can run again: the username is kept before the entry is created, and a later approval finds the entry by its
 * marker.
 */
export const approve = async (
  deps: RequestDeps,
  id: string,
  input: { handle?: string },
  actor: string,
  locale: string,
): Promise<Outcome<{ handle: string }>> => {
  if (!(await deps.accepting())) return refuse("disabled");
  return withRequestLock(id, refuse("not_pending"), async (held) => {
    const attempt = crypto.randomUUID();
    // The deadline starts before the claim stores its settle time, so it ends within it.
    const signal = AbortSignal.timeout(APPROVAL_SECONDS * 1000);
    // Until it settles, the request belongs to its last approval: a process that stopped or lost its lock may still
    // have FreeIPA writes on the way, which land before its deadline and the settle time after it.
    const [row] = await sql<Row[]>`UPDATE freeipa.account_requests
      SET status = 'approving', claimed_at = now(), attempt = ${attempt}::uuid,
        settles_at = now() + make_interval(secs => ${APPROVAL_SECONDS + SETTLE_SECONDS})
      WHERE id = ${id}::uuid AND status IN ('pending', 'open', 'approving') AND (settles_at IS NULL OR settles_at <= now())
      RETURNING *`;
    if (!row) return refuse(await unavailableAs(id));
    const claim: Claim = { row, attempt, held, signal, target: targetOf(row), unanswered: false };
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
  });
};

/**
 * Core takes the account: as a new one, or the person's Core account moves with the proof. Returns Core's refusal,
 * or null. An earlier approval may have moved the account and used the proof before it stopped; Core then names the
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
  if (moved.error.code !== "ticket_invalid") return moved.error.code;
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
  const marker = markerOf(row.id);

  // Reserved before the entry is read, so Core orders the account against every snapshot.
  const first = await deps.source.status();
  if (!first.ok) return stop(deps, claim, "unavailable");
  if (!first.data.owned || !first.data.next) return stop(deps, claim, "disabled");

  let fresh = false;
  if (!row.external_id) {
    // Checked once, before FreeIPA is first asked: no account may have the email, and Core keeps the username. A
    // later approval finds the entry first, which Core may already hold as an account.
    if (!row.creating_at) {
      if (!row.account) {
        const taken = await deps.source.emailTaken({ email: row.email });
        if (!taken.ok) return stop(deps, claim, "unavailable");
        if (taken.data.taken) return stop(deps, claim, "email_taken");
      }
      if (!(await holds(claim))) return stop(deps, claim, "unavailable");
      const reserved = await deps.source.reserveHandle({ kind: "account", handle, ...(row.account ? { account: row.account } : {}) });
      if (!reserved.ok) {
        if (reserved.error.code === "handle_taken")
          return stop(deps, claim, "handle_taken", reserved.error.suggestion ? { suggestion: reserved.error.suggestion } : {});
        if (reserved.error.code === "account_source_unavailable") return stop(deps, claim, "unavailable");
        return stop(deps, claim, "refused", { source: reserved.error.code });
      }
      if (!(await holds(claim))) return stop(deps, claim, "unavailable");
      await advance(claim, { handle, creating: true });
    }
    claim.target = { handle, marker, externalId: null };
    if (!(await holds(claim))) return stop(deps, claim, "unavailable");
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
    fresh = created.fresh;
    claim.target = { handle, marker, externalId: created.externalId };
    await advance(claim, { externalId: created.externalId });
  }
  const target = claim.target ?? { handle, marker, externalId: row.external_id };
  claim.target = target;

  const fails = (changed: Changed) => {
    if (changed === "done") return null;
    if (changed === "other") claim.target = null;
    return stop(deps, claim, changed === "other" ? "entry_changed" : "directory_unavailable");
  };
  // An entry an earlier approval made may have been opened since: it is locked again first.
  if (!fresh) {
    if (!(await holds(claim))) return stop(deps, claim, "unavailable");
    if (!(await deps.directory.lock(target, signal))) return stop(deps, claim, "directory_unavailable");
  }
  if (!(await holds(claim))) return stop(deps, claim, "unavailable");
  const provisioned = await deps.directory.provision(target, signal);
  if (provisioned.kind === "other") {
    claim.target = null;
    return stop(deps, claim, "entry_changed");
  }
  if (provisioned.kind === "unavailable") return stop(deps, claim, "directory_unavailable");
  if (provisioned.kind === "out_of_scope") return stop(deps, claim, "refused", { source: "out_of_scope" });

  // Core takes the account while its entry is still locked.
  if (!(await holds(claim))) return stop(deps, claim, "unavailable");
  const refusal = await intoCore(deps, row, first.data.next.observedAt, provisioned.account);
  if (refusal === "account_source_unavailable") return stop(deps, claim, "unavailable");
  if (refusal) return stop(deps, claim, "refused", { source: refusal });

  // A password is written only after the notification service took the mail that tells it, so whenever the entry
  // opens, also by a write of an earlier approval that lands late, the person knows its password. A mail the service
  // did not take leaves the entry locked and without the password.
  if (!(await holds(claim))) return stop(deps, claim, "unavailable");
  const secret = temporaryPassword();
  const expiresAt = provisioned.account.expiresAt ? new Date(provisioned.account.expiresAt) : null;
  if (!(await deps.mail.welcome(`${row.id}:${claim.attempt}`, row.email, { handle, password: secret, expiresAt }, locale)))
    return stop(deps, claim, "mail_failed");
  if (!(await holds(claim))) return stop(deps, claim, "unavailable");
  const prepared = fails(await deps.directory.setPassword(target, secret, signal));
  if (prepared) return prepared;

  if (!(await holds(claim))) return stop(deps, claim, "unavailable");
  const unlocked = fails(await deps.directory.unlock(target, signal));
  if (unlocked) return unlocked;
  // Core learns that the entry is open, with an observation newer than the first.
  if (!(await holds(claim))) return stop(deps, claim, "unavailable");
  const second = await deps.source.status();
  if (!second.ok || !second.data.next) return stop(deps, claim, "unavailable");
  if (!(await holds(claim))) return stop(deps, claim, "unavailable");
  const opened = await deps.directory.provision(target, signal);
  if (opened.kind !== "account") return stop(deps, claim, "directory_unavailable");
  if (!(await holds(claim))) return stop(deps, claim, "unavailable");
  const stored = await deps.source.upsert({ observedAt: second.data.next.observedAt, account: opened.account });
  if (!stored.ok || stored.data.conflicts.length) return stop(deps, claim, "unavailable");

  const [completed] = await sql`UPDATE freeipa.account_requests SET status = 'completed', ticket = NULL, failure = NULL,
      failure_source = NULL, claimed_at = NULL, attempt = NULL, settles_at = NULL, processed_by = ${actor}::uuid, processed_at = now()
    WHERE id = ${row.id}::uuid AND attempt = ${claim.attempt}::uuid
    RETURNING id`;
  if (!completed) {
    await relockDeclined(deps, claim);
    return refuse("unavailable");
  }
  return ok({ handle });
};

/**
 * An administrator declines a request; with a reason, the person gets it by email. Core's proof ends with it. The
 * decline holds the request's lock like an approval, and locks an entry an approval made first; while it cannot, the
 * request stays.
 */
export const deny = async (
  deps: RequestDeps,
  id: string,
  reason: string | undefined,
  actor: string,
  locale: string,
): Promise<Outcome<{ denied: true }>> => {
  const declined = await withRequestLock(id, refuse("not_pending"), async (held) => {
    const [found] = await sql<(Row & { unsettled: boolean })[]>`SELECT *, COALESCE(settles_at > now(), false) AS unsettled
      FROM freeipa.account_requests WHERE id = ${id}::uuid`;
    if (!found) return refuse("not_found");
    // A request left `approving` by a process that stopped is declined like an open one, once it settled.
    if (!["pending", "open", "approving"].includes(found.status)) return refuse("not_pending");
    if (found.unsettled) return refuse("settling");
    const target = targetOf(found);
    // The decline owns the request by its own token, as an approval by its attempt, and keeps it settling while its
    // lock may still land. The deadline starts first, so it ends within that time.
    const decision = crypto.randomUUID();
    const deadline = AbortSignal.timeout(APPROVAL_SECONDS * 1000);
    if (!((await settleFrom(found.id, found, decision)) && (await held()))) return refuse("unavailable");
    if (target && !(await deps.directory.lock(target, deadline))) return refuse("directory_unavailable");
    // Declined only while the decline still owns the request and holds its lock: one that lost them while FreeIPA
    // answered never overwrites what the next holder did, and gives back an entry an approval opened meanwhile.
    const [denied] = (await held())
      ? await sql`UPDATE freeipa.account_requests SET status = 'denied', denied_reason = ${reason ?? null}, ticket = NULL,
            claimed_at = NULL, attempt = NULL, settles_at = NULL, processed_by = ${actor}::uuid, processed_at = now()
          WHERE id = ${found.id}::uuid AND attempt = ${decision}::uuid
          RETURNING id`
      : [];
    if (!denied) {
      const [now] = await sql<{ status: string }[]>`SELECT status FROM freeipa.account_requests WHERE id = ${found.id}::uuid`;
      if (target && now?.status === "completed") await deps.directory.unlock(target, AbortSignal.timeout(APPROVAL_SECONDS * 1000));
      return refuse("unavailable");
    }
    return ok({ email: found.email, ticket: found.ticket });
  });
  if (!declined.ok) return declined;
  if (declined.data.ticket) await deps.source.dropTicket({ ticket: declined.data.ticket });
  if (reason?.trim() && !(await deps.mail.denied(id, declined.data.email, reason.trim(), locale)))
    log.warn("The reason for a declined request was not sent", { request: id });
  return ok({ denied: true as const });
};
