import { afterAll, beforeAll, expect, spyOn } from "bun:test";
import { sql } from "@k2b/cloud";
import { testFor, testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { migrate } from "../migrate";
import { testPermissions } from "../permissions.test-fixture";
import { create, get, getRoomAccessState, move, type Note, type NotePlacement, save } from "./notes";
import { loadSidebarTree } from "./sidebar-tree";
import * as trash from "./trash";
import { countNotes } from "./tree-levels";
import * as workspaceEvents from "./workspace-events";

const postgresTest = testFor("database");
const notebookIds: string[] = [];
const actor = { kind: "user", id: crypto.randomUUID() } as const;
const permissions = testPermissions(actor.id, true);
const at = (iso: string) => new Date(iso);

beforeAll(async () => {
  if (testInfra.database) await migrate();
}, 30_000);

afterAll(async () => {
  if (!testInfra.database) return;
  for (const id of notebookIds) await sql`DELETE FROM notebooks.notebooks WHERE id = ${id}::uuid`;
});

const newNotebook = async () => {
  const id = crypto.randomUUID();
  await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${id}::uuid, ${testShortId()}, 'Trash')`;
  notebookIds.push(id);
  return id;
};
const note = async (notebookId: string, title: string, parentId?: string): Promise<Note> => {
  const created = await create({ data: { notebookId, parentId, contentMd: `# ${title}\n` }, creatorId: null, locale: "en" });
  if (!created.ok) throw new Error(created.error);
  return created.data;
};
const put = async (target: Note, now?: Date) => {
  const moved = await trash.moveToTrash({ id: target.id, notebookId: target.notebookId, permissions, actor, now });
  if (!moved.ok) throw new Error(moved.error.message);
  return moved.data.notes;
};
const restore = async (target: Note, now?: Date) => {
  const restored = await trash.restore({ shortId: target.shortId, notebookId: target.notebookId, permissions, locale: "en", now });
  if (!restored.ok) throw new Error(restored.error.message);
  return restored.data;
};
const level = async (notebookId: string, parentId: string | null = null) =>
  (
    await sql<{ title: string }[]>`SELECT title FROM notebooks.notes
      WHERE notebook_id = ${notebookId}::uuid AND parent_id IS NOT DISTINCT FROM ${parentId}::uuid AND trashed_at IS NULL
      ORDER BY position, title, short_id`
  ).map((row) => row.title);
const stored = async (notebookId: string) =>
  (await sql<{ title: string }[]>`SELECT title FROM notebooks.notes WHERE notebook_id = ${notebookId}::uuid ORDER BY title`).map(
    (row) => row.title,
  );
const place = async (target: Note, placement: NotePlacement) => {
  const moved = await move({ id: target.id, placement, locale: "en" });
  if (!moved.ok) throw new Error(moved.error);
};

postgresTest("deleting and restoring returns to the start, also in a level arranged by hand", async () => {
  const notebookId = await newNotebook();
  const [a, b, c] = [await note(notebookId, "A"), await note(notebookId, "B"), await note(notebookId, "C")];
  const below = await note(notebookId, "Below", b.id);
  await note(notebookId, "Deep", below.id);
  await place(c, { position: "first" });
  await place(b, { position: 1 });
  const start =
    async () => sql`SELECT title, position, parent_id, trashed_at, trash_root_id, trash_parent_id, trashed_by_kind, trashed_by_id
    FROM notebooks.notes WHERE notebook_id = ${notebookId}::uuid ORDER BY title`;
  const before = [...(await start())];
  expect(await level(notebookId)).toEqual(["C", "B", "A"]);

  // Each note in turn, also one inside another, deleted in one order and restored in the other.
  expect(await put(b)).toBe(3);
  expect(await level(notebookId)).toEqual(["C", "A"]);
  expect(await trash.counts({ notebookId })).toEqual({ notes: 2, trashed: 3 });
  // The sidebar tells only people who may write how many notes lie in the trash.
  const scope = { notebookId, sort: "title" as const, locale: "en", homepageId: null, selectedNoteId: null };
  expect(await loadSidebarTree({ ...scope, showsTrash: true })).toMatchObject({ total: 2, trashed: 3 });
  expect(await loadSidebarTree({ ...scope, showsTrash: false })).not.toHaveProperty("trashed");
  await put(a);
  expect(await restore(a)).toMatchObject({ notes: 1, movedToTop: false });
  expect(await restore(b)).toMatchObject({ notes: 3, movedToTop: false });
  expect([...(await start())]).toEqual(before);

  await put(below);
  await put(b);
  expect(
    (await trash.list({ notebookId, pagination: { limit: 10, offset: 0 } })).items.map((entry) => [entry.title, entry.subnotes]),
  ).toEqual([
    ["B", 0],
    ["Below", 1],
  ]);
  await restore(b);
  await restore(below);
  expect([...(await start())]).toEqual(before);
});

postgresTest("a note whose parent is gone or in the trash comes back on the top level; its name may exist again", async () => {
  const notebookId = await newNotebook();
  const parent = await note(notebookId, "Parent");
  const child = await note(notebookId, "Child", parent.id);
  const other = await note(notebookId, "Other", parent.id);
  await put(child);
  await put(other);
  await put(parent);
  await note(notebookId, "Child");

  expect(await restore(child)).toMatchObject({ title: "Child", movedToTop: true });
  expect(await level(notebookId)).toEqual(["Child", "Child"]);

  const gone = await trash.deleteForGood({ shortId: parent.shortId, notebookId, permissions });
  expect(gone).toMatchObject({ ok: true, data: { notes: 1 } });
  // The note that was deleted on its own before is not taken along.
  expect(await restore(other)).toMatchObject({ movedToTop: true });
  expect(await level(notebookId)).toEqual(["Child", "Child", "Other"]);
  expect(await countNotes(notebookId)).toBe(3);
});

postgresTest("nobody puts a note below one that somebody else deletes at the same time", async () => {
  const notebookId = await newNotebook();
  for (let round = 0; round < 8; round++) {
    const parent = await note(notebookId, `Parent ${round}`);
    const free = await note(notebookId, `Free ${round}`);
    await Promise.all([
      put(parent),
      create({ data: { notebookId, parentId: parent.id, contentMd: "# New" }, creatorId: null, locale: "en" }),
      move({ id: free.id, parentId: parent.id, locale: "en" }),
    ]);
  }
  const lost = await sql`SELECT 1 FROM notebooks.notes child JOIN notebooks.notes parent ON parent.id = child.parent_id
    WHERE child.notebook_id = ${notebookId}::uuid AND child.trashed_at IS NULL AND parent.trashed_at IS NOT NULL`;
  expect(lost).toHaveLength(0);
});

postgresTest("words typed before the note was deleted are stored, and are there after restoring", async () => {
  const notebookId = await newNotebook();
  const target = await note(notebookId, "Draft");
  await put(target);
  const updated = spyOn(workspaceEvents, "noteUpdated");
  try {
    const { Doc, encodeStateAsUpdate } = await import("yjs");
    const doc = new Doc();
    doc.getText("codemirror").insert(0, "# Draft\n\nthe last words\n");
    const saved = await save({
      noteId: target.id,
      contentMd: "# Draft\n\nthe last words\n",
      yjsState: encodeStateAsUpdate(doc),
      createdBy: null,
    });
    expect(saved.ok).toBe(true);
    // Nobody is told about a change of a note that is in the trash.
    expect(updated).not.toHaveBeenCalled();
  } finally {
    updated.mockRestore();
  }
  expect(await get({ id: target.id })).toBeNull();
  // The same answer closes every open connection to the note's text, so nobody writes into it.
  expect(await getRoomAccessState({ noteId: target.id })).toBeNull();
  await restore(target);
  expect(await getRoomAccessState({ noteId: target.id })).not.toBeNull();
  const [row] = await sql<{ content_md: string }[]>`SELECT content_md FROM notebooks.notes WHERE id = ${target.id}::uuid`;
  expect(row?.content_md).toContain("the last words");
});

postgresTest("a note is deleted for good 30 days after it was deleted, not earlier, also after days without a server", async () => {
  const notebookId = await newNotebook();
  const old = await note(notebookId, "Old");
  await note(notebookId, "Old below", old.id);
  const young = await note(notebookId, "Young");
  const live = await note(notebookId, "Live");
  await put(old, at("2026-03-01T12:00:00Z"));
  await put(young, at("2026-03-20T12:00:00Z"));

  const lastMoment = at("2026-03-31T11:59:59Z");
  await trash.purgeExpired({ now: lastMoment });
  expect(await stored(notebookId)).toEqual(["Live", "Old", "Old below", "Young"]);
  expect((await trash.counts({ notebookId, now: lastMoment })).trashed).toBe(3);

  // From that moment on nobody sees or restores it, even before the next run.
  const after = at("2026-03-31T12:00:00Z");
  expect((await trash.counts({ notebookId, now: after })).trashed).toBe(1);
  expect(await trash.has({ notebookId, shortId: old.shortId, now: after })).toBe(false);
  expect(await trash.restore({ shortId: old.shortId, notebookId, permissions, locale: "en", now: after })).toMatchObject({
    ok: false,
    error: { status: 404 },
  });
  // The server was off for three weeks.
  await trash.purgeExpired({ now: at("2026-04-18T00:00:00Z") });
  expect(await stored(notebookId)).toEqual(["Live", "Young"]);
  expect(await get({ id: live.id })).not.toBeNull();
});

postgresTest("deleting for good goes one deletion at a time, survives a stop, and two servers never delete a note twice", async () => {
  const notebookId = await newNotebook();
  const roots: Note[] = [];
  for (const [day, title] of ["First", "Second", "Third"].entries()) {
    const root = await note(notebookId, title);
    const middle = await note(notebookId, `${title} below`, root.id);
    await note(notebookId, `${title} at the bottom`, middle.id);
    await put(root, at(`2026-03-0${day + 1}T12:00:00Z`));
    roots.push(root);
  }
  const now = at("2026-04-05T00:00:00Z");

  const stop = new AbortController();
  const steps: string[][] = [];
  await expect(
    trash.purgeExpired({
      now,
      signal: stop.signal,
      onStep: async () => {
        steps.push(await stored(notebookId));
        stop.abort();
      },
    }),
  ).rejects.toThrow();
  // One step took one whole deletion, and the others are whole too.
  expect(steps).toEqual([["Second", "Second at the bottom", "Second below", "Third", "Third at the bottom", "Third below"]]);

  const deleted = spyOn(workspaceEvents, "noteDeleted");
  try {
    const counts = await Promise.all([trash.purgeExpired({ now }), trash.purgeExpired({ now })]);
    expect(counts[0] + counts[1]).toBe(6);
    for (const root of roots.slice(1)) expect(deleted.mock.calls.filter(([event]) => event.noteId === root.id)).toHaveLength(1);
  } finally {
    deleted.mockRestore();
  }
  expect(await stored(notebookId)).toEqual([]);
});

postgresTest("a note restored in the moment it expires comes back with every note below it, or not at all", async () => {
  const notebookId = await newNotebook();
  const trashedAt = at("2026-03-01T12:00:00Z");
  const expiresAt = at("2026-03-31T12:00:00Z");
  const justBefore = new Date(expiresAt.getTime() - 1);
  const names = ["Bottom", "Middle", "Root", "Side"];
  const restoreAt = (target: Note) => trash.restore({ shortId: target.shortId, notebookId, permissions, locale: "en", now: justBefore });
  const branch = async () => {
    const root = await note(notebookId, "Root");
    const middle = await note(notebookId, "Middle", root.id);
    await note(notebookId, "Bottom", middle.id);
    await note(notebookId, "Side", root.id);
    await put(root, trashedAt);
    return root;
  };

  // Between two steps of the cleanup: the deletion it began is gone as a whole.
  const between = await branch();
  const answers: Awaited<ReturnType<typeof restoreAt>>[] = [];
  await trash.purgeExpired({
    now: expiresAt,
    onStep: async () => {
      answers.push(await restoreAt(between));
    },
  });
  expect(answers).toMatchObject([{ ok: false, error: { status: 404 } }]);
  expect(await stored(notebookId)).toEqual([]);

  // Both at once, each of them first in turn: whoever gets the lock decides about all four notes.
  for (let round = 0; round < 40; round++) {
    const root = await branch();
    const purge = () => trash.purgeExpired({ now: expiresAt });
    const first = round % 2 === 0 ? purge() : null;
    const [restored] = await Promise.all([restoreAt(root), first ?? purge()]);
    if (restored.ok) expect(restored.data.notes).toBe(4);
    else expect(restored.error.status).toBe(404);
    expect(await stored(notebookId)).toEqual(restored.ok ? names : []);
    await sql`DELETE FROM notebooks.notes WHERE notebook_id = ${notebookId}::uuid`;
  }
});

postgresTest("deleting for good leaves the notebook's files and takes only its own notes along", async () => {
  const notebookId = await newNotebook();
  const root = await note(notebookId, "Root");
  const live = await note(notebookId, "Live");
  const [file] = await sql<{ id: string }[]>`
    INSERT INTO notebooks.attachments (short_id, notebook_id, filename, mime_type, size_bytes, kind, content)
    VALUES (${testShortId()}, ${notebookId}::uuid, 'plan.txt', 'text/plain', 1, 'file', ${new Uint8Array([65])}) RETURNING id`;
  await sql`INSERT INTO notebooks.note_attachments (note_id, notebook_id, attachment_id) VALUES (${root.id}::uuid, ${notebookId}::uuid, ${file!.id}::uuid)`;
  await put(root, at("2026-03-01T12:00:00Z"));
  // An older server of a running update does not know the trash and puts a note below the deleted one.
  await sql`UPDATE notebooks.notes SET parent_id = ${root.id}::uuid WHERE id = ${live.id}::uuid`;
  await trash.purgeExpired({ now: at("2026-04-02T00:00:00Z") });
  expect(await level(notebookId)).toEqual(["Live"]);
  // Deleting a note never deleted a file, and still does not.
  expect(await sql`SELECT 1 FROM notebooks.attachments WHERE id = ${file!.id}::uuid`).toHaveLength(1);
});

// While an update is running, an older server takes a note in the trash for an ordinary one. These write as it does.
const olderServer = {
  move: (target: Note, parent: Note | null) =>
    sql`UPDATE notebooks.notes SET parent_id = ${parent?.id ?? null}::uuid, position = 0, updated_at = now() WHERE id = ${target.id}::uuid`,
  remove: (target: Note) => sql`DELETE FROM notebooks.notes WHERE id = ${target.id}::uuid`,
  create: async (notebookId: string, title: string, parent: Note) => {
    const created = await note(notebookId, title);
    await olderServer.move(created, parent);
    return created;
  },
};
const entries = async (notebookId: string, now: Date) =>
  (await trash.list({ notebookId, pagination: { limit: 20, offset: 0 }, now })).items.map((entry) => [entry.title, entry.subnotes]);
/** The notes of the tree, each below its parent, as the sidebar reads them from the top level down. */
const tree = async (notebookId: string) => {
  const found: string[] = [];
  const walk = async (parentId: string | null, path: string) => {
    for (const title of await level(notebookId, parentId)) {
      found.push(`${path}${title}`);
      const [row] = await sql<{ id: string }[]>`SELECT id FROM notebooks.notes
        WHERE notebook_id = ${notebookId}::uuid AND title = ${title} AND parent_id IS NOT DISTINCT FROM ${parentId}::uuid`;
      await walk(row!.id, `${path}${title} / `);
    }
  };
  await walk(null, "");
  return found;
};

for (const way of ["by hand", "by the cleanup"] as const)
  for (const first of ["the moved note", "the note above it"] as const)
    postgresTest(
      `a deleted note that was moved below another one stays when that one is deleted for good ${way}, ${first} deleted first`,
      async () => {
        const notebookId = await newNotebook();
        const moved = await note(notebookId, "Moved");
        const deep = await note(notebookId, "Deep", moved.id);
        const above = await note(notebookId, "Above");
        const inside = await note(notebookId, "Inside", above.id);
        const now = at("2026-04-02T00:00:00Z");
        const [old, young] = [at("2026-03-01T12:00:00Z"), at("2026-03-20T12:00:00Z")];
        // The cleanup takes the older deletion, so there the note above is always the older one.
        const movedAt = way === "by hand" && first === "the moved note" ? old : young;
        const aboveAt = way === "by the cleanup" || first === "the note above it" ? old : young;
        const today = way === "by hand" ? at("2026-03-21T00:00:00Z") : now;
        if (first === "the moved note") {
          await put(moved, movedAt);
          await olderServer.move(moved, inside);
          await put(above, aboveAt);
        } else {
          await put(above, aboveAt);
          await put(moved, movedAt);
          await olderServer.move(moved, inside);
        }
        const listed = [
          ["Above", 1],
          ["Moved", 1],
        ];
        expect((await entries(notebookId, at("2026-03-21T00:00:00Z"))).sort()).toEqual(listed);

        if (way === "by hand")
          expect(await trash.deleteForGood({ shortId: above.shortId, notebookId, permissions, now: today })).toMatchObject({
            ok: true,
            data: { notes: 2 },
          });
        else await trash.purgeExpired({ now });
        expect(await entries(notebookId, today)).toEqual([["Moved", 1]]);
        expect(await restore(moved, today)).toMatchObject({ notes: 2, movedToTop: false });
        expect(await tree(notebookId)).toEqual(["Moved", `Moved / ${deep.title}`]);
      },
    );

for (const where of ["it", "a note below it"] as const)
  postgresTest(`a note comes back on the top level when its old parent was moved below ${where}`, async () => {
    const notebookId = await newNotebook();
    const parent = await note(notebookId, "Parent");
    const target = await note(notebookId, "Target", parent.id);
    const below = await note(notebookId, "Below", target.id);
    await put(target);
    await olderServer.move(parent, where === "it" ? target : below);

    expect(await restore(target)).toMatchObject({ notes: 2, movedToTop: true });
    expect(await tree(notebookId)).toEqual(
      where === "it" ? ["Target", "Target / Below", "Target / Parent"] : ["Target", "Target / Below", "Target / Below / Parent"],
    );
  });

postgresTest("no move closes a circle by way of a note in the trash", async () => {
  const notebookId = await newNotebook();
  const top = await note(notebookId, "Top");
  const deleted = await note(notebookId, "Deleted");
  const low = await note(notebookId, "Low");
  await put(deleted);
  await olderServer.move(deleted, top);
  await olderServer.move(low, deleted);
  expect(await move({ id: top.id, parentId: low.id, locale: "en" })).toMatchObject({ ok: false, status: 400 });
});

postgresTest("a note of one deletion that was moved below another deleted note comes back on the top level", async () => {
  const notebookId = await newNotebook();
  const root = await note(notebookId, "Root");
  const inside = await note(notebookId, "Inside", root.id);
  const other = await note(notebookId, "Other");
  await put(root);
  await put(other);
  await olderServer.move(inside, other);
  expect(await restore(root)).toMatchObject({ notes: 2, movedToTop: false });
  expect(await tree(notebookId)).toEqual(["Inside", "Root"]);
  expect(await trash.deleteForGood({ shortId: other.shortId, notebookId, permissions })).toMatchObject({ data: { notes: 1 } });
  expect(await stored(notebookId)).toEqual(["Inside", "Root"]);
});

postgresTest("the cleanup brings back into view what an older server hid, and deletes none of it", async () => {
  const notebookId = await newNotebook();
  const trashedAt = at("2026-03-20T12:00:00Z");
  const now = at("2026-04-02T00:00:00Z");
  const root = await note(notebookId, "Root");
  const member = await note(notebookId, "Member", root.id);
  await note(notebookId, "Below member", member.id);
  const target = await note(notebookId, "Target");
  const [b, a] = [await note(notebookId, "B"), await note(notebookId, "A")];
  await note(notebookId, "C");
  await put(root, trashedAt);
  await put(target, trashedAt);
  await place(b, { position: "first" });
  // A new note, and one that was moved there.
  const created = await olderServer.create(notebookId, "New", target);
  await olderServer.create(notebookId, "Below new", created);
  await olderServer.move(a, target);
  // The note above is deleted for good there; the note that was moved away stays without it.
  await olderServer.move(member, b);
  await olderServer.remove(root);
  expect(await tree(notebookId)).toEqual(["B", "C"]);

  await trash.purgeExpired({ now });
  const shown = await tree(notebookId);
  // They join a level arranged by hand at its end.
  expect(shown.slice(0, 2)).toEqual(["B", "C"]);
  expect(shown.slice(2).sort()).toEqual(["A", "New", "New / Below new"]);
  expect((await entries(notebookId, now)).sort()).toEqual([
    ["Member", 1],
    ["Target", 0],
  ]);
  expect(await restore(member, now)).toMatchObject({ notes: 2, movedToTop: false });
  expect(await tree(notebookId)).toContain("B / Member / Below member");
  // Nothing is left to repair, so the next run writes nothing.
  const written = () => sql`SELECT id, xmin::text AS written FROM notebooks.notes WHERE notebook_id = ${notebookId}::uuid ORDER BY id`;
  const before = [...(await written())];
  await trash.purgeExpired({ now });
  expect([...(await written())]).toEqual(before);
});

postgresTest("a circle that already exists stops nothing that reads the notes above", async () => {
  const notebookId = await newNotebook();
  const [one, two] = [await note(notebookId, "One"), await note(notebookId, "Two")];
  const target = await note(notebookId, "Target", one.id);
  await put(target);
  await olderServer.move(one, two);
  await olderServer.move(two, one);

  // The title of a new note comes from the notes above it.
  const created = await create({ data: { notebookId, parentId: two.id }, creatorId: null, locale: "en" });
  expect(created.ok).toBe(true);
  expect(await move({ id: one.id, parentId: target.id, locale: "en" })).toMatchObject({ ok: false, status: 404 });
  expect(await restore(target)).toMatchObject({ movedToTop: false });
  const scope = { notebookId, sort: "title" as const, locale: "en", homepageId: null, selectedNoteId: target.id };
  expect(await loadSidebarTree({ ...scope, showsTrash: true })).toMatchObject({ total: 4 });
  // The way out of it: a note of the circle goes to the top level.
  expect(await move({ id: one.id, parentId: null, locale: "en" })).toMatchObject({ ok: true });
  expect(await level(notebookId)).toEqual(["One"]);
});

postgresTest("the new columns are empty in every existing note and change none of them", async () => {
  const notebookId = await newNotebook();
  const target = await note(notebookId, "Same");
  const read = async () => [
    ...(await sql`SELECT to_jsonb(n) AS row, n.xmin::text AS written FROM notebooks.notes n WHERE id = ${target.id}::uuid`),
  ];
  const before = await read();
  await migrate();
  expect(await read()).toEqual(before);
  const [empty] = await sql<{ notes: number }[]>`SELECT COUNT(*)::int AS notes FROM notebooks.notes
    WHERE id = ${target.id}::uuid AND (trashed_at, trashed_by_kind, trashed_by_id, trash_root_id, trash_parent_id) IS NULL`;
  expect(empty?.notes).toBe(1);
});
