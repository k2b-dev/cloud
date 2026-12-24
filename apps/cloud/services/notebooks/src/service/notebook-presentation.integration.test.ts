import { afterAll, beforeAll, describe, expect, spyOn } from "bun:test";
import { sql } from "@k2b/cloud";
import { testFor, testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { PRESENTATION_MODES } from "../lib/presentation-mode";
import { migrate } from "../migrate";
import * as notebooks from "./notebooks";
import * as workspaceEvents from "./workspace-events";

const postgresTest = testFor("database");
const notebookId = crypto.randomUUID();
const accessId = crypto.randomUUID();
const shortId = testShortId();
const name = `Presentation test ${shortId}`;
let deliveryWake: ReturnType<typeof spyOn<typeof workspaceEvents.workspaceOutbox, "notify">> | undefined;

beforeAll(async () => {
  if (!testInfra.database) return;
  await migrate();
  await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebookId}::uuid, ${shortId}, ${name})`;
  await sql`INSERT INTO auth.access (id, permission) VALUES (${accessId}::uuid, 'read')`;
  await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebookId}::uuid, ${accessId}::uuid)`;
  deliveryWake = spyOn(workspaceEvents.workspaceOutbox, "notify").mockResolvedValue(undefined);
}, 30_000);

afterAll(async () => {
  deliveryWake?.mockRestore();
  if (!testInfra.database) return;
  await sql`DELETE FROM notebooks.workspace_outbox WHERE notebook_id = ${notebookId}::uuid`;
  await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebookId}::uuid`;
  await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
}, 30_000);

describe("notebook default presentation persistence", () => {
  postgresTest("defaults notebooks to Write and exposes the mode on every notebook read", async () => {
    expect((await notebooks.get({ id: notebookId }))?.defaultPresentationMode).toBe("write");
    expect((await notebooks.getByShortId({ shortId }))?.defaultPresentationMode).toBe("write");
    expect((await notebooks.list({ userId: null, query: name })).items[0]?.defaultPresentationMode).toBe("write");
    expect(
      (await notebooks.listWithPermission({ userId: null, query: name, pagination: { limit: 1, offset: 0 } })).items[0]
        ?.defaultPresentationMode,
    ).toBe("write");
    expect(
      (await notebooks.listAdmin({ search: name, pagination: { limit: 1, offset: 0 }, timeZone: "UTC" })).items[0]?.defaultPresentationMode,
    ).toBe("write");
  });

  postgresTest("persists all supported defaults and preserves the choice on unrelated settings changes", async () => {
    for (const defaultPresentationMode of PRESENTATION_MODES) {
      deliveryWake?.mockClear();
      const result = await notebooks.update({
        id: notebookId,
        data: { defaultPresentationMode },
        dateConfig: { locale: "en", timeZone: "UTC" },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error);
      expect(result.data.defaultPresentationMode).toBe(defaultPresentationMode);
      expect((await notebooks.get({ id: notebookId }))?.defaultPresentationMode).toBe(defaultPresentationMode);
      const [hint] = await sql<{ payload: unknown }[]>`
        SELECT payload FROM notebooks.workspace_outbox WHERE notebook_id = ${notebookId}::uuid ORDER BY seq DESC LIMIT 1`;
      expect(hint?.payload).toEqual({ v: 1, type: "notebook.updated", notebookId, notebook: {} });
      expect(deliveryWake).toHaveBeenCalledTimes(1);
      await notebooks.update({ id: notebookId, data: { description: "Unrelated change" }, dateConfig: { locale: "en", timeZone: "UTC" } });
      expect((await notebooks.get({ id: notebookId }))?.defaultPresentationMode).toBe(defaultPresentationMode);
    }
  });

  postgresTest("the database rejects unknown presentation modes", async () => {
    const before = await notebooks.get({ id: notebookId });
    const update = async () => {
      await sql`UPDATE notebooks.notebooks SET default_presentation_mode = 'editor' WHERE id = ${notebookId}::uuid`;
    };
    await expect(update()).rejects.toThrow();
    expect((await notebooks.get({ id: notebookId }))?.defaultPresentationMode).toBe(before?.defaultPresentationMode);
  });
});
