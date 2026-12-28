/** Downloads a public file for the scripts of this folder and checks its pinned SHA-256. */

const TRIES = 3;
const sha256 = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/** The answer with its bytes, or why there is none: a timeout or a broken connection. */
const request = async (url: string, timeout: number) => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    return { status: response.status, ok: response.ok, bytes: await response.bytes() };
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

/**
 * Tries again after a timeout, a broken connection, 429 or 5xx, because these often pass by themselves. Any other answer
 * and a wrong hash fail at once.
 */
export const download = async (
  { url, sha256: expected }: { url: string; sha256: string },
  { timeout = 60_000, pause = 2_000 } = {},
): Promise<Uint8Array> => {
  for (let number = 1; ; number++) {
    const answer = await request(url, timeout);
    if (typeof answer !== "string") {
      if (answer.ok && sha256(answer.bytes) === expected) return answer.bytes;
      if (answer.ok) throw new Error(`Integrity failure: ${url} no longer matches the pinned SHA-256.`);
      if (answer.status !== 429 && answer.status < 500) throw new Error(`Download failed: ${url}: ${answer.status}`);
    }
    const failure = `Try ${number} of ${TRIES} failed: ${url}: ${typeof answer === "string" ? answer : answer.status}`;
    if (number === TRIES) throw new Error(failure);
    console.warn(failure);
    await Bun.sleep(pause);
  }
};
