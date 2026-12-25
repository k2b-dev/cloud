/**
 * A browser finishes at most 64 KiB of requests for a page that is gone, all of them together, and refuses a request
 * with `keepalive` beyond that. Other parts of the page send small ones too, so the texts of an item stay below.
 */
export const PAST_PAGE_BYTES = 60_000;
let sending = 0;

/**
 * Sends a save that finishes also when its page is gone by then. `send` gets the `init` for the request. A save that
 * does not fit beside the ones still on their way goes out as an ordinary request: it works while the page stays, and
 * the browser may cancel it when the page goes. The text stays in this browser until the answer is here
 * (`ItemDrafts.keep`), so the person still learns of it.
 */
export const sendPastPage = async <Answer>(json: unknown, send: (init: RequestInit) => Promise<Answer>): Promise<Answer> => {
  const bytes = new TextEncoder().encode(JSON.stringify(json)).length;
  if (sending + bytes > PAST_PAGE_BYTES) return send({});
  sending += bytes;
  try {
    return await send({ keepalive: true });
  } finally {
    sending -= bytes;
  }
};
