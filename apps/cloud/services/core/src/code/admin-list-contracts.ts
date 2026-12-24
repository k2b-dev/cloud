import { CodePolicyRowSchema } from "@k2b/cloud/contracts";
import { z } from "zod";
import { CodeIdSchema, CodeOwnerSchema, CodeRunSchema, CodeSchema } from "./contracts";

export const ApprovalCursorSchema = z
  .string()
  .length(64)
  .refine((value) => {
    const [stamp, id, ...extra] = value.split("|");
    return extra.length === 0 && z.iso.datetime({ precision: 6 }).safeParse(stamp).success && z.guid().safeParse(id).success;
  });
/** 200 title code units at up to six JSON bytes each, plus the ID, in base64url. */
export const CODE_CURSOR_MAX = Math.ceil(((200 * 6 + 64) * 4) / 3);
export const CodeAdminStatusSchema = z.enum(["active", "paused", "draft", "deleting", "waiting"]);

const search = z.string().trim().max(100).optional();
/** Continue exactly one list. The original filters travel with its cursor. */
export const CodeAdminListInput = z.discriminatedUnion("list", [
  z.strictObject({
    list: z.literal("code"),
    cursor: z
      .string()
      .max(CODE_CURSOR_MAX)
      .regex(/^[\w-]+$/),
    q: search,
    app: z
      .string()
      .max(80)
      .regex(/^[a-z][a-z0-9-]*$/)
      .optional(),
    status: CodeAdminStatusSchema.optional(),
    reported: z.boolean().optional(),
  }),
  z.strictObject({ list: z.enum(["approvals", "decided"]), cursor: ApprovalCursorSchema, q: search }),
  z.strictObject({ list: z.literal("databases"), cursor: CodeIdSchema }),
]);

const optionalName = z.string().nullable();
const owner = { owner: CodeOwnerSchema, ownerName: optionalName };
const version = { codeId: CodeIdSchema, versionId: z.string(), number: z.number(), title: z.string() };
const author = z.object({ id: optionalName, name: optionalName, avatarHash: optionalName });
export const AdminApprovalSchema = z.object({
  ...version,
  ...z.object(owner).partial().shape,
  activeNumber: z.number().nullable().optional(),
  approvalId: z.string(),
  author: author.partial({ avatarHash: true }),
  mainChange: z.string().optional(),
  reason: z.object({ row: CodePolicyRowSchema, label: z.string() }).nullish(),
  submittedAt: z.string(),
  rows: z.array(CodePolicyRowSchema),
  stat: z.object({
    first: z.boolean(),
    added: z.number().nullable(),
    removed: z.number().nullable(),
    lines: z.number(),
    files: z.number(),
  }),
});
export const AdminDecidedSchema = z.object({
  ...version,
  ...owner,
  author,
  revoked: z.boolean().optional(),
  approved: z.boolean(),
  outcome: z.enum(["approved", "changes_requested", "rejected"]),
  mine: z.boolean(),
  soleAdmin: z.boolean(),
  decidedBy: optionalName,
  decidedAt: z.string(),
});
export const AdminCodeSchema = z.object({
  ...owner,
  id: CodeIdSchema,
  title: z.string(),
  state: CodeSchema.shape.state,
  status: CodeAdminStatusSchema,
  activeVersionNumber: z.number().nullable(),
  pending: z.object({ id: z.string(), number: z.number() }).nullable(),
  createdBy: optionalName,
  reported: z.boolean(),
  pauseReason: optionalName,
  pausedByName: optionalName,
  lastRun: z.object({ at: z.string(), state: CodeRunSchema.shape.state, trigger: CodeRunSchema.shape.trigger }).nullable(),
});
export const UnusedDatabaseSchema = z.object({
  codeId: CodeIdSchema,
  title: z.string(),
  owner: z.string(),
  bytes: z.number().nullable(),
  since: z.string(),
  deleteAt: z.string().nullable(),
  lastAccess: z.string().nullable(),
  namespace: z.string(),
});
