import { z } from "zod";
import { CloudResourceRefSchema } from "./capabilities";
import { ServiceAccountStatusSchema } from "./shared";

/**
 * Settings SSR allocates one fifth of Cloud's 10 s HTTP idle window to this optional lookup (2 s),
 * leaving 8 s for the other settings reads and rendering. Independent of the attention-dot budget.
 * REQUEST_IDLE_TIMEOUT_SECONDS defines the HTTP window; this contract carries no server dependencies.
 */
export const CODE_OWNER_LOOKUP_TIMEOUT_MS = 2_000;

export const CodeOwnerAccountSchema = z.strictObject({
  principal: z.strictObject({ type: z.literal("service_account"), serviceAccountId: z.uuid() }),
  status: ServiceAccountStatusSchema,
  display: z.object({
    displayName: z.string(),
    /** A Core from before sends `serviceAccountKind` instead. Until Cloud refuses such a Core (#7496), this reads its answer too. */
    serviceAccountOwner: z.literal("code").default("code"),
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
