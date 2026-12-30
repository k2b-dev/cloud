// An application of somebody else, built with an older `@k2b/cloud` and never updated. It has objects and a table of grants
// of its own, and asks who may read them only the way that version documents. The test copies it out of the repository.
import { realpathSync } from "node:fs";
import { defineApp, defineCapabilities, sql } from "@k2b/cloud";
import { type AppEventEnvelope, appEvents, defineLive } from "@k2b/cloud/events";
import {
  type AccessSubject,
  type AuthContext,
  auth,
  createAccess,
  getAccess,
  getEffectivePermissions,
  resolveDisplayNames,
} from "@k2b/cloud/server";
import { mandates, serviceAccountCredentials } from "@k2b/cloud/services";
import { createAppEventBroker } from "@k2b/cloud/services/app-events";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import { z } from "zod";
import manifest from "../node_modules/@k2b/cloud/package.json";

const APP = "olderapp";
const app = defineApp({
  id: APP,
  name: "Older app",
  icon: "ti ti-box",
  description: "Boxes",
  basePath: `/api/${APP}`,
  baseUrl: `http://127.0.0.1:${Bun.argv[2]}`,
  routes: [`/api/${APP}`],
});

const accessIdsOf = async (box: string) =>
  (await sql<{ access_id: string }[]>`SELECT access_id FROM olderapp.box_access WHERE box = ${box}`).map((row) => row.access_id);
const levelsOf = async (box: string, subjects: AccessSubject[]) => getEffectivePermissions({ accessIds: await accessIdsOf(box), subjects });

const attempt = async (run: () => Promise<{ ok: true; data: unknown } | { ok: false; error: { message: string } }>) => {
  try {
    const result = await run();
    return result.ok ? { ok: true } : { ok: false, message: result.error.message };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
};

const live = defineLive({ appId: APP, event: z.object({ n: z.number() }) });
const filled = z.strictObject({ with: z.string().max(40) });
/** The events that reached its own subscription, as that version understands them. */
const heard: AppEventEnvelope[] = [];
const capabilities = defineCapabilities({
  protocolVersion: 2,
  types: {
    box: {
      title: "Box",
      description: "A box",
      icon: "ti ti-box",
      reader: "box.read",
      access: {
        readable: async ({ id, principals }) => {
          const levels = await levelsOf(id, principals);
          return principals.filter((_, index) => levels[index] !== "none");
        },
      },
    },
  },
  queries: {
    "box.read": {
      title: "Read a box",
      description: "Reads one box.",
      input: z.object({ id: z.string().describe("The box to read") }).strict(),
      data: z.object({ level: z.string().describe("The access the caller has") }).strict(),
      openWorld: false,
      run: async ({ id }, context) => {
        const [level] = await levelsOf(id, [context.accessSubject]);
        return level && level !== "none"
          ? { ok: true, data: { data: { level } } }
          : { ok: false, error: { code: "NOT_FOUND", message: "Box not found", status: 404 } };
      },
    },
  },
  actions: {},
  commands: {},
  events: { "box.filled": { version: 1, title: "Box filled", description: "Somebody filled a box.", subject: "box", schema: filled } },
  subscribes: { "olderapp.box.filled": { version: 1, schema: filled, run: async (event) => void heard.push(event) } },
});
const events = appEvents(capabilities);
/** Core of that version, for a message that a newer application sent. */
const olderCore = createAppEventBroker();

const router = new Hono<AuthContext>()
  .basePath(`/api/${APP}`)
  .get("/about", (c) =>
    c.json({ version: manifest.version, cloud: realpathSync(Bun.resolveSync("@k2b/cloud", import.meta.dir)), pid: process.pid }),
  )
  .get("/boxes/:box", auth.requireRole("authenticated"), async (c) => {
    const [level] = await levelsOf(c.req.param("box"), [c.get("accessSubject")]);
    return !level || level === "none" ? c.json({ message: "Box not found" }, 404) : c.json({ level });
  })
  .post("/boxes/:box/fill", auth.requireRole("authenticated"), async (c) => {
    const envelope = await sql.begin((tx) =>
      events.publish(tx, "box.filled", { subject: c.req.param("box"), data: { with: "apples" }, requestId: c.req.header("x-request-id") }),
    );
    events.wake();
    return c.json(envelope);
  })
  // The rest is only for the test, so without a sign-in.
  .get("/heard", (c) => c.json(heard))
  .post("/core/accept", async (c) => {
    const { message, sequence } = await c.req.json<{ message: unknown; sequence: number }>();
    await olderCore.accept(message, sequence);
    return c.json({ ok: true });
  })
  // The list of who has access.
  .get("/boxes/:box/access", async (c) => {
    const entries = await Promise.all((await accessIdsOf(c.req.param("box"))).map((id) => getAccess({ id })));
    return c.json(await resolveDisplayNames(entries.filter((entry) => entry !== null)));
  })
  // What an application of that version can try for an account, with the functions it brings itself.
  .post("/accounts/:account/key", async (c) => {
    const { scopes } = await c.req.json<{ scopes: string[] }>();
    return c.json(
      await attempt(() => serviceAccountCredentials.createApiToken({ serviceAccountId: c.req.param("account"), name: "Key", scopes })),
    );
  })
  .post("/accounts/:account/grant", async (c) =>
    c.json(
      await attempt(() =>
        createAccess({ principal: { type: "service_account", serviceAccountId: c.req.param("account") }, permission: "read" }),
      ),
    ),
  )
  .post("/accounts/:account/mandate/:user", async (c) =>
    c.json(
      await attempt(() =>
        mandates.create({
          authority: { kind: "admin", userId: c.req.param("user") },
          subject: { type: "service_account", id: c.req.param("account") },
          ownerAppId: APP,
          workloadType: "olderapp.job",
          workloadId: crypto.randomUUID(),
          policy: { version: 1, apps: [APP], operations: ["capability.query:box.read"], actions: "deny" },
        }),
      ),
    ),
  )
  .post("/mandates/:mandate/:change/:user", async (c) => {
    const { mandate: mandateId, change, user: userId } = c.req.param();
    const authority = { kind: "admin", userId } as const;
    const mandate = await mandates.get(mandateId);
    if (!mandate) return c.json({ ok: false, message: "Missing" });
    const input = { mandateId, expectedRevision: mandate.revision, authority };
    const policy = { version: 1, apps: [APP, "middleapp"], operations: ["capability.query:box.read"], actions: "deny" } as const;
    return c.json(
      await attempt(() =>
        change === "widen"
          ? mandates.updatePolicy({ ...input, policy })
          : change === "pause"
            ? mandates.pause(input)
            : mandates.resume(input),
      ),
    );
  })
  .route(
    "/live",
    live.routes({
      box: {
        eventOnly: true,
        scope: z.object({ box: z.string() }).strict(),
        keys: async ({ box }: { box: string }) => [box],
        authorize: async (box, viewers) => {
          const levels = await levelsOf(
            box,
            viewers.map((viewer) => viewer.accessSubject),
          );
          return new Set(viewers.filter((_, index) => levels[index] !== "none").map((viewer) => viewer.id));
        },
      },
    }),
  );

export default { ...(await app.start({ fetch: router.fetch, capabilities, port: Number(Bun.argv[2]) })), websocket };
