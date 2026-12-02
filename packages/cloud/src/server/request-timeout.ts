import type { Context } from "hono";

/** Idle timeout of every Cloud app server and the gateway: Bun's default, kept explicit. */
export const REQUEST_IDLE_TIMEOUT_SECONDS = 10;
/**
 * Longest a request may stay silent; the gateway waits this long for an app's response headers.
 * Stays below Bun's 255-second limit with headroom for the gateway's coarse upstream timer.
 */
export const REQUEST_IDLE_TIMEOUT_MAX_SECONDS = 240;

/**
 * Restart this request's bounded idle timer while waiting to answer.
 * Raise it before silent work (including GET handlers) exceeds the default 10 seconds;
 * the gateway's longer upstream wait does not extend an app's idle timeout.
 * Zero disables the idle timer for a stream with its own abort deadline; restore it when the stream ends.
 * Bun retains the raised timeout on the keep-alive socket after the response,
 * so restore REQUEST_IDLE_TIMEOUT_SECONDS once the handler starts answering.
 */
export const setRequestTimeout = (c: Context, seconds: number): void => {
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > REQUEST_IDLE_TIMEOUT_MAX_SECONDS)
    throw new RangeError(`Request idle timeout must be an integer between 0 and ${REQUEST_IDLE_TIMEOUT_MAX_SECONDS} seconds`);
  const server: unknown = c.env;
  if (typeof server === "object" && server !== null && "timeout" in server && typeof server.timeout === "function")
    server.timeout(c.req.raw, seconds);
};
