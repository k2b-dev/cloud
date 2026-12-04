import { sql } from "@k2b/cloud";
import { type CapabilityExecutionContext, CloudResourceReaderViewSchema } from "@k2b/cloud/contracts";
import { err, fail, ok } from "@k2b/stdlib";
import { z } from "zod";
import { app } from "../config";
import { v2Paths } from "../frontend/v2/paths";
import { basePermission, listV2BaseManagers } from "./access";

/**
 * The Grids v2 base as a Cloud resource type (`grids.v2_base`): Core reads it to show and link a base and resolves its
 * managers for the access dialog; resource-bound keys name it. While the switch `grids.v2_preview` is off, no base is
 * found.
 */
export const V2BaseReadInputSchema = z.object({ id: z.string().uuid().describe("Base ID.") }).strict();
export const V2BaseReaderDataSchema = z.object({ id: z.string().uuid(), name: z.string(), view: CloudResourceReaderViewSchema }).strict();

const runV2BaseRead = async (input: z.infer<typeof V2BaseReadInputSchema>, context: CapabilityExecutionContext) => {
  const missing = () => fail(err.notFound("Base"));
  if (!(await app.settings.get("grids.v2_preview"))) return missing();
  const [base] = await sql<
    { id: string; name: string }[]
  >`SELECT id, name FROM grids.v2_bases WHERE id = ${input.id}::uuid AND deleted_at IS NULL`;
  if (!base) return missing();
  const permission = await basePermission(base.id, { actor: context.actor, accessSubject: context.accessSubject });
  if (permission === "none") return missing();
  return ok({
    data: { id: base.id, name: base.name, view: { title: base.name, permission } },
    summary: base.name,
    refs: [{ type: "grids.v2_base", id: base.id }],
    links: [{ rel: "open" as const, href: v2Paths.base(base.id) }],
  });
};

export const v2CapabilityTypes = {
  v2_base: {
    title: "Grids base (v2)",
    description: "A Grids v2 base with its tables, while v2 is built beside the old Grids.",
    icon: "ti ti-table",
    reader: "v2.base.read",
    access: {
      managers: (input: { id: string; afterId?: string; userId?: string; limit: number }, context: { signal: AbortSignal }) =>
        listV2BaseManagers(input, context.signal),
    },
    pages: ["/app/grids/v2/:id"],
  },
} as const;

export const v2CapabilityQueries = {
  "v2.base.read": {
    title: "Read Grids v2 base",
    description: "Read one grids.v2_base ref: its name and the caller's permission.",
    input: V2BaseReadInputSchema,
    data: V2BaseReaderDataSchema,
    openWorld: false,
    run: runV2BaseRead,
  },
} as const;
