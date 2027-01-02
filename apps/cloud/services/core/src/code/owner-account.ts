import { sql } from "@k2b/cloud";
import { type CodeOwnerAccount, codeOwnerAccount } from "@k2b/cloud/contracts";
import { codeAccountPresenter } from "@k2b/cloud/server";
import type { z } from "zod";
import { type CodeContext, CodeDataError, codePerson, readCodeOwner } from "./access";
import { codeAccountName } from "./service-account";

/** One indexed identity read after the live owner's Manage check. No version, Code-share or target-grant reads. */
export async function readCodeOwnerAccount(input: z.infer<typeof codeOwnerAccount.input>, context: CodeContext) {
  codePerson(context);
  const { owner } = codeOwnerAccount.input.parse(input);
  const permission = await readCodeOwner({ kind: "resource", ref: owner }, context);
  if (!permission?.admin) throw new CodeDataError("NOT_FOUND", "Code owner not found.");
  context.signal?.throwIfAborted();
  const [account] = await sql<
    { id: string; title: string | null; handle: string | null; status: CodeOwnerAccount["status"] }[]
  >`SELECT sa.id,sa.title,sa.handle,sa.status FROM code.codes c
    JOIN auth.service_accounts sa ON sa.id=c.service_account_id
      AND sa.managed_by_app='core' AND sa.managed_for_type='core.code' AND sa.managed_for_id=c.id
    WHERE c.owner_kind='resource' AND c.owner_type=${owner.type} AND c.owner_id=${owner.id}
      AND c.state<>'deleting'`;
  if (!account) return { account: null };
  const present = codeAccountPresenter({ permission: "admin", locale: context.locale });
  const display = await present({ ...account, name: codeAccountName({ kind: "resource", ref: owner }) });
  context.signal?.throwIfAborted();
  return {
    account: {
      principal: { type: "service_account" as const, serviceAccountId: account.id },
      status: account.status,
      display: { ...display, serviceAccountOwner: "code" as const },
    },
  };
}
