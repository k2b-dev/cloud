import { resolveHistoryActors } from "@k2b/cloud/server";
import { toPgUuidArray } from "@k2b/cloud/services";
import type { sql } from "bun";
import { messages } from "./access";

/** A stored person without a type is a user, as in system lines from before service accounts could be members. */
type Stored = { type?: "user" | "service_account"; id: string };

/**
 * The names of those among `stored` that no longer exist. A person is "Former account" wherever Chat names them. A deleted
 * service account keeps the name that Cloud keeps of it, until the person it belonged to is deleted.
 */
export const formerAccounts = async (db: typeof sql, stored: readonly Stored[], locale?: string): Promise<Map<string, string>> => {
  const ids = (type: "user" | "service_account") => [
    ...new Set(stored.filter((one) => (one.type ?? "user") === type).map((one) => one.id)),
  ];
  const absent = async (type: "user" | "service_account") => {
    const wanted = ids(type);
    if (!wanted.length) return [];
    const found = await db<{ id: string }[]>`SELECT id FROM ${type === "user" ? db`auth.users` : db`auth.service_accounts`}
      WHERE id = ANY(${toPgUuidArray(wanted)}::uuid[])`;
    const existing = new Set(found.map((row) => row.id));
    return wanted.filter((id) => !existing.has(id));
  };
  const former = messages({ locale }).formerAccount;
  const people = await absent("user");
  const accounts = await absent("service_account");
  const kept = await resolveHistoryActors(
    accounts.map((id) => ({ account: { kind: "service_account", id } })),
    { locale },
    db,
  );
  return new Map([
    ...people.map((id): [string, string] => [id, former]),
    ...accounts.map((id, index): [string, string] => [id, kept[index]?.account?.name ?? former]),
  ]);
};
