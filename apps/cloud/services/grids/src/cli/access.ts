import { createAccessCommands } from "@k2b/cloud/cli";
import type { AccessEntry } from "@k2b/cloud/contracts";
import type { V2Base } from "../v2/bases";
import { jsonRequest, readApi } from "./runtime";

/**
 * Who may open a Grids base, through `/api/grids/bases/:id/access`: the API and audit events of the base's access
 * dialog. Read, Write and Manage as there. A base can also have a public grant; only the API makes one, not these commands.
 */

const accessPath = (baseId: string, accessId?: string) =>
  `/bases/${encodeURIComponent(baseId)}/access${accessId ? `/${encodeURIComponent(accessId)}` : ""}`;

export const accessCommands = createAccessCommands({
  resourceLabel: "base",
  resourceArgLabel: "base",
  resourceArgDescription: "Base ID",
  resolveResource: async (ctx, args) => {
    if (!args[0]) throw new Error("Missing base ID.");
    const base = await readApi<V2Base>(ctx, `/bases/${encodeURIComponent(args[0])}`);
    return { id: base.id, label: `${base.name} (${base.id})`, target: { type: "grids.base", id: base.id } };
  },
  list: (ctx, base) => readApi<AccessEntry[]>(ctx, accessPath(base.id)),
  grant: (ctx, base, principal, permission) =>
    readApi<AccessEntry>(ctx, accessPath(base.id), jsonRequest("POST", { principal, permission })),
  update: async (ctx, base, accessId, permission) => {
    await readApi<null>(ctx, accessPath(base.id, accessId), jsonRequest("PATCH", { permission }));
  },
  revoke: async (ctx, base, accessId) => {
    await readApi<null>(ctx, accessPath(base.id, accessId), jsonRequest("DELETE"));
  },
  allowedPermissions: ["read", "write", "admin"],
  allowPublic: false,
  examples: {
    list: ["cld grids access list <base>", "cld grids access list <base> --include-service-accounts --json"],
    grant: [
      "cld grids access grant <base> --user ada --permission read",
      'cld grids access grant <base> --group "Buchhaltung" --permission write',
    ],
    set: ["cld grids access set <base> --user ada --permission admin"],
    revoke: ["cld grids access revoke <base> --user ada --yes"],
    searchPrincipals: ["cld grids access search-principals ada --kind user,group"],
  },
});
