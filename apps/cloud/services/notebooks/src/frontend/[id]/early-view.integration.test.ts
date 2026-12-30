import { suiteFor } from "../../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../../scripts/fixtures/authorization-preload";
import { afterAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, CloudRuntime, User } from "@k2b/cloud/contracts";
import { type AuthContext, auth } from "@k2b/cloud/server";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../../../scripts/fixtures/caller-address";
import { ssr } from "../../config";
import { withAuthority } from "../../permissions.test-fixture";
import { notebooksService } from "../../service";
import * as annotations from "../../service/annotations";
import "./_components/detail/ssr-test-plugin";

const { default: handler } = await import("./page");
const { default: api } = await import("../../api");
const suite = suiteFor("database", "nats", "valkey");
afterAll(() => annotations.close());

/** The start of a PNG file with these sides. */
const png = (width: number, height: number) => {
  const bytes = Buffer.alloc(40);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};

/** An image's own width in the page, with its border of one pixel on each side. */
const shownWidth = (width: number) => `width: ${width + 2}px`;
/** A picture's size as an answer carries it: drawn into the page, or among the sizes of the pictures. */
const sizeInAnswer = (width: number) => [shownWidth(width), `"width":${width},`];

const personContext = (id: string, displayName: string): CapabilityExecutionContext => {
  const user: User = {
    id,
    uid: id,
    roles: ["user"],
    provider: "local",
    profile: "user",
    givenname: "Test",
    sn: "Person",
    displayName,
    mail: "person@example.test",
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  };
  return withAuthority({
    user,
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId: id },
    requestId: "early-view-test",
    origin: "http",
    locale: "en",
    signal: new AbortController().signal,
  });
};

suite("the first HTML of a note", () => {
  test("shows a person no more than they may read: two people, two notebooks", async () => {
    const identity = () => ({ id: crypto.randomUUID(), shortId: testShortId() });
    const [team, closed] = [identity(), identity()];
    const [owner, reader, writer] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const [ownFile, ownImage, secretFile, secretImage] = [testShortId(), testShortId(), testShortId(), testShortId()];
    const access: string[] = [];
    try {
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name) VALUES
        (${owner}::uuid, ${`early-owner-${owner}`}, 'local', 'user', 'Olga Owner'),
        (${reader}::uuid, ${`early-reader-${reader}`}, 'local', 'user', 'Ray Reader'),
        (${writer}::uuid, ${`early-writer-${writer}`}, 'local', 'user', 'Wim Writer')`;
      await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES
        (${team.id}::uuid, ${team.shortId}, 'Team'), (${closed.id}::uuid, ${closed.shortId}, 'Closed room')`;
      const write = async (notebook: { id: string }, contentMd: string) => {
        const created = await notebooksService.note.create({
          data: { notebookId: notebook.id, contentMd },
          exactContent: true,
          creatorId: null,
        });
        if (!created.ok) throw new Error(created.error);
        return created.data;
      };
      const stock = await write(team, "# Stock list\n\n## Shelves");
      const secret = await write(closed, "# Secret salaries\n\n## Salaries\n\nHidden sum");
      const text = [
        "# Weekly plan",
        "",
        `See [](note://${stock.shortId}#shelves), [Closed](note://${secret.shortId}#salaries) and [](note://${secret.shortId}#salaries).`,
        "",
        `Files: [Offer](attach://${ownFile}) and [Other](attach://${secretFile}).`,
        "",
        `![Hall](attach://${ownImage})`,
        "",
        `![Safe](attach://${secretImage})`,
        "",
        "Please check the ramp today. #team",
        "",
        ":::query",
        "source: notes",
        "scope: notebook",
        "limit: 20",
        ":::",
      ].join("\n");
      const plan = await write(team, text);
      for (const [shortId, notebook, filename, kind, content] of [
        [ownFile, team, "offer-visible.pdf", "file", Buffer.from("abc")],
        [ownImage, team, "hall-visible.png", "image", png(612, 306)],
        [secretFile, closed, "contract-hidden.pdf", "file", Buffer.from("abc")],
        [secretImage, closed, "safe-hidden.png", "image", png(734, 367)],
      ] as const)
        await sql`INSERT INTO notebooks.attachments (notebook_id, short_id, filename, mime_type, size_bytes, kind, content)
          VALUES (${notebook.id}::uuid, ${shortId}, ${filename}, ${kind === "image" ? "image/png" : "application/pdf"}, ${content.length}, ${kind}, ${content})`;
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
      for (const [note, quote, body] of [
        [plan, "check the ramp", "Open remark"],
        [secret, "Hidden sum", "Closed remark"],
      ] as const) {
        const made = await annotations.create(
          note.shortId,
          { quote, body, idempotencyKey: crypto.randomUUID() },
          personContext(owner, "Olga Owner"),
        );
        if (!made.ok) throw new Error(made.error.message);
      }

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
      app.route("/api/notebooks", api);
      const open = async (user: string, notebook: { shortId: string }, note: { shortId: string }, mode: "write" | "readonly") => {
        const response = await app.request(`/app/notebooks/${notebook.shortId}/${note.shortId}?mode=${mode}`, {
          headers: {
            cookie: `session_token=${await createTestSession(user)}`,
            "accept-language": "en",
            "x-forwarded-for": uniqueCallerAddress(),
          },
        });
        const html = await response.text();
        const start = html.indexOf('class="notebook-note-preview__rows"');
        return { status: response.status, html, rows: start < 0 ? "" : html.slice(start, html.indexOf("<script", start)) };
      };
      const hidden = [
        closed.id,
        secret.id,
        "Secret salaries",
        "Hidden sum",
        "Closed remark",
        "contract-hidden",
        "safe-hidden",
        "Closed room",
      ];

      const byReader = await open(reader, team, plan, "readonly");
      expect(byReader.status).toBe(200);
      // What the reader may see stands there: the list of notes, the comment's passage, the image's own size.
      expect(byReader.rows).toContain("Stock list");
      expect(byReader.rows).toContain("Commented by Olga Owner");
      expect(byReader.rows).toContain(shownWidth(612));
      for (const secretText of [...hidden, shownWidth(734)]) expect(byReader.html, secretText).not.toContain(secretText);
      expect(byReader.html).toMatch(/id="notebook-note-preview"[^>]*data-readonly/);
      // Asking for write mode gives a reader the page in Book, without an early view of the editor.
      const asked = await open(reader, team, plan, "write");
      expect(asked.html).not.toContain('id="notebook-note-preview"');
      for (const secretText of hidden) expect(asked.html, secretText).not.toContain(secretText);

      // The owner may open both notebooks, and the details beside the note list its links to the other one. The note itself
      // still names nothing of it, in Edit as in Book.
      const byOwner = await open(owner, team, plan, "write");
      expect(byOwner.status).toBe(200);
      expect(byOwner.rows).toContain("Commented by You");
      expect(byOwner.html).not.toMatch(/id="notebook-note-preview"[^>]*data-readonly/);
      for (const secretText of [...hidden, shownWidth(734)]) expect(byOwner.rows, secretText).not.toContain(secretText);

      // The note of the other notebook opens for the owner only.
      expect((await open(owner, closed, secret, "write")).rows).toContain("Hidden sum");
      const refused = await open(reader, closed, secret, "readonly");
      expect(refused.status).not.toBe(200);
      for (const secretText of hidden) expect(refused.html, secretText).not.toContain(secretText);
      expect(await notebooksService.note.getByShortId({ shortId: secret.shortId })).not.toBeNull();

      // Going there from an open note brings the same with one answer, for the same people.
      const go = async (
        user: string,
        notebook: { shortId: string },
        note: { shortId: string },
        draw: "top" | "whole" | "headings" | null,
      ) => {
        const href = `/app/notebooks/${notebook.shortId}/notes/${note.shortId}?mode=write`;
        const query = new URLSearchParams({ href, ...(draw ? { draw } : {}) });
        const response = await app.request(`/api/notebooks/${notebook.shortId}/route-state?${query}`, {
          headers: {
            cookie: `session_token=${await createTestSession(user)}`,
            "accept-language": "en",
            "x-forwarded-for": uniqueCallerAddress(),
          },
        });
        const answer = await response.text();
        return { status: response.status, answer, state: response.ok ? JSON.parse(answer).state : undefined };
      };
      for (const draw of ["top", "whole", "headings"] as const) {
        const { status, answer, state } = await go(writer, team, plan, draw);
        expect(status).toBe(200);
        expect(state.firstView.early.complete).toBe(true);
        expect(state.firstView.early.blocks.blocks.map(({ html }: { html: string }) => html).join("")).toContain("Stock list");
        expect(Object.values(state.firstView.early.imageSizes)).toEqual([{ width: 612, height: 306 }]);
        expect(state.firstView.annotations.items.map(({ body }: { body: string }) => body)).toEqual(["Open remark"]);
        // The note's own text comes once.
        expect(state.firstView.annotations.text).toBeUndefined();
        for (const secretText of [...hidden, ...sizeInAnswer(734)]) expect(answer, secretText).not.toContain(secretText);
      }
      expect((await go(owner, closed, secret, "top")).answer).toContain("Closed remark");
      expect((await go(owner, team, plan, null)).state.firstView.early).toBeNull();
      // A reader gets the page instead, and nothing of a notebook that is closed to them.
      expect(JSON.parse((await go(reader, team, plan, "whole")).answer)).toEqual({ kind: "fallback", reason: "readonly" });
      const kept = await go(writer, closed, secret, "whole");
      expect(kept.status).toBe(403);
      for (const secretText of hidden) expect(kept.answer, secretText).not.toContain(secretText);
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id IN (${team.id}::uuid, ${closed.id}::uuid)`;
      for (const id of access) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id IN (${owner}::uuid, ${reader}::uuid, ${writer}::uuid)`;
    }
  }, 60_000);
});
