import { suiteFor } from "../../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../../scripts/fixtures/authorization-preload";
import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CloudRuntime } from "@k2b/cloud/contracts";
import { type AuthContext, auth } from "@k2b/cloud/server";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../../../scripts/fixtures/caller-address";
import { meterSql } from "../../../../../../../scripts/fixtures/sql-meter";
import { ssr } from "../../config";
import { notebooksService } from "../../service";
import { reindexLinks } from "../../service/links";
import "./_components/detail/ssr-test-plugin";

const { default: handler } = await import("./page");
const suite = suiteFor("database", "nats", "valkey");
const timestamp = "2026-10-01T08:00:00.000Z";
const identity = () => ({ id: crypto.randomUUID(), shortId: testShortId() });

/**
 * One SSR load in write mode, including the first activity page. Removing general comments and the access panel
 * saved three reads. Twelve more notes, tags and links add no statements. The session, screen preferences and AI
 * configuration account for seven. The notebook is read before and after the event cursor. Margin annotations
 * reuse the notebook grant and read the selected note's Yjs state again. What stands under the title reads the number of
 * versions, the newest ones and the one from before yesterday (3); in Book it reads the links in both directions and the
 * activity as well (6). The looks of the boxes are one statement in both, however many there are, and so are
 * the notebook's properties.
 */
const NOTE_PAGE_STATEMENTS = 31;
const BOOK_PAGE_STATEMENTS = 23;

suite("the notebook page's SSR load", () => {
  test("Write reads the note once and Book skips the workspace sidebar", async () => {
    const notebook = identity();
    const userId = crypto.randomUUID();
    const accessId = crypto.randomUUID();
    const notes = Array.from({ length: 14 }, (_, index) => ({ ...identity(), title: `Seite ${index + 1}` }));
    const [open, linked] = notes;
    const cover = testShortId();
    const body = `# ${open!.title}\n\nSiehe [${linked!.title}](note://${linked!.shortId}) #lager #team`;
    try {
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
        VALUES (${userId}::uuid, ${`page-load-${userId}`}, 'local', 'user', 'Ada Renz')`;
      await sql`INSERT INTO notebooks.notebooks (id, short_id, name, created_at, updated_at)
        VALUES (${notebook.id}::uuid, ${notebook.shortId}, 'Werkstatt', ${timestamp}::timestamptz, ${timestamp}::timestamptz)`;
      // The open note carries a symbol and an image cover, and every other note a sign: the look rides the statements that
      // read the notes anyway (the cover's attachment is checked inside the note's own read), so it adds none.
      await sql`INSERT INTO notebooks.attachments (notebook_id, short_id, filename, mime_type, size_bytes, kind, content)
        VALUES (${notebook.id}::uuid, ${cover}, 'rampe.png', 'image/png', 3, 'image', ${Buffer.from("abc")})`;
      for (const note of notes)
        await sql`INSERT INTO notebooks.notes (id, short_id, notebook_id, title, content_md, created_at, updated_at, icon, cover_kind, cover_value)
          VALUES (${note.id}::uuid, ${note.shortId}, ${notebook.id}::uuid, ${note.title},
            ${note === open ? body : `# ${note.title}`}, ${timestamp}::timestamptz, ${timestamp}::timestamptz,
            ${note === open ? "emoji:📦" : "ti:truck"}, ${note === open ? "image" : null}, ${note === open ? cover : null})`;
      await reindexLinks(open!.id, body);
      await sql`INSERT INTO notebooks.callout_looks (notebook_id, kind, word, icon, color, show_name)
        SELECT ${notebook.id}::uuid, 'art ' || place, 'Art ' || place, 'chef-hat', 'amber', true FROM generate_series(1, 100) AS place`;
      await sql`INSERT INTO auth.access (id, user_id, permission) VALUES (${accessId}::uuid, ${userId}::uuid, 'write')`;
      await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebook.id}::uuid, ${accessId}::uuid)`;

      const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
      app.use("*", async (c, next) => {
        c.set("runtime", { apps: [] });
        await next();
      });
      app.route(
        "/app/notebooks",
        new Hono<AuthContext>().get(
          "/:id/:noteId",
          auth.requireRole("authenticated", ssr.access),
          auth.requireUser(ssr.access),
          ...handler,
        ),
      );
      const token = await createTestSession(userId);
      const headers = { cookie: `session_token=${token}`, "accept-language": "de", "x-forwarded-for": uniqueCallerAddress() };
      const path = `/app/notebooks/${notebook.shortId}/${open!.shortId}`;
      // one warm load first: the session and the configuration are read once per process, not per page
      expect((await app.request(path, { headers })).status).toBe(200);

      const reads = spyOn(notebooksService.note, "getByShortId");
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          const response = await app.request(path, { headers });
          expect(response.status).toBe(200);
          const html = await response.text();
          expect(html).toContain(open!.title);
          // the first HTML draws the symbol and the cover, and the sidebar's rows their signs
          expect(html).toContain('<span class="nb-emoji">📦</span>');
          expect(html).toContain(`/attachments/${cover}/content`);
          expect(html).toContain("ti ti-truck");
          expect(html.match(/chef-hat/g)).toHaveLength(100);
        });
        // the selected note is read once for the request
        expect(reads).toHaveBeenCalledTimes(1);
        // on a change the list itself shows what the page now sends
        expect(statements.length === NOTE_PAGE_STATEMENTS ? [] : statements).toEqual([]);

        // Even a link carrying the workspace's filter loads only Book's navigation.
        const book = `${path}?mode=book&view=favorites`;
        expect((await app.request(book, { headers })).status).toBe(200);
        const reading = await meter.during(async () => {
          const response = await app.request(book, { headers });
          expect(response.status).toBe(200);
          const html = await response.text();
          expect(html).toContain(open!.title);
          expect(html).toContain(linked!.title);
          expect(html).toContain(`/attachments/${cover}/content`);
          expect(html.match(/chef-hat/g)).toHaveLength(100);
        });
        expect(reading.length === BOOK_PAGE_STATEMENTS ? [] : reading).toEqual([]);
      } finally {
        reads.mockRestore();
        await meter.close();
      }
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebook.id}::uuid`;
      await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  }, 30_000);
});
