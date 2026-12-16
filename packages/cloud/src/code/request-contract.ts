import { z } from "zod";
import { CodePageUploadSchema } from "../contracts/code-secrets";
import { UserProfileSchema } from "../contracts/shared";

import { CODE_REQUEST_LIMITS } from "./request-limits";

export { CODE_REQUEST_LIMITS } from "./request-limits";
export const CodeRouteRequestSchema = z
  .object({
    method: z.enum(["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"]),
    path: z.string().max(CODE_REQUEST_LIMITS.urlBytes),
    query: z.string().max(CODE_REQUEST_LIMITS.urlBytes),
    upload: CodePageUploadSchema.optional(),
    contentType: z.enum(["application/octet-stream", "application/json", "text/plain", "application/x-www-form-urlencoded"]),
    body: z.string().max(CODE_REQUEST_LIMITS.bodyBytes),
    params: z.record(z.string(), z.string()),
    user: z
      .object({
        id: z.string(),
        username: z.string(),
        groupIds: z.array(z.string()),
        groupNames: z.array(z.string()),
        kind: UserProfileSchema,
        name: z.string(),
      })
      .strict()
      .nullable(),
    codeId: z.string(),
    // Optional for queued requests created before visitor metadata was carried.
    locale: z.string().optional(),
    timeZone: z.string().optional(),
  })
  .strict();
export type CodeRouteRequest = z.infer<typeof CodeRouteRequestSchema>;
/**
 * Headers are chosen by Core. Code can return a page, data or an own-path redirect, never cookies or arbitrary
 * headers. A page is HTML that Core shows only inside its sandboxed frame, never as a document of the Cloud origin.
 */
export const CodeRouteResponseSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("html"),
      status: z
        .number()
        .int()
        .min(200)
        .max(599)
        .refine((status) => ![204, 205].includes(status) && (status < 300 || status >= 400)),
      body: z.string(),
    })
    .strict(),
  /** A file to save, its bytes base64 in the run's envelope; Core always answers it as an attachment. */
  z
    .object({
      kind: z.literal("file"),
      status: z.literal(200),
      name: z.string().min(1).max(200),
      type: z.string().min(1).max(200),
      body: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/),
    })
    .strict(),
  z.object({ kind: z.enum(["json", "text"]), status: z.number().int().min(200).max(599), body: z.string() }).strict(),
  z
    .object({
      kind: z.literal("redirect"),
      status: z.union([z.literal(302), z.literal(303), z.literal(307), z.literal(308)]),
      location: z.string().max(2048),
    })
    .strict(),
]);
export type CodeRouteResponse = z.infer<typeof CodeRouteResponseSchema>;
