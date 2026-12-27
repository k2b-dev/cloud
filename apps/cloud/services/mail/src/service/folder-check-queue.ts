import { randomUUID } from "node:crypto";
import { redis } from "@k2b/cloud";

// The folders of a remote mailbox that the scheduler found due and its check job has not looked at
// yet. The job queue holds one job per mailbox; which folders it checks stands here, so a folder
// that becomes due while the job runs joins it without another message.
//
// Like the provider lease line this is ephemeral Valkey state. Losing it costs one round: the
// scheduler adds every folder again when it is due the next time. Each mailbox has three keys:
//
// - `due`: the folders in the order they became due, every Inbox first.
// - `taken`: the folder the job works on. A process that stops leaves it here, and the next job of
//   the mailbox starts with it. A folder that becomes due again meanwhile joins `due` as usual.
// - `job`: the id of the job that answers for the folders. A job ends by removing it, in the same
//   step in which it finds nothing left. A folder added before that step keeps the job going, and
//   one added after it gets a new id and thus a new job, so none falls between the two.

const QUEUE_TTL_MS = 10 * 60_000;

const queueKeys = (remoteResourceId: string) =>
  [
    `mail:folder-check:{${remoteResourceId}}:due`,
    `mail:folder-check:{${remoteResourceId}}:taken`,
    `mail:folder-check:{${remoteResourceId}}:job`,
  ] as const;

// KEYS: due, job. ARGV: time to live, new job id, then per folder "1" for an Inbox or "0", and its
// id. A folder that is already due keeps its place. Returns the id of the job that answers for them.
const addScript = `
  local time = redis.call("TIME")
  local at = (tonumber(time[1]) * 1000000) + tonumber(time[2])
  for index = 3, #ARGV, 2 do
    redis.call("ZADD", KEYS[1], "NX", ARGV[index] == "1" and 0 or at + index, ARGV[index + 1])
  end
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  redis.call("SET", KEYS[2], ARGV[2], "NX")
  redis.call("PEXPIRE", KEYS[2], ARGV[1])
  return redis.call("GET", KEYS[2])
`;

// KEYS: due, taken. ARGV: time to live, "1" to take only an Inbox.
const takeScript = `
  local taken = redis.call("GET", KEYS[2])
  if taken then return taken end
  local first = redis.call("ZRANGE", KEYS[1], 0, 0, "WITHSCORES")
  if not first[1] or (ARGV[2] == "1" and tonumber(first[2]) > 0) then return false end
  redis.call("ZREM", KEYS[1], first[1])
  redis.call("SET", KEYS[2], first[1], "PX", ARGV[1])
  return first[1]
`;

// KEYS: taken. ARGV: folder id.
const finishScript = `
  if redis.call("GET", KEYS[1]) == ARGV[1] then redis.call("DEL", KEYS[1]) end
`;

// KEYS: due, taken. Empties both and returns the folders that were in them.
const dropScript = `
  local dropped = redis.call("ZRANGE", KEYS[1], 0, -1)
  local taken = redis.call("GET", KEYS[2])
  if taken then table.insert(dropped, taken) end
  redis.call("DEL", KEYS[1], KEYS[2])
  return dropped
`;

// KEYS: due, taken, job. ARGV: job id. Returns 1 when nothing is left and the job may end.
const closeScript = `
  if redis.call("EXISTS", KEYS[1], KEYS[2]) > 0 then return 0 end
  if redis.call("GET", KEYS[3]) == ARGV[1] then redis.call("DEL", KEYS[3]) end
  return 1
`;

/**
 * Adds folders that are due, in this order after the ones already waiting, an Inbox before all
 * others. Returns the id of the check job that answers for them: submit it under that id, which
 * starts nothing while that job is queued or running.
 */
export const addDueFolders = async (remoteResourceId: string, folders: ReadonlyArray<{ id: string; inbox: boolean }>): Promise<string> => {
  const [due, , job] = queueKeys(remoteResourceId);
  return String(
    await redis.send("EVAL", [
      addScript,
      "2",
      due,
      job,
      String(QUEUE_TTL_MS),
      randomUUID(),
      ...folders.flatMap((folder) => [folder.inbox ? "1" : "0", folder.id]),
    ]),
  );
};

/** Takes the next due folder, or `null` when none is left; only the holder of the provider lease does. */
export const takeDueFolder = async (remoteResourceId: string, options: { inboxOnly?: boolean } = {}): Promise<string | null> => {
  const [due, taken] = queueKeys(remoteResourceId);
  const folderId: unknown = await redis.send("EVAL", [takeScript, "2", due, taken, String(QUEUE_TTL_MS), options.inboxOnly ? "1" : "0"]);
  return typeof folderId === "string" ? folderId : null;
};

/** The taken folder is done: its check ended, or a job of its own goes on with it. */
export const finishDueFolder = async (remoteResourceId: string, folderId: string): Promise<void> => {
  await redis.send("EVAL", [finishScript, "1", queueKeys(remoteResourceId)[1], folderId]);
};

/** Empties the queue, for a mailbox whose mail server does not answer, and returns its folders. */
export const dropDueFolders = async (remoteResourceId: string): Promise<string[]> => {
  const [due, taken] = queueKeys(remoteResourceId);
  const dropped: unknown = await redis.send("EVAL", [dropScript, "2", due, taken]);
  return Array.isArray(dropped) ? [...new Set(dropped.map(String))] : [];
};

/** How many folders still wait for their check; Valkey errors answer 0. */
export const dueFolderCount = async (remoteResourceId: string): Promise<number> =>
  redis
    .send("ZCARD", [queueKeys(remoteResourceId)[0]])
    .then((count) => Number(count) || 0)
    .catch(() => 0);

/** Ends the check job when no folder is left and returns true; false means that it has to go on. */
export const closeFolderCheck = async (remoteResourceId: string, checkId: string): Promise<boolean> =>
  Number(await redis.send("EVAL", [closeScript, "3", ...queueKeys(remoteResourceId), checkId])) === 1;
