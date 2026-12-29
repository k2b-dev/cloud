import { suiteFor } from "../../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../../scripts/fixtures/authorization-preload";
import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CloudRuntime } from "@k2b/cloud/contracts";
import { type AuthContext, auth } from "@k2b/cloud/server";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../../../scripts/fixtures/caller-address";
import notebooksApi from "../../api";
import { ssr } from "../../config";
import { notebooksService } from "../../service";
import { reindexLinks } from "../../service/links";
import "./_components/detail/ssr-test-plugin";

const { default: handler } = await import("./page");
const suite = suiteFor("database", "nats", "valkey");

suite("what stands under a note's title", () => {
  test("a note a person may not open is named nowhere on the page, whether they read or write here", async () => {
    const identity = () => ({ id: crypto.randomUUID(), shortId: testShortId() });
    const [team, closed] = [identity(), identity()];
    const [owner, reader, writer] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const access: string[] = [];
    try {
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name) VALUES
        (${owner}::uuid, ${`head-owner-${owner}`}, 'local', 'user', 'Olga Owner'),
        (${reader}::uuid, ${`head-reader-${reader}`}, 'local', 'user', 'Ray Reader'),
        (${writer}::uuid, ${`head-writer-${writer}`}, 'local', 'user', 'Wim Writer')`;
      await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES
        (${team.id}::uuid, ${team.shortId}, 'Team'), (${closed.id}::uuid, ${closed.shortId}, 'Closed room')`;
      for (const [notebook, user, permission] of [
        [team, owner, "write"],
        [closed, owner, "write"],
        [team, reader, "read"],
        [team, writer, "write"],
      ] as const) {
        const id = crypto.randomUUID();
        access.push(id);
        await sql`INSERT INTO auth.access (id, user_id, permission) VALUES (${id}::uuid, ${user}::uuid, ${permission})`;
        await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebook.id}::uuid, ${id}::uuid)`;
      }
      const write = async (notebook: { id: string }, contentMd: string) => {
        const created = await notebooksService.note.create({
          data: { notebookId: notebook.id, contentMd },
          exactContent: true,
          creatorId: owner,
        });
        if (!created.ok) throw new Error(created.error);
        await reindexLinks(created.data.id, contentMd);
        return created.data;
      };
      const stock = await write(team, "# Stock list");
      const salaries = await write(closed, "# Secret salaries");
      const plan = await write(
        team,
        `# Weekly plan\n\n- [x] Open the gate\n- [ ] Close the gate\n\nSee [stock](note://${stock.shortId}) and [more](note://${salaries.shortId}).\n\n## One\n\n## Two\n\n## Three`,
      );
      await write(team, `# Meeting\n\nWe agreed on the [plan](note://${plan.shortId}) at noon.`);
      await write(closed, `# Secret review\n\nHidden words before the [plan](note://${plan.shortId}) and after.`);

      const pages = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
      pages.use("*", async (c, next) => {
        c.set("runtime", { apps: [] });
        await next();
      });
      pages.route(
        "/app/notebooks",
        new Hono<AuthContext>().get(
          "/:id/:noteId",
          auth.requireRole("authenticated", ssr.access),
          auth.requireUser(ssr.access),
          ...handler,
        ),
      );
      const as = async (user: string) => {
        const headers = {
          cookie: `session_token=${await createTestSession(user)}`,
          "accept-language": "en",
          "x-forwarded-for": uniqueCallerAddress(),
        };
        const read = async (response: Response) => {
          const text = await response.text();
          expect(response.status, text.slice(0, 500)).toBe(200);
          return text;
        };
        const note = `${team.shortId}/${plan.shortId}`;
        return {
          write: await read(await pages.request(`/app/notebooks/${note}?mode=write`, { headers })),
          readonly: await read(await pages.request(`/app/notebooks/${note}?mode=readonly`, { headers })),
          book: await read(await pages.request(`/app/notebooks/${note}?mode=book`, { headers })),
          backlinks: await read(await notebooksApi.request(`/${team.shortId}/notes/${plan.shortId}/backlinks`, { headers })),
          route: await read(
            await notebooksApi.request(
              `/${team.shortId}/route-state?href=${encodeURIComponent(`/app/notebooks/${team.shortId}/notes/${plan.shortId}`)}`,
              { headers },
            ),
          ),
        };
      };

      const byReader = await as(reader);
      const byWriter = await as(writer);
      const hidden = [closed.shortId, "Closed room", "Secret salaries", "Secret review"];
      for (const [person, answers] of Object.entries({ reader: byReader, writer: byWriter }))
        for (const [name, answer] of Object.entries(answers))
          for (const words of hidden) expect(answer.includes(words), `${name} tells the ${person} "${words}"`).toBe(false);
      for (const name of ["readonly", "book"] as const) {
        expect(byReader[name], name).toContain("Olga Owner · last changed");
        expect(byReader[name].match(/data-nb-heading=/g)?.length, name).toBeGreaterThanOrEqual(3);
      }
      expect(JSON.parse(byReader.backlinks)).toMatchObject({ data: [{ title: "Meeting" }], pagination: { total: 1 } });
      // only a person who writes opens another note in place, and reads what stands under its title that way
      expect(JSON.parse(byReader.route)).toEqual({ kind: "fallback", reason: "readonly" });
      expect(JSON.parse(byWriter.route).state.detail).toMatchObject({
        backlinksTotal: 1,
        relations: { outgoing: [{ title: "Stock list" }] },
        head: {
          tocItems: [{ text: "Weekly plan" }, { text: "One" }, { text: "Two" }, { text: "Three" }],
          versions: { total: expect.any(Number) },
        },
      });

      // the owner may open both notebooks
      const byOwner = await as(owner);
      expect(JSON.parse(byOwner.backlinks)).toMatchObject({ pagination: { total: 2 } });
      expect(JSON.parse(byOwner.route).state.detail).toMatchObject({ backlinksTotal: 2 });
      expect(JSON.parse(byOwner.route).state.detail.relations.outgoing).toHaveLength(2);
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id IN (${team.id}::uuid, ${closed.id}::uuid)`;
      for (const id of access) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id IN (${owner}::uuid, ${reader}::uuid, ${writer}::uuid)`;
    }
  }, 60_000);
});
