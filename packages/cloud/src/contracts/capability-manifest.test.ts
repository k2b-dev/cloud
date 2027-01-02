import { expect, test } from "bun:test";
import { z } from "zod";
import { currentLibrary, futureLibrary } from "../../test/future-capability-manifest";
import { capabilityHash, parseCapabilityManifest } from "../_internal/capabilities";
import { CapabilityCatalogSchema, CapabilityManifestSchema, resolveCapabilityResourceReader } from "./capabilities";

const catalogPage = (manifest: unknown) => ({
  protocolVersion: 3,
  generatedAt: "2027-01-01T00:00:00Z",
  apps: [{ appId: "library", appName: "Library", appIcon: "ti ti-books", appDescription: "Books", appAccent: "#0f766e", manifest }],
  page: { hasMore: true, nextCursor: "c2", total: 40 },
});

test("a manifest without newer fields reads unchanged", () => {
  const { manifestHash, ...legacyBase } = currentLibrary.manifest;
  expect(legacyBase).not.toHaveProperty("events");
  expect(legacyBase).not.toHaveProperty("subscribes");
  const parsed = CapabilityManifestSchema.parse(structuredClone(currentLibrary.manifest));
  expect(parsed).toEqual(currentLibrary.manifest);
  expect(parsed).not.toHaveProperty("events");
  expect(parsed).not.toHaveProperty("subscribes");
  expect(parseCapabilityManifest(structuredClone(currentLibrary.manifest), "library")).toEqual(currentLibrary.manifest);
  expect(capabilityHash(legacyBase)).toBe(manifestHash);
});

test("a catalog page from a newer release keeps every entry this release can read", () => {
  const future = futureLibrary().manifest;
  const page = CapabilityCatalogSchema.parse(catalogPage(future));
  expect(page).not.toHaveProperty("generatedAt");
  expect(page.page).toEqual({ hasMore: true, nextCursor: "c2" });
  expect(page.apps[0]).not.toHaveProperty("appAccent");

  const manifest = page.apps[0]!.manifest;
  expect(manifest).not.toHaveProperty("fileProvider");
  expect(manifest).not.toHaveProperty("calendarSource");
  expect(manifest).not.toHaveProperty("futureSignals");
  expect(manifest.manifestHash).toBe(future.manifestHash);
  // Readable entries stay exactly as sent.
  expect(manifest.queries.map((query) => query.localId)).toEqual(["book.read"]);
  expect(manifest.actions.map((action) => action.localId)).toEqual(["book.rename"]);
  expect(manifest.commands).toEqual(currentLibrary.manifest.commands);
  expect(resolveCapabilityResourceReader(manifest, { type: "library.book", id: "b1" })?.localId).toBe("book.read");
});

test("an entry with a newer field or value is left out, never weakened, and its dependents follow it", () => {
  const manifest = CapabilityManifestSchema.parse(futureLibrary().manifest);
  // `book.archive` asks for an approval this release does not know. Reading it without approval would widen access.
  expect(manifest.actions.find((action) => action.localId === "book.archive")).toBeUndefined();
  // `shelf` carries an unknown field; the Universal Search Query scoped to it goes with it.
  expect(manifest.types.map((type) => type.localId)).toEqual(["author", "book"]);
  expect(manifest.queries.find((query) => query.localId === "book.search")).toBeUndefined();
  // `author.read` carries an unknown field; its type stays but can no longer be read.
  expect(manifest.types.find((type) => type.localId === "author")).not.toHaveProperty("reader");
  expect(resolveCapabilityResourceReader(manifest, { type: "library.author", id: "a1" })).toBeNull();
});

test("a file provider is read as sent and left out as a whole when it has a newer field or value", () => {
  const future = futureLibrary().manifest;
  const fileProvider = { list: "book.search", read: "book.read" };
  const read = (sent: unknown) => CapabilityManifestSchema.parse({ ...future, fileProvider: sent });
  expect(read(fileProvider).fileProvider).toEqual(fileProvider);
  // A function this release does not know; keeping the rest would offer a provider the app did not declare.
  expect(read({ ...fileProvider, trash: "book.archive" })).not.toHaveProperty("fileProvider");
  // A known function with a value this release cannot read.
  expect(read({ ...fileProvider, save: 1 })).not.toHaveProperty("fileProvider");
});

test("tolerance stops at the protocol version and at invalid known fields", () => {
  const future = futureLibrary().manifest;
  expect(CapabilityManifestSchema.safeParse({ ...future, protocolVersion: future.protocolVersion - 1 }).success).toBeFalse();
  expect(CapabilityManifestSchema.safeParse({ ...future, appId: "Library" }).success).toBeFalse();
  expect(CapabilityManifestSchema.safeParse({ ...future, queries: "book.read" }).success).toBeFalse();
  expect(
    CapabilityManifestSchema.safeParse({ ...future, queries: Array.from({ length: 201 }, () => future.queries[0]) }).success,
  ).toBeFalse();
});

test("the documented catalog response stays the shape this release produces", () => {
  expect(z.toJSONSchema(CapabilityCatalogSchema, { io: "output" })).toMatchObject({
    properties: {
      apps: {
        items: {
          properties: {
            manifest: { required: ["protocolVersion", "appId", "manifestHash", "types", "queries", "actions", "commands"] },
          },
        },
      },
    },
  });
});

test("calendar source declarations remain whole when a newer operation is unreadable", () => {
  const future = futureLibrary().manifest;
  const calendarSource = { calendars: "book.search", events: "book.read" };
  const read = (sent: unknown) => CapabilityManifestSchema.parse({ ...future, calendarSource: sent });
  expect(read(calendarSource).calendarSource).toEqual(calendarSource);
  for (const sent of [
    { ...calendarSource, subscribe: "book.archive" },
    { ...calendarSource, update: 1 },
  ]) {
    const parsed = read(sent);
    expect(parsed).not.toHaveProperty("calendarSource");
    expect(parsed.queries.map((query) => query.localId)).toEqual(["book.read"]);
    expect(parsed.manifestHash).toBe(future.manifestHash);
  }
});
