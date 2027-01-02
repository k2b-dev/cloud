import { z } from "zod";
import { SaveServiceAccountAvatarSchema } from "./profile";
import {
  NewServiceAccountKeySchema,
  PaginationResponseSchema,
  ServiceAccountAccessSchema,
  ServiceAccountKeySchema,
  ServiceAccountStatusSchema,
} from "./shared";

/** Where people look after their own service accounts, on the web. */
export const PERSON_SERVICE_ACCOUNTS_PAGE = "/me/service-accounts";

/** A service account that a person created by hand, as this person sees it. */
export const PersonServiceAccountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  avatarHash: z.string().nullable(),
  access: ServiceAccountAccessSchema.describe(
    "`own`: only what the person shared with this account. `owner`: everything the person may do. It never changes.",
  ),
  status: ServiceAccountStatusSchema.describe(
    "`disabled`: an administrator disabled the account, and only an administrator enables it again.",
  ),
  key: ServiceAccountKeySchema.nullable().describe("The API key, never its secret. Null means that nobody can sign in with this account."),
  createdAt: z.string(),
});
export type PersonServiceAccount = z.infer<typeof PersonServiceAccountSchema>;

export const ListPersonServiceAccountsResponseSchema = z.object({
  items: z.array(PersonServiceAccountSchema),
  pagination: PaginationResponseSchema,
});

const PersonServiceAccountNameSchema = z.string().trim().min(1).max(120);
export const NewPersonServiceAccountKeySchema = z.object({ expiresAt: z.iso.datetime().nullable().default(null) }).strict();

export const CreatePersonServiceAccountSchema = z
  .object({
    access: ServiceAccountAccessSchema,
    name: PersonServiceAccountNameSchema,
    key: NewPersonServiceAccountKeySchema.nullable()
      .default(null)
      .describe("Without it the account has no key and nobody can sign in with it."),
    picture: SaveServiceAccountAvatarSchema.optional().describe("Without it the account gets a robot of its own."),
  })
  .strict();

export const UpdatePersonServiceAccountSchema = z.object({ name: PersonServiceAccountNameSchema }).strict();

export const ReplacePersonServiceAccountKeySchema = z
  .object({ expiresAt: z.iso.datetime().nullable().optional().describe("Without it the new key ends when the old one would have.") })
  .strict();

export const CreatePersonServiceAccountResponseSchema = z.object({
  account: PersonServiceAccountSchema,
  key: NewServiceAccountKeySchema.nullable(),
});

/** The answer to creating or replacing the key of an account that exists already. */
export const ChangedPersonServiceAccountKeySchema = CreatePersonServiceAccountResponseSchema.extend({ key: NewServiceAccountKeySchema });
