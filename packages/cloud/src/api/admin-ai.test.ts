import { expect, spyOn, test } from "bun:test";
import { aiModelCatalog } from "../ai/model-catalog";
import { AiAccessRefusedError } from "../ai/projects-authorization";
import { ConfigConflict } from "../services/config-conflict";
import { ImageMetadataError } from "../services/image-metadata";
import { buildProjectedUser } from "../services/session/user";
import { createAdminAiRoutes } from "./admin-ai";

const user = buildProjectedUser({ id: "11111111-1111-4111-8111-111111111111", provider: "local", profile: "user", effective_admin: true });
const app = () =>
  createAdminAiRoutes(async (c, next) => {
    c.set("user", user);
    await next();
  });
test("stale AI revisions return the full current GET object and editor metadata", async () => {
  const current = { id: "chat", label: "Changed", revision: 3, variants: [], access: { entries: [], revision: 1 } };
  const changedBy = { id: user.id, name: "Editor" };
  const update = spyOn(aiModelCatalog, "updateModel").mockRejectedValue(new ConfigConflict(current, changedBy, "2026-10-16T12:00:00.000Z"));
  try {
    const response = await app().request("/models/chat", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 2, label: "Mine" }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ code: "conflict", current, changedBy, changedAt: "2026-10-16T12:00:00.000Z" });
    expect(update).toHaveBeenCalledWith("chat", { label: "Mine" }, 2, user.id, undefined);
  } finally {
    update.mockRestore();
  }
});
test("PATCH requires revision and rejects removed connection/profile fields", async () => {
  for (const input of [{ label: "Missing revision" }, { revision: 1, provider: "openai" }, { revision: 1, modelProfileId: "old" }]) {
    const response = await app().request("/models/chat", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    expect(response.status).toBe(400);
  }
});

test("a refused share says why", async () => {
  const refusal = { code: "ACCOUNT_ONLY_SIGNS_APP_IN", status: 403, message: "An app only signs in with this account." } as const;
  const update = spyOn(aiModelCatalog, "updateModel").mockRejectedValue(new AiAccessRefusedError(refusal));
  try {
    const response = await app().request("/models/chat", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1, label: "Changed" }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: refusal.code, message: refusal.message });
  } finally {
    update.mockRestore();
  }
});

test("malformed image metadata returns 422", async () => {
  const update = spyOn(aiModelCatalog, "updateModel").mockRejectedValue(new ImageMetadataError("PNG"));
  try {
    const response = await app().request("/models/chat", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1, label: "Changed" }),
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ code: "MALFORMED_IMAGE", message: "Malformed PNG image." });
  } finally {
    update.mockRestore();
  }
});

test("a refused provider or model is answered with the field it is about, which the forms read", async () => {
  const send = (method: string, path: string, input: unknown) =>
    app().request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
  const provider = { id: "demo", type: "openai-compatible", label: "Demo", baseUrl: "https://ki.example.org/v1", dataBoundary: "hosted" };
  const many = Object.fromEntries(Array.from({ length: 33 }, (_, at) => [`X-N${at}`, "demo"]));
  for (const [answer, says] of [
    // an address that is none is refused like any other wrong value, it never fails the request
    [await send("POST", "/providers", { ...provider, baseUrl: "ki.example.org" }), "baseUrl: Invalid URL"],
    [await send("POST", "/providers", { ...provider, baseUrl: "ftp://ki.example.org" }), "baseUrl: Invalid URL"],
    [await send("PATCH", "/providers/demo", { revision: 1, baseUrl: "" }), "baseUrl: Invalid URL"],
    [await send("PUT", "/providers/demo/headers", { revision: 1, headers: many }), "headers.X-N32: At most 32 extra headers are allowed."],
    [await send("PATCH", "/models/demo", { revision: 1, temperature: 3 }), "temperature: Too big: expected number to be <=2"],
    [
      await send("PATCH", "/models/demo", { revision: 1, extraBody: { model: "x" } }),
      "extraBody.model: This parameter is owned by Cloud; use the model profile fields instead.",
    ],
    // a price names only the pricing as a whole on a model, and the price itself on a variant
    [await send("PATCH", "/models/demo", { revision: 1, pricing: { inputPerMillion: -1, outputPerMillion: 1 } }), "pricing: Invalid input"],
    [
      await send("PATCH", "/variants/demo", { revision: 1, pricing: { inputPerMillion: -1, outputPerMillion: 1 } }),
      "pricing.inputPerMillion: Too small: expected number to be >=0",
    ],
  ] as const) {
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({ message: says });
  }
});
