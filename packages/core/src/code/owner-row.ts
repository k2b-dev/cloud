import { type CodeOwner, CodeOwnerSchema } from "./contracts";

export type CodeOwnerRow = {
  owner_kind: CodeOwner["kind"];
  owner_user_id: string | null;
  owner_type: string | null;
  owner_id: string | null;
  owner_app_id: string | null;
};

export const ownerOfRow = (row: CodeOwnerRow) =>
  row.owner_kind === "person"
    ? { kind: "person", userId: row.owner_user_id }
    : row.owner_kind === "app"
      ? { kind: "app", appId: row.owner_app_id }
      : { kind: "resource", ref: { type: row.owner_type, id: row.owner_id } };
/** The owner a row names, or null when the columns do not form one. */
export const codeRowOwner = (row: CodeOwnerRow) => {
  const owner = CodeOwnerSchema.safeParse(ownerOfRow(row));
  return owner.success ? owner.data : null;
};
