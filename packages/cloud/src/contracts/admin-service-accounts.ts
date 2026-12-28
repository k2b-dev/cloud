import { z } from "zod";
import { ApiKeyStateSchema, ServiceAccountCredentialSchema, ServiceAccountManagerSchema, ServiceAccountStatusSchema } from "./shared";

/**
 * The owner of an account as an administrator sees it: a person with their name, the kind and ID of an object, or the
 * organization. Only the app of an object knows its title.
 */
export const AdminServiceAccountOwnerSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("person"),
    userId: z.uuid(),
    uid: z.string(),
    name: z.string(),
    mail: z.string().nullable(),
  }),
  z.object({ kind: z.literal("resource"), ref: z.object({ type: z.string(), id: z.string() }) }),
  z.object({ kind: z.literal("organization") }),
]);
export type AdminServiceAccountOwner = z.infer<typeof AdminServiceAccountOwnerSchema>;

/** Whose accounts and keys a list of the administration shows. */
export const AdminServiceAccountOwnerKindSchema = z.enum(["person", "object", "organization"]);
export type AdminServiceAccountOwnerKind = z.infer<typeof AdminServiceAccountOwnerKindSchema>;

/** A service account as the administration answers it. Its owner says what sort of account it is. */
export const AdminServiceAccountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  status: ServiceAccountStatusSchema,
  /** Its app has not taken it over yet. Also true while an administrator has disabled it: enabled again, it waits. */
  waitsForApp: z.boolean(),
  owner: AdminServiceAccountOwnerSchema,
  /** `null` for an account created by hand. */
  managedBy: ServiceAccountManagerSchema.nullable(),
  createdBy: z.uuid().nullable(),
  createdAt: z.string(),
});
export type AdminServiceAccount = z.infer<typeof AdminServiceAccountSchema>;

/** An API key as the administration answers it: with its account and the owner of that account, and without scopes. */
export const AdminApiKeySchema = ServiceAccountCredentialSchema.omit({ scopes: true }).extend({
  state: ApiKeyStateSchema,
  serviceAccount: AdminServiceAccountSchema.pick({ id: true, name: true, status: true, waitsForApp: true }),
  owner: AdminServiceAccountOwnerSchema,
});
export type AdminApiKey = z.infer<typeof AdminApiKeySchema>;
