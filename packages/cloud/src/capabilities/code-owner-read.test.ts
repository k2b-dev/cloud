import { expect, test } from "bun:test";
import { z } from "zod";
import { CapabilityManifestSchema, CloudResourceReaderViewSchema } from "../contracts/capabilities";
import { codeOwnerLookup } from "../contracts/code-owner-lookup";
import { CODE_LIST_MAX_ITEMS } from "../contracts/code-owner-pages";
import { codeOwnerRead } from "../contracts/code-owner-read";
import { compileCapabilityManifest } from "./testing";

const definitions = {
  protocolVersion: 2 as const,
  types: { item: { title: "Item", description: "One item", reader: "item.read" } },
  code: { owners: ["item"], ownerRead: "owner.read" },
  queries: {
    "item.read": {
      title: "Read item",
      description: "Read one item",
      openWorld: false,
      input: z.object({ id: z.string().describe("Exact item ID.") }).strict(),
      data: z.object({ view: CloudResourceReaderViewSchema }),
      codeResourceTitle: () => "Item",
      run: () => ({ ok: true as const, data: { data: { view: { title: "Item", permission: "admin" as const } } } }),
    },
    "owner.read": {
      title: "Read managed owners",
      description: "Read the current management projection",
      openWorld: false,
      code: false as const,
      input: codeOwnerRead.input,
      data: codeOwnerRead.data,
      run: () => ({ ok: true as const, data: { data: { items: [] } } }),
    },
  },
};

test("an independently declared owner batch retains its binding and exact schemas", () => {
  const manifest = compileCapabilityManifest("third-party", definitions);
  expect(manifest.code?.ownerRead).toBe("owner.read");
  expect(CapabilityManifestSchema.parse(manifest).code?.ownerRead).toBe("owner.read");
  expect(() => compileCapabilityManifest("third-party", { ...definitions, code: { ...definitions.code, ownerRead: "missing" } })).toThrow(
    "ownerRead",
  );
  for (const change of [
    { code: undefined },
    { target: "item" },
    { input: z.object({ ids: z.array(z.string()) }) },
    { data: z.object({ title: z.string() }) },
  ])
    expect(() =>
      compileCapabilityManifest("third-party", {
        ...definitions,
        queries: { ...definitions.queries, "owner.read": { ...definitions.queries["owner.read"], ...change } },
      }),
    ).toThrow();
});

test("owner batches accept at most the Code page budget, without denial metadata or extra fields", () => {
  const owners = Array.from({ length: CODE_LIST_MAX_ITEMS }, (_, i) => ({ type: "third-party.item", id: `item-${i}` }));
  expect(codeOwnerRead.input.parse({ owners }).owners).toHaveLength(CODE_LIST_MAX_ITEMS);
  expect(codeOwnerRead.input.safeParse({ owners: [...owners, owners[0]] }).success).toBe(false);
  expect(codeOwnerRead.input.safeParse({ owners: [] }).success).toBe(false);
  expect(codeOwnerRead.data.safeParse({ items: [], denied: 50 }).success).toBe(false);
  expect(codeOwnerRead.data.safeParse({ items: [{ ref: owners[0], title: "Private", permission: "read" }] }).success).toBe(false);
});

test("third-party owner lookup is optional and requires the exact app-wide public schemas", () => {
  const withLookup = {
    ...definitions,
    code: { ...definitions.code, ownerLookup: "owner.lookup" },
    queries: {
      ...definitions.queries,
      "owner.lookup": {
        ...definitions.queries["owner.read"],
        input: codeOwnerLookup.input,
        data: codeOwnerLookup.data,
        run: () => ({ ok: true as const, data: { data: { items: [], hasMore: false } } }),
      },
    },
  };
  const manifest = compileCapabilityManifest("third-party", withLookup);
  expect(CapabilityManifestSchema.parse(manifest).code?.ownerLookup).toBe("owner.lookup");
  expect(compileCapabilityManifest("third-party", definitions).code?.ownerLookup).toBeUndefined();
  for (const change of [{ code: undefined }, { target: "item" }, { input: codeOwnerRead.input }, { data: codeOwnerRead.data }])
    expect(() =>
      compileCapabilityManifest("third-party", {
        ...withLookup,
        queries: { ...withLookup.queries, "owner.lookup": { ...withLookup.queries["owner.lookup"], ...change } },
      }),
    ).toThrow("ownerLookup");
  expect(codeOwnerLookup.input.parse({ reference: " Workshop " })).toEqual({ reference: "Workshop" });
  expect(codeOwnerLookup.data.safeParse({ items: [] }).success).toBe(false);
});
