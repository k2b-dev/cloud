import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import { compileCapabilities } from "../_internal/capabilities";
import { defineCapabilities } from "../contracts/capabilities";
import type { CapabilityRegistryEntry } from "../contracts/registry";
import type { AuthContext } from "../server";
import { stripImageMetadata } from "../services/image-metadata";
import { aiProjects } from "./projects";
import { __buildAiProjectsRoutesForTest } from "./projects-routes";

const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const projectShortId = "pRk234";

const authenticate: MiddlewareHandler<AuthContext> = async (c, next) => {
  const user = { id: userId, roles: ["user"] } as AuthContext["Variables"]["user"];
  c.set("actor", { kind: "user", user });
  c.set("credentialKind", "session");
  c.set("accessSubject", { type: "user", userId });
  c.set("user", user);
  await next();
};

const pass: MiddlewareHandler<AuthContext> = async (_c, next) => next();

const capabilityEntry = (reader = true): CapabilityRegistryEntry => {
  const manifest = compileCapabilities(
    "contacts",
    defineCapabilities({
      protocolVersion: 2,
      types: {
        contact: {
          title: "Contact",
          description: "One contact.",
          ...(reader ? { reader: "contact.read" } : {}),
        },
      },
      ...(reader
        ? {
            queries: {
              "contact.read": {
                title: "Read contact",
                description: "Read one contact.",
                input: z.object({ id: z.string().describe("Stable contact id.") }).strict(),
                data: z.object({ id: z.string() }).strict(),
                openWorld: false,
                run: async ({ id }: { id: string }) => ok({ data: { id } }),
              },
            },
          }
        : {}),
    }),
  ).manifest;
  return {
    appId: "contacts",
    appName: "Contacts",
    appIcon: "ti ti-address-book",
    appDescription: "Contacts",
    endpoint: "http://contacts/api/_internal/capabilities/v1",
    manifest,
  };
};

afterEach(() => {
  mock.restore();
});

test("Project sharing forwards the request locale for list and grant names", async () => {
  spyOn(aiProjects, "getByShortId").mockResolvedValue({
    id: projectId,
    shortId: projectShortId,
    name: "Project",
    description: "",
    icon: "",
    instructions: "",
    defaultModel: null,
    permission: "admin",
    revision: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  });
  const grant = {
    id: "aCc234",
    shortId: "aCc234",
    principal: { type: "authenticated" as const },
    permission: "read" as const,
    createdAt: "2026-01-01T00:00:00Z",
  };
  const list = spyOn(aiProjects, "listAccess").mockResolvedValue([grant]);
  const add = spyOn(aiProjects, "grantAccess").mockResolvedValue(grant);
  const routes = __buildAiProjectsRoutesForTest({ limit: pass, authenticate });
  const headers = { "x-cloud-locale": "de", "content-type": "application/json" };
  expect((await routes.request(`/${projectShortId}/access`, { headers })).status).toBe(200);
  const input = { principal: grant.principal, permission: grant.permission };
  expect((await routes.request(`/${projectShortId}/access`, { headers, method: "POST", body: JSON.stringify(input) })).status).toBe(201);
  expect(list.mock.calls[0]?.[2]).toBe("de");
  expect(add.mock.calls[0]?.[3]).toBe("de");
});

describe("AI Project reference routes", () => {
  test("rejects anonymous reads and mutations before checking project access", async () => {
    const get = spyOn(aiProjects, "getByShortId");
    const list = spyOn(aiProjects, "list");
    const routes = __buildAiProjectsRoutesForTest({ limit: pass });
    for (const path of [
      "/",
      `/${projectShortId}`,
      `/${projectShortId}/knowledge`,
      `/${projectShortId}/files`,
      `/${projectShortId}/files/FiL234`,
      `/${projectShortId}/references`,
    ]) {
      expect((await routes.request(path)).status).toBe(401);
    }
    expect(
      (
        await routes.request(`/${projectShortId}/knowledge`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "Public", content: "Shared" }),
        })
      ).status,
    ).toBe(401);
    expect(get).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  test("rejects public project grants before invoking the service", async () => {
    const grant = spyOn(aiProjects, "grantAccess");
    const routes = __buildAiProjectsRoutesForTest({ limit: pass, authenticate });
    expect(
      (
        await routes.request(`/${projectShortId}/access`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ principal: { type: "public" }, permission: "read" }),
        })
      ).status,
    ).toBe(400);
    expect(grant).not.toHaveBeenCalled();
  });

  test("checks Project write access before consulting the capability registry", async () => {
    spyOn(aiProjects, "getByShortId").mockResolvedValue(null);
    let registryCalls = 0;
    const routes = __buildAiProjectsRoutesForTest({
      limit: pass,
      authenticate,
      getCapability: async () => {
        registryCalls += 1;
        return capabilityEntry();
      },
    });

    const response = await routes.request(`/${projectShortId}/references`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref: { type: "contacts.contact", id: "contact-1" } }),
    });
    expect(response.status).toBe(404);
    expect(registryCalls).toBe(0);
  });

  test("distinguishes registry unavailability from invalid and valid refs", async () => {
    spyOn(aiProjects, "getByShortId").mockResolvedValue({ id: projectId, shortId: projectShortId } as never);
    const unavailable = __buildAiProjectsRoutesForTest({
      limit: pass,
      authenticate,
      getCapability: async () => {
        throw new Error("offline");
      },
    });
    const request = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref: { type: "contacts.contact", id: "contact-1" } }),
    };
    expect((await unavailable.request(`/${projectShortId}/references`, request)).status).toBe(503);

    const invalid = __buildAiProjectsRoutesForTest({
      limit: pass,
      authenticate,
      getCapability: async () => capabilityEntry(false),
    });
    expect((await invalid.request(`/${projectShortId}/references`, request)).status).toBe(400);

    spyOn(aiProjects, "createReference").mockResolvedValue({
      id: "33333333-3333-4333-8333-333333333333",
      shortId: "rEf234",
      projectId,
      ref: { type: "contacts.contact", id: "contact-1" },
      label: "Ada",
      createdAt: "2026-08-11T10:00:00.000Z",
    });
    const valid = __buildAiProjectsRoutesForTest({ limit: pass, authenticate, getCapability: async () => capabilityEntry() });
    const response = await valid.request(`/${projectShortId}/references`, {
      ...request,
      body: JSON.stringify({ ref: { type: "contacts.contact", id: "contact-1" }, label: "Ada" }),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      reference: { id: "rEf234", projectId: projectShortId, ref: { type: "contacts.contact", id: "contact-1" }, label: "Ada" },
    });
  });
});

test("Project uploads preserve the typed malformed-image 422", async () => {
  spyOn(aiProjects, "getByShortId").mockResolvedValue({
    id: projectId,
    shortId: projectShortId,
    name: "Photo",
    description: "",
    icon: "",
    instructions: "",
    defaultModel: null,
    permission: "admin",
    revision: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  });
  spyOn(aiProjects, "writeFile").mockImplementation(async (_id, _subject, input) => {
    stripImageMetadata(input.bytes);
    return null;
  });
  const routes = __buildAiProjectsRoutesForTest({ limit: pass, authenticate });
  const response = await routes.request(`/${projectShortId}/files`, {
    method: "POST",
    headers: { "content-type": "application/json", "accept-language": "de" },
    body: JSON.stringify({
      path: "photo.jpg",
      mediaType: "image/jpeg",
      content: Buffer.from([255, 216, 255, 219, 0]).toString("base64"),
      encoding: "base64",
    }),
  });
  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({
    code: "MALFORMED_IMAGE",
    message: "Dieses Bild konnte nicht gelesen werden. Das Bild erneut exportieren oder eine andere Datei wählen.",
  });
});

test("Project PATCH preserves omitted fields and rejects an empty update", async () => {
  const project = {
    id: projectId,
    shortId: projectShortId,
    name: "Project",
    description: "Original",
    icon: "ti ti-book",
    instructions: "Original instructions",
    defaultModel: null,
    permission: "write" as const,
    revision: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  spyOn(aiProjects, "getByShortId").mockResolvedValue(project);
  const update = spyOn(aiProjects, "update").mockResolvedValue(project);
  const routes = __buildAiProjectsRoutesForTest({ limit: pass, authenticate });
  const patch = (body: unknown) =>
    routes.request(`/${projectShortId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  expect((await patch({ description: "Changed" })).status).toBe(200);
  expect(update.mock.calls[0]?.[2]).toEqual({ description: "Changed" });
  expect((await patch({})).status).toBe(400);
  expect(update).toHaveBeenCalledTimes(1);
  expect((await patch({ instructions: "" })).status).toBe(200);
  expect(update.mock.calls[1]?.[2]).toEqual({ instructions: "" });
});
