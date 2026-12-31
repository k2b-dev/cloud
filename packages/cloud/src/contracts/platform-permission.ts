import { z } from "zod";

/** What an operator may allow an application beside its own data. Every page that shows a capability reads this list. */
export const PlatformPermissionSchema = z.enum([
  "mail:send",
  "mail:read",
  "resources:readers",
  "geo:query",
  "accounts:source",
  "accounts:sign-in",
]);
export type PlatformPermission = z.infer<typeof PlatformPermissionSchema>;
