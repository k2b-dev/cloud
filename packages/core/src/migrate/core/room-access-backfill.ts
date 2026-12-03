import type { TransactionSQL } from "bun";

/** Caller owns the table lock and rolls back the transaction on failure. Backfills change no grants. */
export const withoutRoomAccessBackfillEvents = async (
  tx: TransactionSQL,
  table: "auth.users" | "auth.groups",
  backfill: () => Promise<unknown>,
): Promise<void> => {
  const trigger = table === "auth.groups" ? "room_access_changed" : "room_account_changed";
  const [stored] = await tx<{ tgenabled: string }[]>`SELECT tgenabled FROM pg_trigger
    WHERE tgrelid = ${table}::regclass AND tgname = ${trigger} AND NOT tgisinternal`;
  if (!stored || stored.tgenabled === "D") {
    await backfill();
    return;
  }
  await tx.unsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`).simple();
  await backfill();
  const mode = stored.tgenabled === "A" ? "ALWAYS " : stored.tgenabled === "R" ? "REPLICA " : "";
  await tx.unsafe(`ALTER TABLE ${table} ENABLE ${mode}TRIGGER ${trigger}`).simple();
};
