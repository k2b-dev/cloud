import type { BrowserContext, Locator, Page } from "playwright";

// Bun's WebSocket takes request headers; the DOM types of the smokes only know the browser's.
const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;

type PublicOrigin = {
  /** Where the smoke reaches the stack. */
  baseUrl: string;
  /** The public origin the stack is configured with (`APP_URL`). */
  appOrigin: string;
  sessionToken: string;
};

/** 1004 to 1006 and 1015 only report how a socket ended; neither side may send them. */
const closing = (code: number | undefined, reason: string | undefined) =>
  code === undefined || [1004, 1005, 1006, 1015].includes(code) ? {} : { code, reason };

/**
 * Live sockets and cookie-authenticated mutations must come from the public origin. Nightly reaches its stack on
 * another address, and a browser keeps its real Origin even when a test sets one. So there the smoke relays the page's
 * sockets and sends its mutations itself with the public origin; what the page sends and receives passes unchanged.
 */
export const relayPublicOrigin = async (context: BrowserContext, { baseUrl, appOrigin, sessionToken }: PublicOrigin) => {
  const base = new URL(baseUrl);
  if (appOrigin === base.origin) return;
  // Reads and other hosts pass unchanged.
  await context.route(
    (url) => url.origin === base.origin,
    async (route) => {
      const request = route.request();
      if (["GET", "HEAD", "OPTIONS"].includes(request.method())) return route.fallback();
      try {
        const response = await route.fetch({ headers: { ...(await request.allHeaders()), origin: appOrigin }, maxRedirects: 0 });
        await route.fulfill({ response });
      } catch {
        // A page that closes drops what it still sends, and Playwright's error would print the session cookie.
        await route.abort().catch(() => undefined);
      }
    },
  );
  await context.routeWebSocket(
    (url) => url.host === base.host,
    (route) => {
      const upstream = new BunWebSocket(route.url(), { headers: { Origin: appOrigin, Cookie: `session_token=${sessionToken}` } });
      upstream.binaryType = "arraybuffer";
      const waiting: (string | Uint8Array<ArrayBuffer>)[] = [];
      upstream.onopen = () => {
        for (const message of waiting.splice(0)) upstream.send(message);
      };
      upstream.onmessage = (event) => route.send(typeof event.data === "string" ? event.data : Buffer.from(event.data));
      upstream.onclose = (event) => route.close(closing(event.code, event.reason));
      route.onMessage((data) => {
        const message = typeof data === "string" ? data : new Uint8Array(data);
        if (upstream.readyState === WebSocket.OPEN) upstream.send(message);
        else waiting.push(message);
      });
      route.onClose((code, reason) => {
        const close = closing(code, reason);
        upstream.close(close.code, close.reason);
      });
    },
  );
};

/** A click before the page's modules run does nothing, so press again until the result shows. */
export const pressUntil = async (control: Locator, result: Locator, timeout: number) => {
  await control.waitFor();
  const deadline = Date.now() + timeout;
  while (!(await result.isVisible())) {
    if (Date.now() > deadline) throw new Error(`pressing ${control} did not show ${result}`);
    await control.click({ timeout: 1_000 }).catch(() => undefined);
    await result.waitFor({ timeout: 1_000 }).catch(() => undefined);
  }
};

/** What the page shows, for the log of a failed step: the stack is gone when someone reads it. */
export const pageState = async (page: Page) => {
  const content = await page
    .locator("body")
    .ariaSnapshot({ timeout: 5_000 })
    .catch((error: Error) => `no snapshot: ${error.message}`);
  return `${page.url()}\n${content.slice(0, 12_000)}`;
};
