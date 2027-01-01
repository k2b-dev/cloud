import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { getAiCredential } from "../ai/credentials";
import { migrateAiModelClasses } from "../ai/migrate";
import { aiModelCatalog } from "../ai/model-catalog";
import { getAiRequestHeaders } from "../ai/request-headers";
import { aiModelCommands } from "../cli/admin/ai-models";
import { defineCliCommands } from "../cli/commands";
import type { CloudCliContext } from "../cli/index";
import { sql } from "../runtime/clients";
import { buildProjectedUser } from "../services/session/user";
import type { AiModel, AiModelVariant, AiProvider } from "../shared/ai-models";
import { createAdminAiRoutes } from "./admin-ai";

const user = buildProjectedUser({ id: "c3000000-0000-4000-8000-000000000021", provider: "local", profile: "user", effective_admin: true });
const routes = createAdminAiRoutes(async (c, next) => {
  c.set("user", user);
  await next();
});
const send = (method: string, path: string, body?: unknown) =>
  routes.request(path, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
const answer = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const response = await send(method, path, body);
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
};

const id = "house-server";
const [former, stored] = ["https://ki.example.org/v1", "https://elsewhere.example.net/v1"];
type Entry = { provider: AiProvider; model: AiModel; variant: AiModelVariant };
const create = async (baseUrl: string): Promise<Entry> => {
  const created = await answer<AiProvider>("POST", "/providers", {
    id,
    type: "openai-compatible",
    label: "House server",
    baseUrl,
    dataBoundary: "hosted",
  });
  const provider = await answer<AiProvider>("PUT", `/providers/${id}/credential`, { revision: created.revision, apiKey: "stored-key" });
  await answer("POST", `/providers/${id}/models`, { id: "chat", label: "Chat", providerModel: "vendor/chat" });
  const model = await answer<AiModel>("GET", "/models/chat");
  const variant = await answer<AiModelVariant>("POST", "/models/chat/variants", { slug: "deep", label: "Deep" });
  return { provider, model, variant };
};
const gone = { replacements: {}, retarget: false, retargetTo: null };
const remove = async () => {
  const { revision } = await answer<AiProvider>("GET", `/providers/${id}`);
  await answer("DELETE", `/providers/${id}`, { revision, ...gone });
};
/** Another administrator deletes the provider, creates it again at another address and saves it as often as the former one was. */
const replace = async (seen: Entry): Promise<Entry> => {
  await remove();
  const next = await create(stored);
  while (next.provider.revision < seen.provider.revision)
    next.provider = await answer<AiProvider>("PATCH", `/providers/${id}`, { revision: next.provider.revision, label: "House server" });
  while (next.model.revision < seen.model.revision)
    next.model = await answer<AiModel>("PATCH", "/models/chat", { revision: next.model.revision, label: "Chat" });
  while (next.variant.revision < seen.variant.revision)
    next.variant = await answer<AiModelVariant>("PATCH", "/variants/chat:deep", { revision: next.variant.revision, label: "Deep" });
  return next;
};
const everything = async () => ({
  provider: await answer("GET", `/providers/${id}`),
  model: await (await send("GET", "/models/chat")).json(),
  key: await getAiCredential(id),
  headers: await getAiRequestHeaders(id),
});

/** Every request about a provider, its models and their variants that names a revision. */
const changes: [name: string, of: keyof Entry, method: string, path: string, body: object][] = [
  ["the key", "provider", "PUT", `/providers/${id}/credential`, { apiKey: "typed-key" }],
  ["the extra headers", "provider", "PUT", `/providers/${id}/headers`, { headers: { "X-Demo": "typed" } }],
  ["the address", "provider", "PATCH", `/providers/${id}`, { baseUrl: "https://third.example.com/v1" }],
  ["the switch", "provider", "PATCH", `/providers/${id}`, { enabled: false }],
  ["a model", "model", "PATCH", "/models/chat", { label: "Typed" }],
  ["the order of the variants", "variant", "PATCH", "/variants/chat:deep", { position: 3 }],
  ["deleting a variant", "variant", "DELETE", "/variants/chat:deep", gone],
  ["deleting a model", "model", "DELETE", "/models/chat", gone],
  ["deleting the provider", "provider", "DELETE", `/providers/${id}`, gone],
];

let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
databaseSuite()("a provider that was deleted and created again under the same ID (integration)", () => {
  beforeAll(async () => {
    database = await useMigratedDatabase("admin_ai_recreated");
    await sql`INSERT INTO auth.users(id,uid,provider,profile,admin,display_name) VALUES(${user.id}::uuid,'ai-admin','local','user',true,'Ada Admin')`;
  }, 180_000);
  afterAll(() => database?.drop());

  for (const [name, of, method, path, body] of changes)
    test(`${name}: a change made for the former one is refused and stores nothing, and the same change for the new one is taken`, async () => {
      const seen = await create(former);
      const now = await replace(seen);
      try {
        const before = await everything();
        const response = await send(method, path, { revision: seen[of].revision, ...body });
        expect({ status: response.status, after: await everything() }).toEqual({ status: 409, after: before });
        // the answer has the stored entry, which the page and the dialog show before anything is sent again
        expect(await response.json()).toMatchObject({
          code: "conflict",
          current: of === "provider" ? { baseUrl: stored, revision: now.provider.revision } : { revision: now[of].revision },
          changedBy: { name: "Ada Admin" },
          // a model and a variant do not say where they run, so the answer names the provider that runs them now
          ...(of === "provider"
            ? {}
            : { provider: { id, baseUrl: stored, revision: now.provider.revision, createdAt: now.provider.createdAt } }),
        });
        expect((await send(method, path, { revision: now[of].revision, ...body })).status).toBe(200);
      } finally {
        if ((await send("GET", `/providers/${id}`)).ok) await remove();
      }
    });

  test("`cld` stores no key when the provider is replaced while it runs, and stores it when it runs again", async () => {
    const seen = await create(former);
    let meanwhile = async () => {
      await replace(seen);
    };
    const folder = await mkdtemp(join(tmpdir(), "admin-ai-key-"));
    const file = join(folder, "key.txt");
    await writeFile(file, "typed-key");
    const key = () => {
      const ctx: CloudCliContext = {
        args: ["ai", "providers", "key", id],
        flags: { "key-file": file, yes: true },
        options: { profile: "test", server: "http://test", token: "test", output: "json" },
        getDefault: async () => undefined,
        setDefault: async () => undefined,
        createApiClient: () => {
          throw new Error("unused");
        },
        fetch: async (path, init) => {
          const response = await routes.request(path.replace("/api/admin/core/ai", ""), init);
          if ((init?.method ?? "GET") === "GET") await meanwhile();
          return response;
        },
        readJson: async (response) => {
          if (!response.ok) throw new Error(String(response.status));
          return response.json();
        },
        print: () => {},
        write: async () => {},
        error: () => {},
        jsonLine: () => {},
        json: () => {},
        table: () => {},
      };
      return defineCliCommands({ name: "admin", summary: "AI", commands: aiModelCommands }).run(ctx);
    };
    try {
      await expect(key()).rejects.toThrow("409");
      expect(await getAiCredential(id)).toBe("stored-key");
      meanwhile = async () => {};
      await key();
      expect(await getAiCredential(id)).toBe("typed-key");
    } finally {
      await rm(folder, { recursive: true, force: true });
      await remove();
    }
  });

  test("a change of the access of a model that met another one names the provider as well", async () => {
    const { model } = await create(former);
    try {
      const access = { expectedRevision: 999, entries: [] };
      const response = await send("PATCH", "/models/chat", { revision: model.revision, access });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ current: { revision: model.revision }, provider: { id, baseUrl: former } });
    } finally {
      await remove();
    }
  });

  test("one administrator can make every change one after the other with the revision of the last answer", async () => {
    let { provider, model, variant } = await create(former);
    for (const patch of [{ label: "Renamed" }, { enabled: false }, { enabled: true }, { baseUrl: stored }])
      provider = await answer<AiProvider>("PATCH", `/providers/${id}`, { revision: provider.revision, ...patch });
    for (const [part, body] of [
      ["credential", { apiKey: "typed-key" }],
      ["headers", { headers: { "X-Demo": "typed" } }],
      ["headers", { headers: { "X-Demo": null } }],
    ] as const)
      provider = await answer<AiProvider>("PUT", `/providers/${id}/${part}`, { revision: provider.revision, ...body });
    for (const label of ["One", "Two"]) {
      model = await answer<AiModel>("PATCH", "/models/chat", { revision: model.revision, label });
      variant = await answer<AiModelVariant>("PATCH", "/variants/chat:deep", { revision: variant.revision, label });
    }
    expect(await answer<AiProvider>("GET", `/providers/${id}`)).toMatchObject({ baseUrl: stored, revision: provider.revision });
    await answer("DELETE", "/variants/chat:deep", { revision: variant.revision, ...gone });
    await answer("DELETE", "/models/chat", { revision: model.revision, ...gone });
    await answer("DELETE", `/providers/${id}`, { revision: provider.revision, ...gone });
  });

  test("providers created at the same moment never share a revision, and an ID is taken once", async () => {
    const input = (name: string) => ({ id: name, type: "ollama", label: name, dataBoundary: "private" });
    const names = Array.from({ length: 8 }, (_, at) => `same-moment-${at}`);
    const created = await Promise.all(names.map((name) => answer<AiProvider>("POST", "/providers", input(name))));
    expect(new Set(created.map((provider) => provider.revision)).size).toBe(names.length);
    const twice = await Promise.all([1, 2].map(() => send("POST", "/providers", input("same-id"))));
    expect(twice.map((response) => response.status).toSorted()).toEqual([201, 400]);
  });

  // Each kind is the last one created and the only one saved, so nothing else takes a number in between.
  for (const [of, table, entry, path, patch] of [
    ["provider", "providers", id, `/providers/${id}`, { baseUrl: stored }],
    ["model", "models", "chat", "/models/chat", { label: "Changed" }],
    ["variant", "model_variants", "chat:deep", "/variants/chat:deep", { label: "Changed" }],
  ] as const)
    for (const saves of [1, 2, 3, 4])
      test(`a ${of} that the release before saved ${saves}x in the same database never gets a number again, and a stale change is refused`, async () => {
        const given: number[] = [];
        const revision = async (): Promise<number> => {
          const [row] = await sql.unsafe<{ revision: number }[]>(`SELECT revision FROM ai.${table} WHERE id=$1`, [entry]);
          return row!.revision;
        };
        // the statements of the release before: a new row names no revision, and a save adds 1 by itself
        const byTheReleaseBefore = async () => {
          await sql`INSERT INTO ai.providers(id,type,label,base_url,data_boundary) VALUES(${id},'openai-compatible','House server',${former},'hosted')`;
          if (of !== "provider")
            await sql`INSERT INTO ai.models(id,provider_id,provider_model,label,kind) VALUES('chat',${id},'vendor/chat','Chat','chat')`;
          if (of === "variant")
            await sql`INSERT INTO ai.model_variants(id,model_id,slug,label) VALUES('chat','chat','standard','Standard'),('chat:deep','chat','deep','Deep')`;
          given.push(await revision());
          for (let save = 0; save < saves; save++) {
            await sql.unsafe(`UPDATE ai.${table} SET label=label,revision=revision+1 WHERE id=$1`, [entry]);
            given.push(await revision());
          }
          return revision();
        };
        const refusesWhatWasTypedFor = async (seen: number) => {
          const before = await everything();
          for (const [name, kind, method, route, body] of changes) {
            if (kind !== of) continue;
            const { status } = await send(method, route, { revision: seen, ...body });
            expect({ name, status }).toEqual({ name, status: 409 });
          }
          expect(await everything()).toEqual(before);
        };
        try {
          const seen = await byTheReleaseBefore();
          // from here on only this release runs
          await migrateAiModelClasses();
          for (let save = 0; save <= saves; save++) {
            await answer("PATCH", path, { revision: await revision(), ...patch });
            given.push(await revision());
            await refusesWhatWasTypedFor(seen);
          }
          await remove();

          const deletedByThisRelease = await byTheReleaseBefore();
          await remove();
          given.push((await create(stored))[of].revision);
          await refusesWhatWasTypedFor(deletedByThisRelease);
          await remove();

          const deletedByTheReleaseBefore = await byTheReleaseBefore();
          await sql`DELETE FROM ai.providers WHERE id=${id}`;
          given.push((await create(stored))[of].revision);
          await refusesWhatWasTypedFor(deletedByTheReleaseBefore);

          expect(new Set(given).size).toBe(given.length);
        } finally {
          if ((await send("GET", `/providers/${id}`)).ok) await remove();
        }
      });

  test("an installation of the release before keeps what it has stored, and its providers get numbers that none had", async () => {
    // the schema as the release before left it, with rows that count from 1
    await sql`ALTER TABLE ai.providers ALTER COLUMN revision SET DEFAULT 1`;
    await sql`ALTER TABLE ai.models ALTER COLUMN revision SET DEFAULT 1`;
    await sql`ALTER TABLE ai.model_variants ALTER COLUMN revision SET DEFAULT 1`;
    await sql`DROP FUNCTION IF EXISTS ai.next_catalog_revision() CASCADE`;
    await sql`DROP SEQUENCE IF EXISTS ai.catalog_revision`;
    await sql`INSERT INTO ai.providers(id,type,label,base_url,data_boundary,revision) VALUES(${id},'openai-compatible','House server',${former},'hosted',2)`;
    await sql`INSERT INTO ai.models(id,provider_id,provider_model,label,kind) VALUES('chat',${id},'vendor/chat','Chat','chat')`;
    await sql`INSERT INTO ai.model_variants(id,model_id,slug,label) VALUES('chat','chat','standard','Standard'),('chat:deep','chat','deep','Deep')`;
    const seen: Entry = {
      provider: await answer("GET", `/providers/${id}`),
      model: await answer("GET", "/models/chat"),
      variant: await aiModelCatalog.variant("chat:deep"),
    };
    expect([seen.provider.revision, seen.model.revision, seen.variant.revision]).toEqual([2, 1, 1]);
    const before = await everything();
    await migrateAiModelClasses();
    expect(await everything()).toEqual(before);

    const now = await replace(seen);
    for (const of of ["provider", "model", "variant"] as const) expect(now[of].revision).toBeGreaterThan(seen[of].revision);
    expect((await send("PUT", `/providers/${id}/credential`, { revision: seen.provider.revision, apiKey: "typed-key" })).status).toBe(409);
    // the next start of Cloud, also of two servers at once, leaves the triggers alone and goes on counting
    const triggers = () => sql`SELECT oid, xmin::text FROM pg_trigger WHERE tgname='ai_catalog_next_revision' ORDER BY oid`;
    const placed = [...(await triggers())];
    expect(placed).toHaveLength(3);
    await Promise.all([migrateAiModelClasses(), migrateAiModelClasses()]);
    expect([...(await triggers())]).toEqual(placed);
    const last = await replace(now);
    for (const of of ["provider", "model", "variant"] as const) expect(last[of].revision).toBeGreaterThan(now[of].revision);
    await remove();
  });
});
