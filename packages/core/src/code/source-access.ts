import { CodeDataError, codePerson } from "./access";
import { type CodeResourceContext, codeEdit } from "./permissions";

/** Source needs editor rights, including under a read-only credential. */
export async function requireCodeSourcePermission(id: string, context: CodeResourceContext) {
  codePerson(context);
  const proof = await context.permissions.require(codeEdit, id, "read");
  if (!proof.ok) throw new CodeDataError("NOT_FOUND", "Code not found.");
  return proof.data;
}
