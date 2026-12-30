import { z } from "zod";

// A file of its own: every page that reads a capability loads this list, and none of them needs the contracts of mail.
export const PlatformPermissionSchema = z.enum([
  "mail:send",
  "mail:read",
  "resources:readers",
  "geo:query",
  "accounts:source",
  "accounts:sign-in",
]);
export type PlatformPermission = z.infer<typeof PlatformPermissionSchema>;
