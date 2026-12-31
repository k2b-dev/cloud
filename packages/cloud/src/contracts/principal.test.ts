import { describe, expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { compileCapabilityManifest } from "../capabilities/testing";
import { type CapabilityDefinitions, defineCapabilities } from "./capabilities";
import { ResourcePrincipalSchema } from "./capability-calls";
import { AuthenticatedPrincipalSchema, PrincipalSchema } from "./shared";

const ID = "abcdef01-2345-4678-9abc-def012345678";
const kinds = [
  { type: "user", userId: ID },
  { type: "group", groupId: ID },
  { type: "service_account", serviceAccountId: ID },
] as const;
const inCapitals = (principal: (typeof kinds)[number]) =>
  Object.fromEntries(Object.entries(principal).map(([key, value]) => [key, key === "type" ? value : value.toUpperCase()]));

/** The recipient as its published schema describes it, which does not mention the small letters. */
const published = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("user").describe("One user account."),
    userId: z.uuid().describe("Exact user ID returned by the Accounts directory."),
  }),
  z.object({
    type: z.literal("group").describe("Members of one group."),
    groupId: z.uuid().describe("Exact group ID returned by the Accounts directory."),
  }),
  z.object({
    type: z.literal("service_account").describe("One service account."),
    serviceAccountId: z.uuid().describe("Exact service account ID returned by the Accounts directory."),
  }),
  z.object({ type: z.literal("authenticated").describe("Every authenticated identity; no directory ID is needed.") }),
]);

const sharing = (principal: z.ZodType): CapabilityDefinitions =>
  defineCapabilities({
    protocolVersion: 2,
    actions: {
      "note.share": {
        title: "Share note",
        description: "Share one note.",
        input: z.object({ principal: principal.describe("Who gets access.") }).strict(),
        data: z.object({ principal }).strict(),
        destructive: false,
        openWorld: false,
        idempotency: "required",
        run: async () => ok({ data: { principal: { type: "authenticated" } } }),
      },
    },
  });

describe("the recipient of an access entry", () => {
  test("an ID counts the same in capital and small letters", () => {
    for (const principal of kinds)
      for (const sent of [principal, inCapitals(principal)]) {
        expect(AuthenticatedPrincipalSchema.parse(sent)).toEqual(principal);
        expect(PrincipalSchema.parse(sent)).toEqual(principal);
        if (principal.type !== "group") expect(ResourcePrincipalSchema.parse(sent)).toEqual(principal);
      }
    expect(PrincipalSchema.safeParse({ type: "user", userId: "NOT-AN-ID" }).success).toBe(false);
  });

  test("the published schema does not mention small letters, and the checksum of a manifest stays the same", () => {
    for (const io of ["input", "output"] as const)
      expect(z.toJSONSchema(AuthenticatedPrincipalSchema, { io })).toEqual(z.toJSONSchema(published, { io }));
    const [actual, expected] = [AuthenticatedPrincipalSchema, published].map((schema) =>
      compileCapabilityManifest("notes", sharing(schema)),
    );
    expect(actual).toEqual(expected!);
    // An application and its callers can run different versions, so the checksum has to stay the same.
    expect(actual?.manifestHash).toBe("0d96bcdd9d242a935e64ae677a42a44c0ffff35f7c31efc783372d675d8b3d56");
  });
});
