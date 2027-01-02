import { randomBytes } from "node:crypto";
import { sql } from "@k2b/cloud";
import type { SQL } from "bun";
import type { CodeOwner } from "./contracts";

type AccountOwner = Exclude<CodeOwner, { kind: "person" }>;

/** The technical name of a new account. It names the owner for `codeAccountPresenter()`; it never finds an account. */
export const codeAccountName = (owner: AccountOwner): string =>
  owner.kind === "app" ? `code:app:${owner.appId}` : `code:${owner.ref.type}:${owner.ref.id}`;

/** Holds for the one account that Core manages for this Code, whatever it is called. Use it on `auth.service_accounts`. */
export const managedForCode = (codeId: string) => sql`managed_by_app='core' AND managed_for_type='core.code' AND managed_for_id=${codeId}`;

/** 50 random bits; a handle locates an account and never grants rights. */
export const CODE_HANDLE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
export const createCodeAccountHandle = (): string =>
  `code-${Array.from(randomBytes(10), (byte) => CODE_HANDLE_ALPHABET[byte & 31]).join("")}`;

/**
 * Insert under the unique handle index; a collision retries without aborting the surrounding transaction. The Code
 * itself follows in the same transaction, so the caller chooses `codeId` first.
 */
export async function createCodeServiceAccount(db: SQL, input: { codeId: string; owner: AccountOwner; title: string; createdBy: string }) {
  const ref = input.owner.kind === "app" ? { type: "cloud.app", id: input.owner.appId } : input.owner.ref;
  for (;;) {
    const handle = createCodeAccountHandle();
    const [account] = await db<{ id: string; handle: string }[]>`
      INSERT INTO auth.service_accounts(name,kind,title,handle,created_by,owned_by_type,owned_by_id,account_access,managed_by_app,managed_for_type,managed_for_id)
      VALUES(${codeAccountName(input.owner)},'code',${input.title},${handle},${input.createdBy}::uuid,${ref.type},${ref.id},'own','core','core.code',${input.codeId})
      ON CONFLICT (handle) DO NOTHING RETURNING id, handle`;
    if (account) return account;
  }
}
