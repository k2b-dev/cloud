import { randomBytes } from "node:crypto";
import type { SQL } from "bun";
import type { CodeOwner } from "./contracts";

/** 50 random bits; a handle locates an account and never grants rights. */
export const CODE_HANDLE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
export const createCodeAccountHandle = (): string =>
  `code-${Array.from(randomBytes(10), (byte) => CODE_HANDLE_ALPHABET[byte & 31]).join("")}`;

/**
 * Insert under the unique handle index; a collision retries without aborting the surrounding transaction. The Code
 * itself follows in the same transaction, so the caller chooses `codeId` first.
 */
export async function createCodeServiceAccount(
  db: SQL,
  input: { codeId: string; owner: Exclude<CodeOwner, { kind: "person" }>; title: string; createdBy: string },
) {
  const ref = input.owner.kind === "app" ? { type: "cloud.app", id: input.owner.appId } : input.owner.ref;
  const name = input.owner.kind === "app" ? `code:app:${ref.id}` : `code:${ref.type}:${ref.id}`;
  for (;;) {
    const handle = createCodeAccountHandle();
    const [account] = await db<{ id: string; handle: string }[]>`
      INSERT INTO auth.service_accounts(name,kind,title,handle,created_by,owned_by_type,owned_by_id,account_access,managed_by_app,managed_for_type,managed_for_id)
      VALUES(${name},'code',${input.title},${handle},${input.createdBy}::uuid,${ref.type},${ref.id},'own','core','core.code',${input.codeId})
      ON CONFLICT (handle) DO NOTHING RETURNING id, handle`;
    if (account) return account;
  }
}
