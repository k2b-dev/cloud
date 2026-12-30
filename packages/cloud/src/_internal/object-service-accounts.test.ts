import { expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import type { TransactionSQL } from "bun";
import { Hono } from "hono";
import { createObjectServiceAccountRoutes, objectServiceAccountsPath } from "../api/object-service-accounts";
import { CAPABILITY_PROTOCOL_VERSION, type CapabilityDefinitions } from "../contracts/capabilities";
import type { ObjectServiceAccountsDeclaration, ServiceAccountObject } from "../contracts/object-service-accounts";
import { compileCapabilities } from "./capabilities";
import type { StartOptions } from "./define-app";
import { openApiDocument } from "./openapi";

const authorize: ObjectServiceAccountsDeclaration["authorize"] = async () => ok(null);
const grants: ObjectServiceAccountsDeclaration["grants"] = { read: async () => [], write: async () => ok(), remove: async () => ok() };
const definitions = (serviceAccounts?: ObjectServiceAccountsDeclaration): CapabilityDefinitions => ({
  protocolVersion: CAPABILITY_PROTOCOL_VERSION,
  types: {
    shelf: { title: "Shelf", description: "An example object", ...(serviceAccounts ? { serviceAccounts } : {}) },
    box: { title: "Box", description: "An example object without service accounts" },
  },
});

test("the manifest says only that a type offers service accounts, and with which levels", () => {
  const { manifest } = compileCapabilities("shelves", definitions({ levels: ["write", "read"], authorize, grants }));
  expect(manifest.resourceTypes).toEqual([{ type: "shelf", serviceAccountLevels: ["read", "write"] }]);
  expect(compileCapabilities("shelves", definitions()).manifest.resourceTypes).toBeUndefined();
});

test("a declaration without a clear right is refused at the start", () => {
  const compile = (declaration: ObjectServiceAccountsDeclaration) => () => compileCapabilities("shelves", definitions(declaration));
  expect(compile({ levels: ["read", "write"], authorize })).toThrow("without grants there is exactly one level");
  expect(compile({ levels: ["read", "read"], authorize, grants })).toThrow("levels must be different ones");
  expect(compile({ levels: ["write"], authorize })).not.toThrow();
});

const routesOf = (document: Awaited<ReturnType<typeof openApiDocument>>) =>
  Object.entries(document.paths ?? {}).flatMap(([route, item]) =>
    ["get", "post", "put", "patch", "delete"].filter((method) => method in item).map((method) => `${method} ${route}`),
  );

test("only an application that declares service accounts has the routes, below its own prefix and in its OpenAPI document", async () => {
  expect(createObjectServiceAccountRoutes("shelves", definitions())).toBeNull();
  expect(createObjectServiceAccountRoutes("shelves", undefined)).toBeNull();

  const router = createObjectServiceAccountRoutes("shelves", definitions({ levels: ["write"], authorize }));
  if (!router) throw new Error("The routes are missing");
  const path = objectServiceAccountsPath({ id: "shelves", routes: ["/api/shelves", "/app/shelves"] });
  expect(path).toBe("/api/shelves/_cloud/service-accounts");
  const meta = { name: "Shelves", description: "Example" };
  const own = await openApiDocument(new Hono(), meta, "/api/shelves/openapi.json");
  const document = await openApiDocument(new Hono(), meta, "/api/shelves/openapi.json", { router, path });
  expect(Object.keys(own.paths ?? {})).toEqual([]);
  expect(routesOf(document)).toEqual([
    "get /shelf/{objectId}",
    "post /shelf/{objectId}",
    "patch /shelf/{objectId}/{accountId}",
    "delete /shelf/{objectId}/{accountId}",
    "get /shelf/{objectId}/{accountId}/avatar",
    "put /shelf/{objectId}/{accountId}/avatar",
    "delete /shelf/{objectId}/{accountId}/avatar",
    "post /shelf/{objectId}/{accountId}/key",
    "post /shelf/{objectId}/{accountId}/key/{keyId}/replace",
    "delete /shelf/{objectId}/{accountId}/key/{keyId}",
  ]);
});

test("a type that keeps grants also has the routes for the access of an account from elsewhere", async () => {
  const added = async (declaration: ObjectServiceAccountsDeclaration) => {
    const router = createObjectServiceAccountRoutes("shelves", definitions(declaration));
    if (!router) throw new Error("The routes are missing");
    const path = "/api/shelves/_cloud/service-accounts";
    const document = await openApiDocument(new Hono(), { name: "Shelves", description: "Example" }, "/openapi.json", { router, path });
    return routesOf(document).filter((route) => route.includes("/access/"));
  };
  expect(await added({ levels: ["write"], authorize })).toEqual([]);
  expect(await added({ levels: ["write"], authorize, grants })).toEqual([
    "get /shelf/{objectId}/access/{accountId}",
    "put /shelf/{objectId}/access/{accountId}",
    "delete /shelf/{objectId}/access/{accountId}",
  ]);
});

test("code that takes the grants out of a declaration cannot call them, because it has no object that is locked and managed", () => {
  // Only the types are tested: `lock()` of the type is the only place that makes such an object, so none of this compiles.
  const secondReader = async (app: StartOptions, tx: TransactionSQL, object: ServiceAccountObject, serviceAccountId: string) => {
    const { types } = app.capabilities ?? {};
    for (const [, { serviceAccounts }] of Object.entries(types ?? {})) {
      // @ts-expect-error a plain object is not enough
      await serviceAccounts?.grants?.write(tx, object, { serviceAccountId, level: "admin" });
      // @ts-expect-error a plain object is not enough
      await serviceAccounts?.grants?.remove(tx, object, serviceAccountId);
      // Reading changes nothing, and Cloud reads for the list too.
      await serviceAccounts?.grants?.read(tx, object, [serviceAccountId]);
    }
  };
  const shorter = async (declaration: ObjectServiceAccountsDeclaration, tx: TransactionSQL, object: ServiceAccountObject) => {
    const grant = { serviceAccountId: "", level: "admin" } as const;
    let taken: ObjectServiceAccountsDeclaration["grants"];
    ({ grants: taken } = declaration);
    // @ts-expect-error also not after an assignment
    await taken?.write(tx, object, grant);
    const key = "grants";
    // @ts-expect-error also not through a key
    await declaration[key]?.write(tx, object, grant);
    // @ts-expect-error also not with the fields written out
    await declaration.grants?.write(tx, { id: object.id, ref: object.ref }, grant);
    // @ts-expect-error also not as a function that takes any object
    const write: (tx: TransactionSQL, object: ServiceAccountObject, given: typeof grant) => Promise<unknown> = declaration.grants!.write;
    return write;
  };
  expect([secondReader, shorter]).toHaveLength(2);

  // An application still writes its functions for a plain object.
  const written = async (_tx: TransactionSQL, _object: ServiceAccountObject) => ok();
  const own: ObjectServiceAccountsDeclaration = {
    levels: ["read"],
    authorize,
    grants: { read: async () => [], write: written, remove: written },
  };
  expect(own.grants?.write).toBe(written);
});
