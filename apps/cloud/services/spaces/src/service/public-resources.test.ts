import { describe, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { testFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { projectSpaces, resolvePublicId, resolvePublicIds } from "./public-resources";

describe("Spaces public resource boundary", () => {
  test("rejects legacy UUID selectors before database resolution", async () => {
    const uuid = crypto.randomUUID();
    expect(await resolvePublicId("spaces", uuid)).toBeNull();
    expect(await resolvePublicIds("items", [uuid])).toBeNull();
  });

  test("accepts only exact six-character public selectors", async () => {
    expect(await resolvePublicId("spaces", "abc12")).toBeNull();
    expect(await resolvePublicId("spaces", "abc1234")).toBeNull();
    expect(await resolvePublicId("spaces", "abc-12")).toBeNull();
    expect(await resolvePublicIds("items", ["AbC123", "legacy1"])).toBeNull();
  });

  testFor("database")("preserves duplicate selectors and their input order", async () => {
    const first = { id: crypto.randomUUID(), shortId: newShortId() };
    const second = { id: crypto.randomUUID(), shortId: newShortId() };
    try {
      await sql`
        INSERT INTO spaces.spaces (id, short_id, name)
        VALUES (${first.id}::uuid, ${first.shortId}, 'Public ID test A'), (${second.id}::uuid, ${second.shortId}, 'Public ID test B')
      `;

      expect(await resolvePublicIds("spaces", [first.shortId, first.shortId, second.shortId])).toEqual([first.id, first.id, second.id]);
    } finally {
      await sql`DELETE FROM spaces.spaces WHERE id IN (${first.id}::uuid, ${second.id}::uuid)`;
    }
  });

  testFor("database")("an answer that does not name who asks holds no address of a calendar", async () => {
    const space = { id: crypto.randomUUID(), shortId: newShortId() };
    const stored: { id: string; icalToken: string | null }[] = [{ id: space.id, icalToken: "address" }];
    try {
      await sql`INSERT INTO spaces.spaces (id, short_id, name) VALUES (${space.id}::uuid, ${space.shortId}, 'Calendar address')`;
      expect(await projectSpaces(stored)).toEqual([{ id: space.shortId, icalToken: null }]);
    } finally {
      await sql`DELETE FROM spaces.spaces WHERE id = ${space.id}::uuid`;
    }
  });
});
