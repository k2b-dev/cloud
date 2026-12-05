import { z } from "zod";
import { CloudResourceRefSchema } from "./capabilities";
import { ServiceAccountStatusSchema } from "./shared";

/** The existing optional Code attention/navigation budget, also used for owner-account discovery. */
export const CODE_OWNER_LOOKUP_TIMEOUT_MS = 800;

export const CodeOwnerAccountSchema = z.strictObject({
  principal: z.strictObject({ type: z.literal("service_account"), serviceAccountId: z.uuid() }),
  status: ServiceAccountStatusSchema,
  display: z.strictObject({
    displayName: z.string(),
    serviceAccountKind: z.literal("code"),
    serviceAccountDescription: z.string(),
    serviceAccountHref: z.string().optional(),
    serviceAccountHandle: z.string().optional(),
  }),
});

/** Identity only: the target application resolves this subject's current grants on its own resource. */
export const codeOwnerAccount = {
  input: z.strictObject({ owner: CloudResourceRefSchema.describe("Exact resource whose administrator requests its Code account.") }),
  data: z.strictObject({ account: CodeOwnerAccountSchema.nullable() }),
} as const;

export type CodeOwnerAccount = z.infer<typeof CodeOwnerAccountSchema>;
