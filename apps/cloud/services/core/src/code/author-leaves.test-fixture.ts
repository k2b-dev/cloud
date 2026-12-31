import { sql } from "@k2b/cloud";

export type Leaving = "is locked" | "reaches the end date" | "loses access" | "is deleted";
export const LEAVINGS: Leaving[] = ["is locked", "reaches the end date", "loses access", "is deleted"];

let ordinal = 0;
export async function addAuthor(): Promise<string> {
  const [author] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name)
    VALUES(${`author-who-leaves-${++ordinal}`},'local','user','Author') RETURNING id`;
  if (!author) throw new Error("Missing author");
  return author.id;
}
/** This person may edit the Code. */
export async function share(codeId: string, userId: string): Promise<void> {
  await sql`WITH entry AS (INSERT INTO auth.access(user_id,permission) VALUES(${userId}::uuid,'write') RETURNING id)
    INSERT INTO code.shares(code_id,access_id) SELECT ${codeId},id FROM entry`;
}
/** This person also created the Code and switched its version on. The version names its author itself. */
export async function switchedOnBy(code: { codeId: string; versionId: string }, userId: string): Promise<void> {
  await share(code.codeId, userId);
  await sql`UPDATE code.codes SET created_by=${userId}::uuid,activated_by=${userId}::uuid WHERE id=${code.codeId}`;
  await sql`UPDATE auth.mandates SET created_by_user_id=${userId}::uuid WHERE workload_id=${code.versionId}`;
}

export async function leave(how: Leaving, id: string): Promise<void> {
  if (how === "is locked") await sql`UPDATE auth.users SET status='locked' WHERE id=${id}::uuid`;
  if (how === "reaches the end date") await sql`UPDATE auth.users SET account_expires='2000-01-01T00:00:00Z' WHERE id=${id}::uuid`;
  if (how === "loses access") await sql`DELETE FROM auth.access WHERE user_id=${id}::uuid`;
  if (how === "is deleted") await sql`DELETE FROM auth.users WHERE id=${id}::uuid`;
}
