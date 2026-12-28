import { sql } from "@k2b/cloud";
import type { AppMeta } from "@k2b/cloud/contracts";
import {
  authorizedId,
  createPermissionContext,
  hasCredentialScope,
  isAppSessionActor,
  type RequestAuthority,
  userFromActor,
} from "@k2b/cloud/server";
import { toPgUuidArray } from "@k2b/cloud/services";
import { readAuthorityOfPerson } from "@k2b/cloud/services/identity";
import type { Space } from "@/contracts";
import { SPACES_APP_ID, spaceRule } from "../permissions";
import { generate } from "./ical";
import { get as getSpace } from "./spaces";

/**
 * The address under which one person subscribes to the calendar of one Space. It opens without a sign-in, so it is made
 * only when the person asks for it, only that person ever sees it, and every request checks what the person may do now.
 */

/** 24 random bytes as the table writes them. Anything else is no address, and the database is not asked. */
const ADDRESS = /^([0-9a-f]{48})(?:\.ics)?$/;

/**
 * The person whose calendar addresses this request may see and make, or `null`: a service account, an agent and a Code
 * run have no person of their own, a credential that only reads must not learn an address that outlives it, and the
 * session of the mobile app must not hand out access that outlives the phone.
 */
export const addressOwner = (authority: RequestAuthority): string | null => {
  if (isAppSessionActor(authority.actor) || !hasCredentialScope(authority, SPACES_APP_ID, "write", "admin")) return null;
  return userFromActor(authority.actor)?.id ?? null;
};

/** Puts the asker's own addresses on Spaces they may read. Only for an answer that goes to this one person. */
export const withOwnAddresses = async <T extends Pick<Space, "id" | "icalToken">>(
  authority: RequestAuthority,
  spaces: T[],
): Promise<T[]> => {
  const userId = addressOwner(authority);
  if (!userId || spaces.length === 0) return spaces;
  const rows = await sql<{ space_id: string; token: string }[]>`
    SELECT space_id, token FROM spaces.user_ical_tokens
    WHERE user_id = ${userId}::uuid AND space_id = ANY(${toPgUuidArray(spaces.map((space) => space.id))}::uuid[])
  `;
  const tokens = new Map(rows.map((row) => [row.space_id, row.token]));
  return spaces.map((space) => ({ ...space, icalToken: tokens.get(space.id) ?? null }));
};

/** The person's address for the Space, made now if there is none. A second tab that asks too keeps the address in use. */
export const create = async (params: { userId: string; spaceId: string }): Promise<string> => {
  const [row] = await sql<{ token: string }[]>`
    INSERT INTO spaces.user_ical_tokens (user_id, space_id) VALUES (${params.userId}::uuid, ${params.spaceId}::uuid)
    ON CONFLICT (user_id, space_id) DO UPDATE SET user_id = EXCLUDED.user_id
    RETURNING token
  `;
  if (!row) throw new Error("The calendar address was not stored");
  return row.token;
};

/** A new address for the person and the Space. The one before stops with this statement. */
export const renew = async (params: { userId: string; spaceId: string }): Promise<string> => {
  const [row] = await sql<{ token: string }[]>`
    INSERT INTO spaces.user_ical_tokens (user_id, space_id) VALUES (${params.userId}::uuid, ${params.spaceId}::uuid)
    ON CONFLICT (user_id, space_id) DO UPDATE SET token = encode(gen_random_bytes(24), 'hex'), created_at = now()
    RETURNING token
  `;
  if (!row) throw new Error("The calendar address was not stored");
  return row.token;
};

/** `attachment` with the Space's name, whatever characters it holds: plain ASCII for old programs, the exact name beside it. */
const attachment = (fileName: string): string => {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const exact = encodeURIComponent(fileName.toWellFormed()).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${exact}`;
};

/**
 * The calendar behind an address, or `null` when it opens nothing: an unknown or renewed address, an account that may
 * not use Spaces now, or a person who cannot read the Space now. The caller answers all of these alike.
 */
export const open = async (params: {
  /** This application, whose access rule the person has to meet. */
  app: Pick<AppMeta, "id" | "access">;
  filename: string;
  baseUrl: () => Promise<string>;
  signal?: AbortSignal;
}): Promise<{ content: string; disposition: string } | null> => {
  const token = ADDRESS.exec(params.filename)?.[1];
  if (!token) return null;
  const [address] = await sql<{ user_id: string; space_id: string }[]>`
    SELECT user_id, space_id FROM spaces.user_ical_tokens WHERE token = ${token}
  `;
  if (!address) return null;
  const authority = await readAuthorityOfPerson(address.user_id, params.app, { signal: params.signal });
  if (!authority) return null;
  const access = await createPermissionContext(authority, { signal: params.signal }).require(spaceRule, address.space_id, "read");
  if (!access.ok) return null;
  const spaceId = authorizedId(access.data, spaceRule, "read");
  const space = await getSpace({ id: spaceId });
  if (!space) return null;
  return { content: await generate({ spaceId, baseUrl: await params.baseUrl() }), disposition: attachment(`${space.name}.ics`) };
};
