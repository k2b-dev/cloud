import { redis } from "@k2b/cloud";

// The folders of a remote mailbox that the scheduler found due and its check job has not looked at
// yet. The job queue holds one job per mailbox; which folders it checks stands here, so a folder
// that becomes due while the job runs joins it without another message.
//
// Like the provider lease line this is ephemeral Valkey state. Losing it costs one round: the
// scheduler adds every folder again when it is due the next time. Each mailbox has three keys:
//
// - `due`: the folders with the time they became due, in the order the scheduler gave them, which
//   puts the Inbox first.
// - `taken`: the folder the job works on. A process that stops leaves it here, and the next job of
//   the mailbox starts with it. A folder that becomes due again meanwhile joins `due` as usual.
// - `job`: the id of the job that answers for the folders, and whether that job ended. A job ends in
//   the same step in which it finds nothing left. A folder added before that step keeps the job
//   going, and one added after it gets the other id and thus a new job, so none falls between the two.
//
// There are two ids, taken in turn, because the id is part of the job's key: the broker holds the
// key of a job for a moment after its last look, so the next job needs another one, and it keeps an
// entry for every key it has ever seen, so a new id each time would fill it up. When a job has
// still not ended at the broker once the one after it has, such as after a crash, the next job
// joins it, and the folders wait until it runs again or for the scheduler's next round.
//
// A check that waits always has a job in the queue that comes by itself after a few seconds. What it
// waits for may start another job sooner, and is never the only thing that does: the process that
// would give the sign may have ended. `job` therefore also names the wait (`waits`). Both jobs carry
// its id, the one that runs first takes the check over, and the other finds another id and ends. A
// check that waits inside its job keeps saying that it is alive (`alive`), and until it stops
// saying so, the job in the queue goes on only when it has a place in another process.

const QUEUE_TTL_MS = 10 * 60_000;

const queueKeys = (remoteResourceId: string) =>
  [
    `mail:folder-check:{${remoteResourceId}}:due`,
    `mail:folder-check:{${remoteResourceId}}:taken`,
    `mail:folder-check:{${remoteResourceId}}:job`,
  ] as const;

// KEYS: due, job. ARGV: time to live, then the folder ids. A folder that is already due keeps its
// place. Returns the id of the job that answers for them.
const addScript = `
  local time = redis.call("TIME")
  local at = (tonumber(time[1]) * 1000000) + tonumber(time[2])
  for index = 2, #ARGV do
    redis.call("ZADD", KEYS[1], "NX", at + index, ARGV[index])
  end
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  local job = redis.call("HGET", KEYS[2], "id")
  if not job or redis.call("HGET", KEYS[2], "ended") == "1" then
    job = job == "a" and "b" or "a"
    redis.call("HSET", KEYS[2], "id", job, "ended", "0")
  end
  redis.call("PEXPIRE", KEYS[2], ARGV[1])
  return job
`;

// KEYS: due, taken. ARGV: time to live.
const takeScript = `
  local taken = redis.call("GET", KEYS[2])
  if taken then return taken end
  local first = redis.call("ZRANGE", KEYS[1], 0, 0)
  if not first[1] then return false end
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
  if redis.call("HGET", KEYS[3], "id") == ARGV[1] then redis.call("HSET", KEYS[3], "ended", "1") end
  return 1
`;

// KEYS: job. ARGV: id of the wait, how long the check counts as alive, "1" for a new wait. A check
// that another job took over does not renew its wait. Returns whether the wait is this check's.
const waitScript = `
  if ARGV[3] ~= "1" and redis.call("HGET", KEYS[1], "waits") ~= ARGV[1] then return 0 end
  local time = redis.call("TIME")
  local now = (tonumber(time[1]) * 1000) + math.floor(tonumber(time[2]) / 1000)
  redis.call("HSET", KEYS[1], "waits", ARGV[1], "alive", now + tonumber(ARGV[2]))
  return 1
`;

// KEYS: job. ARGV: id of the wait a job was queued for, or empty for a job that the scheduler
// queued; "1" to go on although the check waits inside a job that is alive. Returns 1 when the caller
// goes on with the check, 0 when another job does, and 2 when the check waits inside such a job.
const claimScript = `
  local waits = redis.call("HGET", KEYS[1], "waits")
  if waits and ARGV[1] ~= "" and waits ~= ARGV[1] then return 0 end
  if waits and waits ~= "" and ARGV[2] ~= "1" then
    local time = redis.call("TIME")
    local now = (tonumber(time[1]) * 1000) + math.floor(tonumber(time[2]) / 1000)
    if tonumber(redis.call("HGET", KEYS[1], "alive") or 0) > now then return 2 end
  end
  if waits then redis.call("HSET", KEYS[1], "waits", "", "alive", 0) end
  return 1
`;

/**
 * Notes that the check waits, under an id that its jobs in the queue carry. `aliveForMs` is set by a
 * check that waits inside its job, and `renew` says that it still does; false means that another job
 * took the check over.
 */
export const noteFolderCheckWait = async (
  remoteResourceId: string,
  waitId: string,
  options: { aliveForMs?: number; renew?: boolean } = {},
): Promise<boolean> =>
  Number(
    await redis.send("EVAL", [
      waitScript,
      "1",
      queueKeys(remoteResourceId)[2],
      waitId,
      String(options.aliveForMs ?? 0),
      options.renew ? "0" : "1",
    ]),
  ) === 1;

/**
 * Asks to go on with the check: "mine", "taken" when another job goes on or went on with it, or
 * "waiting" when it waits inside a job that is alive. With `inside` that does not matter: the check
 * itself goes on, or a job that has what it waits for.
 */
export const claimFolderCheck = async (
  remoteResourceId: string,
  waitId: string | undefined,
  options: { inside?: boolean } = {},
): Promise<"mine" | "taken" | "waiting"> => {
  const reply = Number(
    await redis.send("EVAL", [claimScript, "1", queueKeys(remoteResourceId)[2], waitId ?? "", options.inside ? "1" : "0"]),
  );
  return reply === 1 ? "mine" : reply === 2 ? "waiting" : "taken";
};

/**
 * Adds folders that are due, in this order after the ones already waiting. Returns the id of the
 * check job that answers for them: submit it under that id, which starts nothing while that job is
 * queued or running.
 */
export const addDueFolders = async (remoteResourceId: string, folderIds: readonly string[]): Promise<string> => {
  const [due, , job] = queueKeys(remoteResourceId);
  return String(await redis.send("EVAL", [addScript, "2", due, job, String(QUEUE_TTL_MS), ...folderIds]));
};

/** Takes the next due folder, or `null` when none is left; only the holder of the provider lease does. */
export const takeDueFolder = async (remoteResourceId: string): Promise<string | null> => {
  const [due, taken] = queueKeys(remoteResourceId);
  const folderId: unknown = await redis.send("EVAL", [takeScript, "2", due, taken, String(QUEUE_TTL_MS)]);
  return typeof folderId === "string" ? folderId : null;
};

/** Since when the next folder is due, in milliseconds of Valkey's time, or `null` when none waits. */
export const nextFolderDueSince = async (remoteResourceId: string): Promise<number | null> => {
  const first: unknown = await redis.send("ZRANGE", [queueKeys(remoteResourceId)[0], "0", "0", "WITHSCORES"]);
  // Valkey answers with a flat list, or with pairs on a RESP3 connection.
  const score = Array.isArray(first) ? first.flat()[1] : undefined;
  return score === undefined ? null : Math.floor(Number(score) / 1_000);
};

/** The check of the taken folder ended. */
export const finishDueFolder = async (remoteResourceId: string, folderId: string): Promise<void> => {
  await redis.send("EVAL", [finishScript, "1", queueKeys(remoteResourceId)[1], folderId]);
};

/**
 * The folder's own job looks at it now, under the provider lease, so the check does not ask the mail
 * server for it again. A folder that becomes due after this is checked as usual.
 */
export const dropDueFolder = async (remoteResourceId: string, folderId: string): Promise<void> => {
  await redis.send("ZREM", [queueKeys(remoteResourceId)[0], folderId]);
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
