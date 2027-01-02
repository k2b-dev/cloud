import type { ServiceAccount } from "../../packages/cloud/src/contracts/shared";

type Facts = Pick<ServiceAccount, "owner" | "access" | "managedBy">;
/** The five sorts of account that `auth.service_accounts.kind` still stores. */
export type StoredSort = "standalone" | "agent" | "user_delegated" | "resource_bound" | "code";

/** The facts that Cloud loads for an account of this stored sort, for a test that goes through several of them. */
export const factsOfSort = (sort: StoredSort, of: { userId?: string; object?: { type: string; id: string } } = {}): Facts => {
  const object = { kind: "resource" as const, ref: of.object ?? { type: "demo.item", id: "one" } };
  switch (sort) {
    case "standalone":
    case "agent":
      return { owner: { kind: "organization" }, access: "own", managedBy: null };
    case "user_delegated":
      return { owner: { kind: "person", userId: of.userId ?? "11111111-1111-4111-8111-111111111111" }, access: "owner", managedBy: null };
    case "resource_bound":
      return { owner: object, access: "own", managedBy: null };
    case "code":
      return { owner: object, access: "own", managedBy: { appId: "core", for: { type: "core.code", id: "code" } } };
  }
};
