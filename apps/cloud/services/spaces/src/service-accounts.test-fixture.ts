import { sql } from "@k2b/cloud";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { objectServiceAccountsHttp } from "../../../../../scripts/fixtures/object-service-accounts-http";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import spacesApi from "./api";
import { spacesCapabilities } from "./capabilities";
import { app } from "./config";

/** People, programs with a key, and Spaces, asked through the routes that they use. */
export type Level = "read" | "write" | "admin";
export type Ask = (path: string, method?: string, body?: unknown) => Promise<Response>;
export type Person = { id: string; name: string; api: Ask };
export type TestSpace = { id: string; shortId: string; columnId: string; column: string };
export type TestTask = { id: string; shortId: string };

/** Spaces with the routes for service accounts that Cloud adds to it. */
const router = new Hono().route("/", objectServiceAccountsHttp(app.meta, spacesCapabilities)).route("/api/spaces", spacesApi);
/** The routes of the section "Service accounts" of a Space. */
export const accountsAt = (space: Pick<TestSpace, "shortId">) => `/_cloud/service-accounts/space/${space.shortId}`;

const askWith =
  (credential: Record<string, string>): Ask =>
  async (path, method = "GET", body) =>
    router.request(`/api/spaces${path === "/" ? "" : path}`, {
      method,
      headers: {
        ...credential,
        "x-forwarded-for": uniqueCallerAddress(),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
export const withKey = (token: string, headers: Record<string, string> = {}) => askWith({ ...headers, authorization: `Bearer ${token}` });

export const addPerson = async (name: string, admin = false): Promise<Person> => {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, admin)
    VALUES (${id}::uuid, ${`${name.toLowerCase()}-${id}`}, 'local', 'user', ${name}, ${admin})`;
  return { id, name, api: askWith({ cookie: `session_token=${await createTestSession(id)}` }) };
};

export const addSpace = async (
  manager: Person,
  name: string,
  { id, shortId } = { id: crypto.randomUUID() as string, shortId: testShortId() },
): Promise<TestSpace> => {
  await sql`INSERT INTO spaces.spaces (id, short_id, name) VALUES (${id}::uuid, ${shortId}, ${name})`;
  const [entry] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, permission) VALUES (${manager.id}::uuid, 'admin') RETURNING id`;
  await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${id}::uuid, ${entry!.id}::uuid)`;
  const [column] = await sql<{ id: string; short_id: string }[]>`
    INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${testShortId()}, ${id}::uuid, 'Open', 1024) RETURNING id, short_id`;
  return { id, shortId, columnId: column!.id, column: column!.short_id };
};

export const addTask = async (space: TestSpace, title: string): Promise<TestTask> => {
  const [task] = await sql<{ id: string; short_id: string }[]>`
    INSERT INTO spaces.items (short_id, space_id, column_id, title)
    VALUES (${testShortId()}, ${space.id}::uuid, ${space.columnId}::uuid, ${title}) RETURNING id, short_id`;
  return { id: task!.id, shortId: task!.short_id };
};
