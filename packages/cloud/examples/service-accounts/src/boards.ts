import {
  defineCapabilities,
  ensureManagedServiceAccount,
  type ObjectServiceAccountLevel,
  type ObjectServiceAccountsDeclaration,
  resourceEnded,
  sql,
} from "@k2b/cloud";
import {
  type AccessSubject,
  buildAccessPrincipalCondition,
  createAccess,
  deleteAccess,
  err,
  fail,
  getEffectivePermission,
  ok,
  type PermissionLevel,
  type Result,
  updateAccess,
} from "@k2b/cloud/server";
import type { TransactionSQL } from "bun";
import { APP_ID } from "./config";

export type Board = { id: string; title: string; notice: string; writtenBy: string };

/** One table of objects and one of grants. Who may do what stands in `auth.access`, for people and for accounts alike. */
export const setupBoards = async () => {
  await sql`CREATE SCHEMA IF NOT EXISTS notice_boards`;
  await sql`CREATE TABLE IF NOT EXISTS notice_boards.boards (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL, notice text NOT NULL, written_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now())`;
  await sql`CREATE TABLE IF NOT EXISTS notice_boards.board_access (
    board_id uuid NOT NULL REFERENCES notice_boards.boards(id) ON DELETE CASCADE,
    access_id uuid PRIMARY KEY REFERENCES auth.access(id) ON DELETE CASCADE)`;
  await sql`CREATE INDEX IF NOT EXISTS board_access_board ON notice_boards.board_access (board_id)`;
};

const boardRef = (id: string) => ({ type: `${APP_ID}.board`, id });

const levelAt = async (id: string, subject: AccessSubject, db: typeof sql | TransactionSQL = sql): Promise<PermissionLevel> => {
  const entries = await db<{ access_id: string }[]>`SELECT access_id FROM notice_boards.board_access WHERE board_id = ${id}::uuid`;
  return getEffectivePermission({ accessIds: entries.map((entry) => entry.access_id), subject }, db);
};
const accountEntry = async (tx: TransactionSQL, id: string, serviceAccountId: string) => {
  const [entry] = await tx<{ id: string }[]>`
    SELECT a.id FROM notice_boards.board_access b JOIN auth.access a ON a.id = b.access_id
    WHERE b.board_id = ${id}::uuid AND a.service_account_id = ${serviceAccountId}::uuid`;
  return entry ?? null;
};

/** All that the app says about service accounts. Cloud adds the routes, the accounts, the keys and the section. */
const boardAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["read", "write", "admin"],
  authorize: async (tx, { id }, { authority }) => {
    // The id comes from a request and can be any text, so it is compared as text.
    const [board] = await tx<{ id: string }[]>`SELECT id FROM notice_boards.boards WHERE id::text = ${id} FOR UPDATE`;
    return ok(board ? { id: board.id, level: await levelAt(board.id, authority.accessSubject, tx) } : null);
  },
  grants: {
    read: (tx, { id }, serviceAccountIds) =>
      tx<{ serviceAccountId: string; level: ObjectServiceAccountLevel }[]>`
        SELECT a.service_account_id AS "serviceAccountId", a.permission AS level
        FROM notice_boards.board_access b JOIN auth.access a ON a.id = b.access_id
        WHERE b.board_id = ${id}::uuid AND a.service_account_id IN ${tx(serviceAccountIds)} AND a.permission <> 'none'`,
    write: async (tx, { id, ref }, { serviceAccountId, level }) => {
      const entry = await accountEntry(tx, id, serviceAccountId);
      if (entry) return updateAccess({ id: entry.id, permission: level, object: ref }, tx);
      return addGrant(tx, id, { type: "service_account", serviceAccountId }, level);
    },
    remove: async (tx, { id }, serviceAccountId) => {
      const entry = await accountEntry(tx, id, serviceAccountId);
      return entry ? deleteAccess({ id: entry.id }, tx) : ok();
    },
  },
};
const addGrant = async (
  tx: TransactionSQL,
  id: string,
  principal: { type: "user"; userId: string } | { type: "service_account"; serviceAccountId: string },
  permission: ObjectServiceAccountLevel,
) => {
  const created = await createAccess({ principal, permission, object: boardRef(id) }, tx);
  if (created.ok) await tx`INSERT INTO notice_boards.board_access (board_id, access_id) VALUES (${id}::uuid, ${created.data.id}::uuid)`;
  return created;
};

export const capabilities = defineCapabilities({
  protocolVersion: 2,
  types: {
    board: { title: "Notice board", description: "A board with one notice.", serviceAccounts: boardAccounts },
  },
});

/** Ends the transaction with everything that it wrote. */
class Refused extends Error {
  constructor(readonly refusal: Result<never>) {
    super("The board was not created");
  }
}
const orRefuse = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Refused(result);
  return result.data;
};

/**
 * Whoever creates a board manages it. The app keeps one account of its own at every board, which writes the first notice.
 * It has no API key, nobody can change it, and it ends with the board.
 */
export const createBoard = async (title: string, userId: string): Promise<Result<Board>> => {
  try {
    return await sql.begin(async (tx) => {
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO notice_boards.boards (title, notice, written_by) VALUES (${title}, '', '') RETURNING id`;
      if (!row) return fail(err.internal("The board was not created"));
      const { id } = row;
      orRefuse(await addGrant(tx, id, { type: "user", userId }, "admin"));
      const helper = orRefuse(
        await ensureManagedServiceAccount(
          { owner: boardRef(id), for: { type: `${APP_ID}.greeting`, id }, name: "Board helper" },
          { db: tx },
        ),
      );
      orRefuse(await addGrant(tx, id, { type: "service_account", serviceAccountId: helper.id }, "write"));
      return ok(await writeNotice(tx, id, "Welcome! Write the first notice here.", helper.name));
    });
  } catch (error) {
    if (error instanceof Refused) return error.refusal;
    throw error;
  }
};
const writeNotice = async (tx: TransactionSQL, id: string, notice: string, writtenBy: string): Promise<Board> => {
  const [board] = await tx<Board[]>`UPDATE notice_boards.boards SET notice = ${notice}, written_by = ${writtenBy}
    WHERE id = ${id}::uuid RETURNING id, title, notice, written_by AS "writtenBy"`;
  if (!board) throw new Error("The board is locked by this transaction, so it cannot be gone");
  return board;
};

/** The boards that this person or account can see, newest first. */
export const listBoards = (subject: AccessSubject) => sql<{ id: string; title: string }[]>`
  SELECT board.id, board.title FROM notice_boards.boards board WHERE EXISTS (
    SELECT 1 FROM notice_boards.board_access b JOIN auth.access a ON a.id = b.access_id
    WHERE b.board_id = board.id AND a.permission <> 'none' AND ${buildAccessPrincipalCondition({
      subject,
      columns: {
        userId: sql`a.user_id`,
        groupId: sql`a.group_id`,
        serviceAccountId: sql`a.service_account_id`,
        authenticatedOnly: sql`a.authenticated_only`,
        basisId: sql`a.basis_id`,
        basisInherited: sql`a.basis_inherited`,
        resourceAccessIds: sql`ARRAY(SELECT access_id FROM notice_boards.board_access WHERE board_id = board.id)`,
      },
    })})
  ORDER BY board.created_at DESC, board.id LIMIT 100`;

/** Somebody without access gets the same answer as for a board that does not exist. */
const boardNotFound = () => fail(err.notFound("Board"));

export const readBoard = async (id: string, subject: AccessSubject): Promise<Result<Board & { level: ObjectServiceAccountLevel }>> => {
  const level = await levelAt(id, subject);
  if (level === "none") return boardNotFound();
  const [board] = await sql<Board[]>`
    SELECT id, title, notice, written_by AS "writtenBy" FROM notice_boards.boards WHERE id = ${id}::uuid`;
  return board ? ok({ ...board, level }) : boardNotFound();
};

/** Locks the board and runs `change` if the subject has one of these levels at it. */
const changeBoard = <T>(
  id: string,
  subject: AccessSubject,
  levels: readonly PermissionLevel[],
  change: (tx: TransactionSQL) => Promise<Result<T>>,
): Promise<Result<T>> =>
  sql.begin(async (tx) => {
    const [board] = await tx<{ id: string }[]>`SELECT id FROM notice_boards.boards WHERE id = ${id}::uuid FOR UPDATE`;
    const level = board ? await levelAt(id, subject, tx) : "none";
    if (level === "none") return boardNotFound();
    return levels.includes(level) ? change(tx) : fail(err.forbidden("Your access to this board does not allow it"));
  });

export const changeNotice = (id: string, subject: AccessSubject, notice: string, writtenBy: string) =>
  changeBoard(id, subject, ["write", "admin"], async (tx) => ok(await writeNotice(tx, id, notice, writtenBy)));

/** Every service account of the board ends in the same transaction, with its key and all its access. */
export const deleteBoard = (id: string, subject: AccessSubject) =>
  changeBoard(id, subject, ["admin"], async (tx) => {
    await resourceEnded(tx, boardRef(id));
    await tx`DELETE FROM notice_boards.boards WHERE id = ${id}::uuid`;
    return ok({ deleted: true });
  });
