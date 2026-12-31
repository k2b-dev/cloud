import { z } from "zod";

/** A shared agent that nobody who can sign in manages, as `/api/admin/core/agents` answers it. */
export const UnmanagedAgentSchema = z
  .object({
    id: z.string().describe("The short ID of the agent"),
    name: z.string(),
    kind: z.enum(["team", "private_chats"]).describe("Whether people share its chats or each person has one of their own"),
  })
  .strict();
export type UnmanagedAgent = z.infer<typeof UnmanagedAgentSchema>;
