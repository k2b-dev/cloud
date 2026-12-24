import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { sql, storage } from "@k2b/cloud";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";

import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { tinyPng } from "../../../../../../scripts/fixtures/image-metadata";
import { newShortId } from "../lib/short-id";
import { cleanPhotos } from "../service/photos";
import contactsApi from ".";

const suite = suiteFor("s3", "database", "nats", "valkey");
setDefaultTimeout(60_000);
const created = { books: [] as string[], users: [] as string[] };

const book = async () => {
  const book = { id: crypto.randomUUID(), shortId: newShortId() };
  await sql`INSERT INTO contacts.books (id, short_id, name) VALUES (${book.id}::uuid, ${book.shortId}, 'Portrait test')`;
  created.books.push(book.id);
  return book;
};

const manager = async (bookId: string) => {
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, admin)
    VALUES (${`contacts-photo-${crypto.randomUUID()}`}, 'local', 'user', 'Portrait test', false) RETURNING id`;
  created.users.push(user!.id);
  const [access] = await sql<
    { id: string }[]
  >`INSERT INTO auth.access (user_id, permission) VALUES (${user!.id}::uuid, 'admin') RETURNING id`;
  await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${bookId}::uuid, ${access!.id}::uuid)`;
  return { cookie: `session_token=${await createTestSession(user!.id)}` };
};

suite("Private contact photos", () => {
  useTestSettings({
    "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
    "storage.region": process.env.CLOUD_TEST_S3_REGION,
    "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
    "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
    "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
    "storage.max_object_bytes": 32 * 1024 ** 2,
    "storage.deleted_object_retention_days": 30,
  });
  const photos: string[] = [];
  afterEach(async () => {
    for (const id of photos.splice(0)) {
      await storage.file(`photos/${id}.webp`).delete();
      await sql`DELETE FROM contacts.photos WHERE id=${id}`;
    }
    for (const id of created.books.splice(0)) {
      await sql`DELETE FROM events.outbox WHERE app_id = 'contacts' AND ordering_key = ${id}`;
      await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM contacts.book_access WHERE book_id = ${id}::uuid)`;
      await sql`DELETE FROM contacts.books WHERE id = ${id}::uuid`;
    }
    for (const id of created.users.splice(0)) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  test("only a committed image is visible, replacement keeps the old object through retention and removal releases it", async () => {
    const b = await book();
    const user = await manager(b.id);
    const headers = { cookie: user.cookie, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() };
    const base = `/books/${b.shortId}/contacts`;
    const photo = await new Bun.Image(tinyPng()).resize(320, 320).png().dataurl();
    const created = await contactsApi.request(base, { method: "POST", headers, body: JSON.stringify({ companyName: "Studio", photo }) });
    expect(created.status).toBe(200);
    const contact: { id: string; hasPhoto: boolean } = await created.json();
    expect(contact.hasPhoto).toBeTrue();
    const path = `${base}/${contact.id}`;
    const read = () => contactsApi.request(path + "/photo", { headers });
    const write = (photo: string | null) => contactsApi.request(path, { method: "PATCH", headers, body: JSON.stringify({ photo }) });
    const linked = async () => {
      const [row] = await sql<
        { id: string }[]
      >`SELECT p.id FROM contacts.photos p JOIN contacts.contacts c ON c.id=p.contact_id WHERE c.short_id=${contact.id}`;
      if (row) photos.push(row.id);
      return row?.id;
    };
    const first = await linked();
    expect(first).toBeTruthy();
    const response = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await new Bun.Image(await response.arrayBuffer()).metadata()).toMatchObject({ width: 192, height: 192, format: "webp" });
    expect((await write(photo)).status).toBe(200);
    const second = await linked();
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    expect((await write(null)).status).toBe(200);
    expect((await read()).status).toBe(404);
    await sql`UPDATE contacts.photos SET unlinked_at=now()-interval '31 days' WHERE id=${first}`;
    await cleanPhotos(new AbortController().signal);
    expect(await sql`SELECT id FROM contacts.photos WHERE id=${first}`).toHaveLength(0);
    expect(await sql`SELECT id FROM contacts.photos WHERE id=${second} AND contact_id IS NULL`).toHaveLength(1);
  });
});
