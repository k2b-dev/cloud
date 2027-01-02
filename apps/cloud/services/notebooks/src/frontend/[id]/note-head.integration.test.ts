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
import { CODE_KINDS } from "../../lib/note-code.fixture";
import { notebooksService } from "../../service";
import { reindexLinks } from "../../service/links";
import "./_components/detail/ssr-test-plugin";

const { default: handler } = await import("./page");
const suite = suiteFor("database", "nats", "valkey");

suite("what stands under a note's title", () => {
  test("a note a person may not open is in no number, list or sentence, whether they read or write here", async () => {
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
      await sql`INSERT INTO notebooks.note_properties (notebook_id, key, name, kind, position)
        VALUES (${team.id}::uuid, 'status', 'Status', 'text', 0), (${team.id}::uuid, 'due', 'Due', 'date', 1)`;
      const stock = await write(team, "# Stock list");
      const salaries = await write(closed, "# Secret salaries");
      const attach = async (notebook: { id: string }, filename: string) => {
        const id = testShortId();
        await sql`INSERT INTO notebooks.attachments (notebook_id, short_id, filename, mime_type, size_bytes, kind, content)
          VALUES (${notebook.id}::uuid, ${id}, ${filename}, 'text/plain', 3, 'file', ${Buffer.from("abc")})`;
        return id;
      };
      const [rules, sample, wages] = [
        await attach(team, "rules.txt"),
        await attach(team, "sample.txt"),
        await attach(closed, "secret-wages.txt"),
      ];
      // a file that is gone, one of another notebook and an example in code are named as well
      const files = `[rules](attach://${rules}) [map](attach://${testShortId()}) [list](attach://${wages})\n\n\`\`\`md\n- [ ] Sample\n[sample](attach://${sample})\n\`\`\``;
      const plan = await write(
        team,
        `@_properties\n:::data\nstatus: fenced off\nlost: no longer named\n:::\n# Weekly plan\n\n- [x] Open the gate\n- [ ] Close the gate\n\n${files}\n\nSee [stock](note://${stock.shortId}) and [more](note://${salaries.shortId}).\n\n## One\n\n## Two\n\n## Three`,
      );
      await write(team, `# Meeting\n\nWe agreed on the [plan](note://${plan.shortId}) at noon.`);
      // a note that names the plan only in code is no link to it; one that also links to it says the words of that link
      for (const [kind, code] of Object.entries(CODE_KINDS)) await write(team, `# Code, ${kind}\n\n${code(plan.shortId, rules)}`);
      const guide = await write(
        team,
        `# Guide\n\n${CODE_KINDS["a language"]!(stock.shortId, rules)}\n\nCount the \`boxes\` on the [stock](note://${stock.shortId}) page.`,
      );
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
          links: await read(
            await notebooksApi.request(`/${team.shortId}/notes/${plan.shortId}/links?ids=${stock.shortId},${salaries.shortId}`, {
              headers,
            }),
          ),
          backlinks: await read(await notebooksApi.request(`/${team.shortId}/notes/${plan.shortId}/backlinks`, { headers })),
          route: await read(
            await notebooksApi.request(
              `/${team.shortId}/route-state?href=${encodeURIComponent(`/app/notebooks/${team.shortId}/notes/${plan.shortId}`)}`,
              { headers },
            ),
          ),
        };
      };

      // No way through the app leads there: its parent is a note of the other notebook.
      await sql`UPDATE notebooks.notes SET parent_id = ${salaries.id}::uuid WHERE id = ${plan.id}::uuid`;
      await sql`UPDATE notebooks.notes SET icon = 'emoji:🗝️' WHERE id = ${salaries.id}::uuid`;
      const byReader = await as(reader);
      const byWriter = await as(writer);
      const hidden = [
        closed.shortId,
        "Closed room",
        "Secret salaries",
        "Secret review",
        "Hidden words",
        "secret-wages.txt",
        "🗝️",
        "nb-above",
      ];
      for (const [person, answers] of Object.entries({ reader: byReader, writer: byWriter }))
        for (const [name, answer] of Object.entries(answers))
          for (const words of hidden) expect(answer.includes(words), `${name} tells the ${person} "${words}"`).toBe(false);
      for (const name of ["readonly", "book"] as const) {
        // one note links here and one is linked, as far as the reader may know
        expect(byReader[name], name).toContain("<span>2 links</span>");
        expect(byReader[name], name).toContain("<span>1 of 2 done</span>");
        expect(byReader[name], name).toContain("<span>1 file</span>");
        expect(byReader[name], name).toContain("Olga Owner · last changed");
        expect(byReader[name].match(/data-nb-heading=/g)?.length, name).toBeGreaterThanOrEqual(3);
        expect(byReader[name], name).toContain("We agreed on the plan at noon.");
      }
      // The first HTML of every view has the properties with a value under the title, for a reader as well.
      for (const [name, html] of Object.entries({ readonly: byReader.readonly, book: byReader.book, write: byWriter.write })) {
        const rows = html.match(/<div class="nb-prop"[^>]*data-nb-key="p:[^"]*"[\s\S]*?<\/div>/g) ?? [];
        expect(new Set(rows.map((row) => /data-nb-key="p:([^"]*)"/.exec(row)?.[1])), name).toEqual(new Set(["status"]));
        expect(rows[0], name).toContain("Status");
        expect(rows[0], name).toContain("fenced off");
      }
      expect(JSON.parse(byReader.backlinks)).toMatchObject({
        data: [{ title: "Meeting", sentence: "We agreed on the plan at noon." }],
        pagination: { total: 1 },
      });
      const stockLinks = await notebooksService.note.backlinks.list({ noteId: stock.id, userId: reader, limit: 10 });
      expect(stockLinks.items.find((source) => source.noteId === guide.shortId)?.sentence).toBe("Count the boxes on the stock page.");
      expect(stockLinks.total).toBe(2);
      for (const answers of [byReader, byWriter])
        expect(JSON.parse(answers.links)).toMatchObject([{ noteId: stock.shortId, title: "Stock list" }]);
      // only a person who writes opens another note in place, and reads what stands under its title that way
      expect(JSON.parse(byReader.route)).toEqual({ kind: "fallback", reason: "readonly" });
      expect(byWriter.write).toContain("<span>2 links</span>");
      expect(JSON.parse(byWriter.route).state.detail.head).toMatchObject({
        backlinksTotal: 1,
        outgoing: [{ title: "Stock list" }],
        attachments: [{ filename: "rules.txt" }],
      });

      expect(JSON.parse(byWriter.route).state).toMatchObject({ note: { parentId: null }, detail: { above: null } });

      // a note above in the same notebook shows its symbol and name in every view
      await sql`UPDATE notebooks.notes SET parent_id = ${stock.id}::uuid WHERE id = ${plan.id}::uuid`;
      await sql`UPDATE notebooks.notes SET icon = 'emoji:🏠' WHERE id = ${stock.id}::uuid`;
      const below = { reader: await as(reader), writer: await as(writer) };
      for (const html of [below.reader.readonly, below.reader.book, below.writer.write, below.writer.book]) {
        const link = /<a class="nb-above"[\s\S]*?<\/a>/.exec(html)?.[0] ?? "";
        expect(link).toContain(`/app/notebooks/${team.shortId}/notes/${stock.shortId}`);
        expect(link).toContain("🏠");
        expect(link).toContain("Stock list");
      }
      expect(JSON.parse(below.writer.route).state.detail.above).toEqual({ id: stock.shortId, title: "Stock list", icon: "emoji:🏠" });

      // the owner may open both notebooks and sees all four
      const byOwner = await as(owner);
      expect(byOwner.write).toContain("<span>4 links</span>");
      expect(JSON.parse(byOwner.links)).toHaveLength(2);
      expect(JSON.parse(byOwner.backlinks)).toMatchObject({ pagination: { total: 2 } });
      expect(byOwner.backlinks).toContain("Hidden words before the plan and after.");
      expect(JSON.parse(byOwner.route).state.detail.head).toMatchObject({ backlinksTotal: 2, versions: { total: expect.any(Number) } });
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id IN (${team.id}::uuid, ${closed.id}::uuid)`;
      for (const id of access) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id IN (${owner}::uuid, ${reader}::uuid, ${writer}::uuid)`;
    }
  }, 60_000);
});
