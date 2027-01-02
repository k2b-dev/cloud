import { expect } from "bun:test";
import { sql, startProcessSync } from "@k2b/cloud";
import { testFor, testSyncNamespace, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";

/** More than two pages of the pump. */
const NOTES = 120;
const SIGNS = `CASE n % 3 WHEN 0 THEN '#größe' WHEN 1 THEN '#garden #GARDEN' ELSE '' END`;

/** The notes in the order in which the rebuild takes them, with their tags. */
const tagsByNote = async () => {
  const rows = await sql<{ id: string; tags: string[] }[]>`
    SELECT n.id, COALESCE(array_agg(t.tag ORDER BY t.tag) FILTER (WHERE t.tag IS NOT NULL), '{}') AS tags
    FROM notebooks.notes n LEFT JOIN notebooks.note_tags t ON t.note_id = n.id
    GROUP BY n.id ORDER BY n.id
  `;
  return rows.map(({ id, tags }) => ({ id, tags: [...tags] }));
};
const until = async (done: () => Promise<boolean>) => {
  const deadline = Date.now() + 20_000;
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error("The rebuild did not get there in time");
    await Bun.sleep(25);
  }
};

testFor("database", "nats")(
  "the tag index is built anew once: it breaks off, goes on where it was, and changes no note",
  async () => {
    const database = await useMigratedDatabase("notebooks_tag_index");
    const before = process.env.SYNC_NAMESPACE;
    process.env.SYNC_NAMESPACE = testSyncNamespace("notebooks-tag-index");
    const processSync = await startProcessSync({ application: "notebooks" });
    const { TAG_INDEX_RULE, tagIndexPump, tagIndexRebuild } = await import("./tag-index-rebuild");
    try {
      const [notebook] = await sql<{ id: string }[]>`
        INSERT INTO notebooks.notebooks (short_id, name) VALUES (${testShortId()}, 'Tags') RETURNING id
      `;
      await sql`
        INSERT INTO notebooks.notes (short_id, notebook_id, title, content_md, updated_at)
        SELECT 'T' || lpad(n::text, 5, '0'), ${notebook!.id}::uuid, 'Note ' || n, 'Text ' || ${sql.unsafe(SIGNS)}, '2026-01-01T00:00:00Z'
        FROM generate_series(1, ${NOTES}) n
      `;
      // What the rule before wrote: it stopped at the first letter beyond a to z.
      await sql`
        INSERT INTO notebooks.note_tags (note_id, notebook_id, tag)
        SELECT id, notebook_id, CASE WHEN content_md LIKE '%#gr%' THEN 'gr' ELSE 'garden' END FROM notebooks.notes WHERE content_md LIKE '%#%'
      `;
      const texts = () => sql`SELECT id, content_md, updated_at FROM notebooks.notes ORDER BY id`.then((rows) => JSON.stringify(rows));
      const textsBefore = await texts();
      const old = await tagsByNote();
      const fresh = old.map(({ id, tags }) => ({ id, tags: tags.map((tag) => (tag === "gr" ? "größe" : tag)) }));

      // Someone holds one note in the middle, so the rebuild stands there when the application stops.
      const at = 70;
      const release = Promise.withResolvers<void>();
      const held = Promise.withResolvers<void>();
      const holder = sql.begin(async (tx) => {
        await tx`SELECT id FROM notebooks.notes WHERE id = ${old[at]!.id}::uuid FOR UPDATE`;
        held.resolve();
        await release.promise;
      });
      await held.promise;
      const started = performance.now();
      tagIndexRebuild.start();
      // The start of the application does not wait for any of it.
      expect(performance.now() - started).toBeLessThan(50);
      const last = fresh.slice(0, at).findLast(({ tags }) => tags.includes("größe"))!.id;
      await until(async () => (await tagsByNote()).find(({ id }) => id === last)!.tags.includes("größe"));
      const stopping = performance.now();
      const stopped = tagIndexRebuild.stop();
      await Bun.sleep(50);
      release.resolve();
      await Promise.all([holder, stopped]);
      // It does not wait for the notes that are left.
      expect(performance.now() - stopping).toBeLessThan(5_000);

      const broken = await tagsByNote();
      expect(broken.slice(0, at)).toEqual(fresh.slice(0, at));
      // Every note behind the break keeps what it had, so no tag is missing in the meantime.
      expect(broken.slice(at + 1)).toEqual(old.slice(at + 1));
      expect((await tagIndexPump().get({ key: TAG_INDEX_RULE }))?.status).not.toBe("completed");

      tagIndexRebuild.start();
      await until(async () => (await tagIndexPump().get({ key: TAG_INDEX_RULE }))?.status === "completed");
      await tagIndexRebuild.stop();
      expect(await tagsByNote()).toEqual(fresh);
      expect(await texts()).toBe(textsBefore);

      // Once is enough: the next start leaves the index alone.
      await sql`DELETE FROM notebooks.note_tags WHERE note_id = ${fresh.find(({ tags }) => tags.length)!.id}::uuid`;
      const touched = await tagsByNote();
      tagIndexRebuild.start();
      await tagIndexRebuild.stop();
      expect(await tagsByNote()).toEqual(touched);
    } finally {
      await tagIndexRebuild.stop();
      await processSync.stop();
      if (before === undefined) delete process.env.SYNC_NAMESPACE;
      else process.env.SYNC_NAMESPACE = before;
      await sql.close();
      await database.drop();
    }
  },
  60_000,
);
