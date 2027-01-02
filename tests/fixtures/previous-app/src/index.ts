// An application of somebody else. The test starts this source twice: with the published `@k2b/cloud` of the release before,
// pinned in the lock file, and with the package of this repository. The author changes one line for it: the protocol version.
import { realpathSync } from "node:fs";
import { defineApp, defineCapabilities, sql } from "@k2b/cloud";
import { CloudResourceReaderViewSchema, UniversalSearchDataSchema, UniversalSearchInputSchema } from "@k2b/cloud/contracts";
import { type AccessSubject, type AuthContext, auth, getEffectivePermissions } from "@k2b/cloud/server";
import { Hono } from "hono";
import { z } from "zod";

const APP = "previousapp";
const [, , port, protocolVersion] = Bun.argv;
const app = defineApp({
  id: APP,
  name: "Previous app",
  icon: "ti ti-box",
  description: "Boxes",
  basePath: `/api/${APP}`,
  baseUrl: `http://127.0.0.1:${port}`,
  routes: [`/api/${APP}`, `/app/${APP}`],
  platformPermissions: ["resources:readers"],
});

/** Every call that reaches this application leaves a row, so the test sees whether Core asked. */
const called = (name: string) => sql`INSERT INTO previousapp.calls (name) VALUES (${name})`;
const levelOf = async (box: string, subject: AccessSubject) => {
  const rows = await sql<{ access_id: string }[]>`SELECT access_id FROM previousapp.box_access WHERE box = ${box}`;
  const [level] = await getEffectivePermissions({ accessIds: rows.map((row) => row.access_id), subjects: [subject] });
  return level ?? "none";
};
const notFound = { ok: false as const, error: { code: "NOT_FOUND" as const, message: "Box not found", status: 404 as const } };
const boxInput = z.object({ id: z.string().describe("The box") }).strict();

const capabilities = defineCapabilities({
  // The line that an author changes for a new protocol version.
  protocolVersion: Number(protocolVersion) as never,
  types: { box: { title: "Box", description: "A box", icon: "ti ti-box", reader: "box.read" } },
  events: {
    "box.renamed": {
      title: "Box renamed",
      description: "A box has a new name.",
      version: 1,
      subject: "box",
      place: "box",
      schema: z.strictObject({}),
    },
  },
  queries: {
    "box.read": {
      title: "Read a box",
      description: "Reads one box.",
      input: boxInput,
      data: z.object({ view: CloudResourceReaderViewSchema }).strict(),
      openWorld: false,
      run: async ({ id }, context) => {
        await called("box.read");
        const permission = await levelOf(id, context.accessSubject);
        if (permission === "none") return notFound;
        const [box] = await sql<{ title: string }[]>`SELECT title FROM previousapp.boxes WHERE id = ${id}`;
        return box ? { ok: true, data: { data: { view: { title: box.title, permission } } } } : notFound;
      },
    },
    "box.export": {
      title: "Export a box",
      description: "Exports one box as a file.",
      input: boxInput,
      data: z.object({}).strict(),
      openWorld: false,
      stream: {
        direction: "read",
        maxBytes: 1024,
        read: async () => {
          await called("box.export.read");
          return new Response("box");
        },
      },
      run: async ({ id }, context) => {
        if ((await levelOf(id, context.accessSubject)) === "none") return notFound;
        const expiresAt = new Date(Date.now() + 600_000).toISOString();
        return { ok: true, data: { data: {}, stream: { id, direction: "read", mediaType: "text/plain", size: 3, expiresAt } } };
      },
    },
    "box.search": {
      title: "Search boxes",
      description: "Finds boxes by name.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: { tags: [{ tag: "box", title: "Boxes", description: "Show boxes." }] },
      run: async () => {
        await called("box.search");
        return {
          ok: true,
          data: {
            data: [{ ref: { type: `${APP}.box`, id: "one" }, title: "Search result", links: [{ rel: "open", href: `/app/${APP}/one` }] }],
          },
        };
      },
    },
    "box.tile": {
      title: "Boxes",
      description: "Shows the boxes on the dashboard.",
      input: z.object({}).strict(),
      data: z.object({}).strict(),
      openWorld: false,
      widget: { sizes: ["small"] },
      run: async () => {
        await called("box.tile");
        return { ok: true, data: { data: {}, view: { version: 1, blocks: [{ kind: "Text", text: "Boxes" }] } } };
      },
    },
  },
  actions: {
    "box.rename": {
      title: "Rename a box",
      description: "Gives a box a new name.",
      input: z.object({ id: z.string().describe("The box"), title: z.string().describe("The new name") }).strict(),
      data: z.object({ title: z.string() }).strict(),
      destructive: false,
      openWorld: false,
      idempotency: "required",
      review: async ({ title }) => ({ ok: true, data: { message: `Call the box ${title}.` } }),
      run: async ({ id, title }, context) => {
        await called("box.rename");
        const permission = await levelOf(id, context.accessSubject);
        if (permission !== "write" && permission !== "admin") return notFound;
        const first =
          await sql`INSERT INTO previousapp.renames (key) VALUES (${context.idempotencyKey ?? ""}) ON CONFLICT DO NOTHING RETURNING key`;
        if (first.length) await sql`UPDATE previousapp.boxes SET title = ${title} WHERE id = ${id}`;
        return { ok: true, data: { data: { title } } };
      },
    },
  },
});

const router = new Hono<AuthContext>()
  .get(`/api/${APP}/about`, (c) => c.json({ cloud: realpathSync(Bun.resolveSync("@k2b/cloud", import.meta.dir)), pid: process.pid }))
  // A page of its own, behind the ordinary sign-in.
  .get(`/app/${APP}/:box`, auth.requireRole("authenticated"), async (c) =>
    (await levelOf(c.req.param("box"), c.get("accessSubject"))) === "none" ? c.notFound() : c.text("The page of a box"),
  );

export default await app.start({ fetch: router.fetch, capabilities, port: Number(port) });
