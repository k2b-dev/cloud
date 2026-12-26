import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { migrate } from "../migrate";
import * as authorization from "./command-authorization";
import { executeMutationCommand } from "./command-runtime";
import { executeMaintenanceCommand } from "./maintenance-runtime";

const VALUE = "Geheimnis-Jürgen-größer";

suiteFor("database", "nats")("a Mail command that the database refused", () => {
  const mailboxId = crypto.randomUUID();
  // The logger prints every entry before it stores it.
  const entries: unknown[][] = [];
  const spies: { mockRestore: () => void }[] = [];

  beforeAll(async () => {
    await migrate();
    await sql`INSERT INTO mail.mailboxes (id, short_id, name) VALUES (${mailboxId}::uuid, ${newShortId()}, 'Database failure')`;
    spies.push(
      spyOn(authorization, "commandStillAuthorized").mockImplementation(async () => {
        await sql`SELECT ${VALUE}::text::uuid`;
        return true;
      }),
      ...(["warn", "error"] as const).map((level) => spyOn(console, level).mockImplementation((...entry) => void entries.push(entry))),
    );
  });

  afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
  });

  test.each([
    ["hydrate_missing", (id: string) => executeMaintenanceCommand(id, undefined, { enqueueWork: false })],
    ["create_folder", executeMutationCommand],
  ] as const)("%s keeps its text for the members, and the log names the code without the value", async (kind, execute) => {
    const [command] = await sql<{ id: string }[]>`
      INSERT INTO mail.commands (
        mailbox_id, kind, state, actor_kind, correlation_id, idempotency_key, request_hash, target, payload, access_subject_kind
      )
      VALUES (
        ${mailboxId}::uuid, ${kind}, 'queued', 'system', ${crypto.randomUUID()}, ${`refused-${kind}`}, ${"c".repeat(64)},
        '{}'::jsonb, '{}'::jsonb, 'system'
      )
      RETURNING id
    `;
    expect(await execute(command!.id)).toBe("failed");

    // The command API returns this text as `lastError`.
    const [settled] = await sql<{ last_error_message: string }[]>`
      SELECT last_error_message FROM mail.commands WHERE id = ${command!.id}::uuid
    `;
    expect(settled?.last_error_message).toBe(`invalid input syntax for type uuid: "${VALUE}"`);

    const logs = entries.filter(([, , metadata]) => (metadata as { commandId?: string } | undefined)?.commandId === command!.id);
    expect(logs).toEqual([
      [
        expect.any(String),
        expect.any(String),
        expect.objectContaining({ error: expect.objectContaining({ code: "22P02", message: "invalid_text_representation" }) }),
      ],
    ]);
    expect(JSON.stringify(entries)).not.toContain("Jürgen");
  });
});
