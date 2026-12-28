import { lazySync, sql } from "@k2b/cloud";
import { accounts, serviceAccounts } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { Lock } from "@k2b/sync";
import {
  type AcquiredDraftLease,
  DRAFT_LEASE_ERROR_CODES,
  DRAFT_LEASE_TTL_MS,
  type DraftLease,
  type DraftLeaseErrorCode,
  type DraftLeaseHolder,
} from "../contracts";
import { requireDraftAccess } from "./access";
import type { MailRequestContext } from "./auth";
import { mailLive } from "./live";

const DRAFT_LEASE_STATE_TTL_MS = 30_000;

type DraftLeaseEntry = {
  holder: DraftLeaseHolder;
  token: string;
  /** Chosen by one editor instance so a retried acquire whose answer was lost gets its own lease back. */
  editorId?: string;
  /** Once shared, no individual editor can know that every other editor has stopped writing. */
  shared?: boolean;
  lock: { resource: string; ownerToken: string; fence: string; expiresAt: string };
  acquiredAt: number;
};

const leaseStore = lazySync((sync) =>
  sync.ephemeral<DraftLeaseEntry>({
    id: "mail.draft-leases",
    ttlMs: DRAFT_LEASE_TTL_MS,
    maxEntries: 1,
    maxValueBytes: 4_000,
  }),
);

const leaseMutex = lazySync((sync) =>
  sync.mutex({
    id: "mail:draft-leases",
    ttlMs: DRAFT_LEASE_TTL_MS,
    retry: { maxAttempts: 1 },
  }),
);

const stateMutex = lazySync((sync) =>
  sync.mutex({
    id: "mail:draft-lease-state",
    ttlMs: DRAFT_LEASE_STATE_TTL_MS,
    retry: { maxAttempts: 4, delayMs: 25 },
  }),
);

/** Prepare request locks while startup still owns resource provisioning. */
export const prepareDraftLeaseLocks = async (): Promise<void> => {
  await Promise.all([leaseMutex().ready(), stateMutex().ready()]);
};

const leaseError = (code: DraftLeaseErrorCode, message: string): Result<never> => fail({ code, message, status: 409 });

const withLeaseState = async <T>(draftId: string, operation: () => Promise<Result<T>>): Promise<Result<T>> => {
  const result = await stateMutex().withLock({ resource: draftId, ttlMs: DRAFT_LEASE_STATE_TTL_MS }, operation);
  return result ?? leaseError(DRAFT_LEASE_ERROR_CODES.BUSY, "Draft lease state is being updated; retry the request");
};

const holderFromContext = (context: MailRequestContext): DraftLeaseHolder => {
  if (context.actor.kind === "user") {
    return {
      kind: "user",
      id: context.actor.user.id,
      displayName: context.actor.user.displayName,
      avatarHash: context.actor.user.avatarHash,
    };
  }
  return {
    kind: "service_account",
    id: context.actor.serviceAccount.id,
    displayName: context.actor.serviceAccount.name,
    avatarHash: context.actor.delegatedUser?.avatarHash ?? null,
  };
};

const sameSignIn = (current: DraftLeaseHolder, asking: DraftLeaseHolder): boolean =>
  current.kind === asking.kind && current.id === asking.id;

/** A person and the programs with all their rights are one holder, like the tabs and devices of a person. */
const sameHolder = async (current: DraftLeaseHolder, asking: DraftLeaseHolder): Promise<boolean> =>
  sameSignIn(current, asking) || serviceAccounts.isOwnActor(await serviceAccounts.ownActors(asking), current.kind, current.id);

const resolveAuthorizedDraft = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  permission: "read" | "write";
}): Promise<Result<string>> => {
  const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, params.permission);
  if (!allowed.ok) return allowed;
  const [draft] = await sql<{ id: string }[]>`
    SELECT id FROM mail.drafts
    WHERE id = ${params.draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid AND origin = 'user' AND state = 'draft'
  `;
  return draft ? ok(draft.id) : fail(err.notFound("Editable draft"));
};

const restoreLock = (lock: DraftLeaseEntry["lock"]): Lock => ({
  ...lock,
  fence: BigInt(lock.fence),
  expiresAt: new Date(lock.expiresAt),
});

const storeLock = (lock: Lock): DraftLeaseEntry["lock"] => ({
  ...lock,
  fence: lock.fence.toString(),
  expiresAt: lock.expiresAt.toISOString(),
});

const currentEntry = async (draftId: string): Promise<{ value: DraftLeaseEntry; updatedAt: Date } | null> =>
  (await leaseStore().snapshot({ tenantId: draftId, prefix: "lease" })).entries.find((entry) => entry.key === "lease") ?? null;

const removeEntry = async (draftId: string, entry: DraftLeaseEntry): Promise<void> => {
  await leaseStore().delete({ tenantId: draftId, key: "lease" });
  await leaseMutex()
    .release(restoreLock(entry.lock))
    .catch(() => false);
};

export const invalidateDraftLeaseAfterSend = async (draftId: string): Promise<Result<void>> => {
  try {
    return await withLeaseState(draftId, async () => {
      const [draft] = await sql<{ state: string }[]>`
        SELECT state FROM mail.drafts WHERE id = ${draftId}::uuid
      `;
      if (!draft || draft.state === "draft") return ok();
      const entry = await currentEntry(draftId);
      if (entry) await removeEntry(draftId, entry.value);
      return ok();
    });
  } catch {
    return fail(err.internal("Failed to invalidate draft lease after send"));
  }
};

const leaseHolderMayEdit = async (holder: DraftLeaseHolder, mailboxId: string, draftId: string): Promise<boolean> => {
  if (holder.kind !== "user") return true;
  const user = await accounts.users.get({ id: holder.id });
  return Boolean(
    user &&
      (
        await requireDraftAccess(
          { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } },
          mailboxId,
          draftId,
          "write",
        )
      ).ok,
  );
};

const currentValidEntry = async (mailboxId: string, draftId: string) => {
  const entry = await currentEntry(draftId);
  if (!entry || (await leaseHolderMayEdit(entry.value.holder, mailboxId, draftId))) return entry;
  await removeEntry(draftId, entry.value);
  return null;
};

const mapLease = (entry: { value: DraftLeaseEntry; updatedAt: Date }, own: boolean): DraftLease => ({
  holder: entry.value.holder,
  own,
  acquiredAt: new Date(entry.value.acquiredAt).toISOString(),
  expiresAt: new Date(Math.min(entry.updatedAt.getTime() + DRAFT_LEASE_TTL_MS, Date.parse(entry.value.lock.expiresAt))).toISOString(),
});

export const getDraftLease = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
}): Promise<Result<DraftLease | null>> => {
  const draft = await resolveAuthorizedDraft({ ...params, permission: "read" });
  if (!draft.ok) return draft;
  return withLeaseState(draft.data, async () => {
    const entry = await currentValidEntry(params.mailboxId, draft.data);
    return ok(entry ? mapLease(entry, await sameHolder(entry.value.holder, holderFromContext(params.context))) : null);
  });
};

export const acquireDraftLease = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  takeover?: boolean;
  editorId?: string;
}): Promise<Result<AcquiredDraftLease>> => {
  const holder = holderFromContext(params.context);
  const draft = await resolveAuthorizedDraft({ ...params, permission: "write" });
  if (!draft.ok) return draft;
  return withLeaseState(draft.data, async () => {
    const current = await currentValidEntry(params.mailboxId, draft.data);
    if (current) {
      // Ownership belongs to a person, including their tabs, popouts and devices.
      // Each editor still saves against its own revision; a shared token never bypasses CAS.
      // A person who takes over from their own program becomes the holder, and the program has to ask again.
      const own = await sameHolder(current.value.holder, holder);
      if (own && (!params.takeover || sameSignIn(current.value.holder, holder))) {
        const lock = restoreLock(current.value.lock);
        if (!(await leaseMutex().extend(lock, { ttlMs: DRAFT_LEASE_TTL_MS }))) {
          await leaseStore().delete({ tenantId: draft.data, key: "lease" });
          return leaseError(DRAFT_LEASE_ERROR_CODES.NOT_OWNED, "Draft lease expired");
        }
        const entry = await leaseStore().upsert({
          tenantId: draft.data,
          key: "lease",
          value: {
            ...current.value,
            shared: current.value.shared || !params.editorId || current.value.editorId !== params.editorId,
            lock: storeLock(lock),
          },
        });
        return ok({ ...mapLease(entry, true), token: current.value.token });
      }
      if (!params.takeover) {
        return leaseError(DRAFT_LEASE_ERROR_CODES.HELD, `This draft is being edited by ${current.value.holder.displayName}`);
      }
      await removeEntry(draft.data, current.value);
    }

    const lock = await leaseMutex().acquire({ resource: draft.data, ttlMs: DRAFT_LEASE_TTL_MS });
    if (!lock) return leaseError(DRAFT_LEASE_ERROR_CODES.BUSY, "Another collaborator acquired the draft lease");
    const token = crypto.randomUUID();
    const acquiredAt = Date.now();
    let stored = false;
    try {
      const entry = await leaseStore().upsert({
        tenantId: draft.data,
        key: "lease",
        value: { holder, token, ...(params.editorId ? { editorId: params.editorId } : {}), lock: storeLock(lock), acquiredAt },
      });
      stored = true;
      if (current) {
        await sql`
          INSERT INTO mail.activity_events (
            mailbox_id, actor_kind, actor_id, action, outcome, target_type, target_id, metadata
          ) VALUES (
            ${params.mailboxId}::uuid,
            ${holder.kind},
            ${holder.id}::uuid,
            'draft.lease_taken_over',
            'confirmed',
            'draft',
            ${draft.data}::uuid,
            ${{ previousHolder: current.value.holder }}::jsonb
          )
        `;
        mailLive.wake();
      }
      return ok({ ...mapLease(entry, true), token });
    } catch (error) {
      if (stored)
        await leaseStore()
          .delete({ tenantId: draft.data, key: "lease" })
          .catch(() => false);
      await leaseMutex()
        .release(lock)
        .catch(() => false);
      throw error;
    }
  });
};

/**
 * Rejects a draft content mutation while another collaborator holds the editing lease.
 *
 * A free draft stays editable so a single user is never blocked by their own expired lease.
 */
export const requireDraftLeaseAvailable = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
}): Promise<Result<void>> => {
  const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write");
  if (!allowed.ok) return allowed;
  const [mode] = await sql<{ edit_mode: "lock" | "shared" }[]>`
    SELECT edit_mode FROM mail.drafts WHERE id = ${params.draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid
  `;
  // a draft that is not in this mailbox is none here: no lease, no holder's name (fails closed)
  if (!mode) return fail(err.notFound("Draft"));
  if (mode.edit_mode === "shared") return ok();
  const holder = holderFromContext(params.context);
  try {
    // This gate observes the lease; it does not acquire or change it. Concurrent upload preparations must not
    // contend on the state mutex. As before, the observation grants no lease and the mutation checks its revision.
    // Cleanup of a revoked holder stays with currentValidEntry's callers under the state mutex.
    const current = await currentEntry(params.draftId);
    if (
      !current ||
      (await sameHolder(current.value.holder, holder)) ||
      !(await leaseHolderMayEdit(current.value.holder, params.mailboxId, params.draftId))
    )
      return ok();
    return fail({
      code: DRAFT_LEASE_ERROR_CODES.HELD,
      message: `This draft is being edited by ${current.value.holder.displayName}`,
      status: 409 as const,
    });
  } catch {
    return fail(err.internal("Failed to verify the draft editing lease"));
  }
};

const ownedEntry = async (draftId: string, holder: DraftLeaseHolder, token: string): Promise<DraftLeaseEntry | null> => {
  const entry = await currentEntry(draftId);
  return entry && entry.value.token === token && (await sameHolder(entry.value.holder, holder)) ? entry.value : null;
};

export const withOwnedDraftLease = async <T>(params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  token: string;
  operation: () => Promise<Result<T>>;
}): Promise<Result<T>> => {
  const draft = await resolveAuthorizedDraft({ ...params, permission: "write" });
  if (!draft.ok) return draft;
  const holder = holderFromContext(params.context);
  return withLeaseState(draft.data, async () => {
    const lease = await ownedEntry(draft.data, holder, params.token);
    if (!lease) return leaseError(DRAFT_LEASE_ERROR_CODES.NOT_OWNED, "Draft lease is no longer owned by this session");
    return params.operation();
  });
};

export const heartbeatDraftLease = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  token: string;
}): Promise<Result<AcquiredDraftLease>> => {
  const draft = await resolveAuthorizedDraft({ ...params, permission: "write" });
  if (!draft.ok) return draft;
  const holder = holderFromContext(params.context);
  return withLeaseState(draft.data, async () => {
    const lease = await ownedEntry(draft.data, holder, params.token);
    if (!lease) return leaseError(DRAFT_LEASE_ERROR_CODES.NOT_OWNED, "Draft lease is no longer owned by this session");
    const lock = restoreLock(lease.lock);
    if (!(await leaseMutex().extend(lock, { ttlMs: DRAFT_LEASE_TTL_MS }))) {
      await leaseStore().delete({ tenantId: draft.data, key: "lease" });
      return leaseError(DRAFT_LEASE_ERROR_CODES.NOT_OWNED, "Draft lease expired");
    }
    lease.lock = storeLock(lock);
    const entry = await leaseStore().upsert({ tenantId: draft.data, key: "lease", value: lease });
    return ok({ ...mapLease(entry, true), token: lease.token });
  });
};

export const releaseDraftLease = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  token: string;
}): Promise<Result<void>> => {
  const draft = await resolveAuthorizedDraft({ ...params, permission: "write" });
  if (!draft.ok) return draft;
  const holder = holderFromContext(params.context);
  return withLeaseState(draft.data, async () => {
    const lease = await ownedEntry(draft.data, holder, params.token);
    if (!lease) return leaseError(DRAFT_LEASE_ERROR_CODES.NOT_OWNED, "Draft lease is no longer owned by this session");
    // A closing tab, cancelled acquire or CLI must not drop another own editor's
    // protection. Shared reservations end through the existing heartbeat TTL.
    if (lease.shared) return ok();
    await removeEntry(draft.data, lease);
    return ok();
  });
};
