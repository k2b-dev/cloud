import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { TrieRouter } from "hono/router/trie-router";
import type { WSEvents } from "hono/ws";
import { userFromActor } from "../../_internal/acting-user";
import { startPageResourceAccess } from "../../_internal/app-access-resources";
import { getApp } from "../../_internal/registry";
import type { AppMeta } from "../../contracts/app";
import { AppAccessUnavailableError, appAccessAuthority, canUseApp } from "../../services/app-access";
import { recordAppAccessDenied } from "../../services/app-access-metrics";
import { createLoginRedirectUrl } from "../../shared/redirect";
import { signedInScopes } from "../credential-scope";
import { type AuthContext, auth, loadAuthenticatedActor, type RequestAuthority } from "./auth";

type AccessApp = Pick<AppMeta, "id" | "access"> & { name?: string };
export const APP_ACCESS_RECHECK_MS = 50_000;
export const APP_ACCESS_CHECK_TIMEOUT_MS = 10_000;
const connections = new Set<() => void>();
let stopped = false;
/** app.start() accepts sockets and SSE again after an application stopped in this process. */
export const acceptAppAccessConnections = (): void => {
  stopped = false;
};
/** app.start() closes sockets and SSE before it waits for HTTP, whose drain waits for every open connection. */
export const stopAppAccessConnections = (): void => {
  stopped = true;
  for (const close of [...connections]) close();
};
/** A connection whose handshake ends only after the stop closes at once. */
const closeOnStop = (close: () => void): void => {
  if (stopped) close();
  else connections.add(close);
};

export const appAccessDeniedBody = (app: AccessApp) => ({
  code: "app_access_denied" as const,
  app: app.id,
  message: `You cannot use ${app.name ?? app.id}. ${app.access?.kind === "grants" ? "Ask someone who manages access to this app." : app.access?.kind === "resources" ? "Ask someone who manages resource permissions in this app." : "Ask your Cloud administrator about access."}`,
});

export class AppAccessDeniedError extends Error {
  readonly code = "app_access_denied";
  constructor(readonly app: AccessApp) {
    super(appAccessDeniedBody(app).message);
  }
}

/** Public paths bypass this gate only; the route still owns its authentication. */
export const appPublicRouteMatcher = (app: AccessApp): ((path: string) => boolean) => {
  const router = new TrieRouter<boolean>();
  for (const path of app.access?.publicRoutes ?? []) router.add("ALL", path, true);
  return (path) => router.match("ALL", path)[0].length > 0;
};

/** The limit of a credential as text. A key without scopes differs from one with an empty list, which allows nothing. */
const scopeKey = (authority: RequestAuthority): string => {
  const scopes = signedInScopes(authority);
  return JSON.stringify(scopes && [...new Set(scopes)].sort());
};

/** Resolve afresh rather than reuse the original Context's authentication cache. */
export const appAccessRevalidator = (c: Context<AuthContext>, app: AccessApp, deadline?: CredentialDeadline): (() => Promise<boolean>) => {
  const revalidate = appAccessRevalidation(c, app, deadline);
  return async () => (await revalidate()) === "allowed";
};

/** `signed_out`: the credential no longer authenticates as the same principal; `no_access`: it does, without the app. */
export type AppAccessRevalidation = "allowed" | "no_access" | "signed_out";

export const appAccessRevalidation = (
  c: Context<AuthContext>,
  app: AccessApp,
  deadline?: CredentialDeadline,
): (() => Promise<AppAccessRevalidation>) => {
  const original = appAccessAuthority(c);
  const sessionToken = c.get("sessionToken");
  const sessionKind = c.get("sessionKind");
  const samePrincipal = (current: RequestAuthority): boolean => {
    if (!original || current.accessSubject.type !== original.accessSubject.type) return false;
    if (
      current.accessSubject.type === "user" &&
      original.accessSubject.type === "user" &&
      current.accessSubject.userId !== original.accessSubject.userId
    )
      return false;
    if (
      current.accessSubject.type === "service_account" &&
      original.accessSubject.type === "service_account" &&
      current.accessSubject.serviceAccountId !== original.accessSubject.serviceAccountId
    )
      return false;
    if (current.credentialKind !== original.credentialKind || current.actor.kind !== original.actor.kind) return false;
    if (current.actor.kind === "user" && original.actor.kind === "user") return current.actor.user.id === original.actor.user.id;
    return (
      current.actor.kind === "service_account" &&
      original.actor.kind === "service_account" &&
      current.actor.serviceAccount.id === original.actor.serviceAccount.id &&
      // The person who owns the account signed out everywhere.
      current.actor.serviceAccount.ownerPerson?.epoch === original.actor.serviceAccount.ownerPerson?.epoch &&
      current.actor.credentialId === original.actor.credentialId
    );
  };
  return async () => {
    if (!original || original.credentialKind === "invocation") return "no_access";
    let allowed = false;
    const probe = new Hono<AuthContext>()
      .onError((error) => {
        throw error;
      })
      .use(auth.requireRole("*"))
      .all("*", async (fresh) => {
        const authority = appAccessAuthority(fresh);
        if (!authority || !samePrincipal(authority)) return fresh.body(null, 401);
        if (
          original.credentialKind === "session" &&
          (fresh.get("sessionToken") !== sessionToken || fresh.get("sessionKind") !== sessionKind)
        )
          return fresh.body(null, 401);
        // A stream retains its initial domain context. Reconnect on changed scopes so
        // neither a narrowed key nor an empty-scope personal key keeps stale authority.
        if (scopeKey(authority) !== scopeKey(original)) return fresh.body(null, 401);
        deadline?.renew(credentialExpiresAt(fresh));
        allowed = await canUseApp(authority, app);
        return fresh.body(null, 204);
      });
    const response = await probe.fetch(new Request(c.req.url, { headers: c.req.raw.headers }));
    if (response.status !== 204) return "signed_out";
    return allowed ? "allowed" : "no_access";
  };
};

type WatchOptions = {
  check: () => Promise<boolean>;
  denied: () => void;
  subscribe: (changed: () => void) => () => void;
  intervalMs?: number | false;
  checkInitially?: boolean;
  timeoutMs?: number;
};

/** One check in flight, coalesced invalidations, and a deadline that fails closed. */
export const watchAppAccess = (options: WatchOptions): (() => void) => {
  let stopped = false;
  let checking = false;
  let again = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe = () => {};
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    clearTimeout(deadline);
    unsubscribe();
  };
  const deny = () => {
    if (stopped) return;
    stop();
    options.denied();
  };
  const check = async () => {
    if (stopped) return;
    if (checking) {
      again = true;
      return;
    }
    checking = true;
    deadline = setTimeout(deny, options.timeoutMs ?? APP_ACCESS_CHECK_TIMEOUT_MS);
    try {
      if (!(await options.check())) deny();
    } catch {
      deny();
    } finally {
      clearTimeout(deadline);
      checking = false;
      if (again && !stopped) {
        again = false;
        void check();
      }
    }
  };
  // runtime-timer: refreshes the app access decision that request handling reads.
  const timer = options.intervalMs === false ? undefined : setInterval(() => void check(), options.intervalMs ?? APP_ACCESS_RECHECK_MS);
  timer?.unref?.();
  unsubscribe = options.subscribe(() => void check());
  // Close the race between the handshake's check and subscribing to changes.
  if (options.checkInitially !== false) void check();
  return stop;
};

const subscribeApp = async (
  appId: string,
  subject?: import("../../events/app-access").IdentityAccessSubject,
): Promise<(changed: () => void) => () => void> => {
  const { subscribeAppAccessChanged } = await import("../../events/app-access");
  return (changed) => subscribeAppAccessChanged(appId, changed, subject);
};

/** Used by shared live updates and custom sockets; close always releases the watcher. */
/** A known credential deadline is enforced locally even while Core cannot publish. */
export const watchCredentialExpiry = (expiresAt: number, expired: () => void): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const arm = () => {
    if (stopped) return;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      expired();
      return;
    }
    // runtime-timer: enforces the expiry of a credential an open request or socket holds.
    timer = setTimeout(arm, Math.min(remaining, 2_147_483_647));
    timer.unref?.();
  };
  arm();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
};
/** Earliest known account or credential deadline; enforced locally without SQL. */
export const credentialExpiresAt = <Env extends AuthContext>(c: Context<Env>): number | undefined => {
  const proof = c.get("credentialProof");
  const actor = c.get("actor");
  const deadlines = [
    proof?.kind === "session" ? proof.expiresAt : undefined,
    actor?.kind === "service_account" ? actor.credentialExpiresAt : undefined,
    actor?.kind === "service_account" ? actor.serviceAccount.ownerPerson?.expiresAt : undefined,
    userFromActor(actor)?.accountExpires,
  ]
    .filter((value): value is string => typeof value === "string")
    .map(Date.parse)
    .concat(proof?.kind === "oauth" && typeof proof.payload.exp === "number" ? [proof.payload.exp * 1_000] : [])
    .filter(Number.isFinite);
  return deadlines.length ? Math.min(...deadlines) : undefined;
};
/** The deadline of one open connection. */
export type CredentialDeadline = {
  /** Every later check of the sign-in passes what it read, because the date of a person can move meanwhile. */
  renew(expiresAt: number | undefined): void;
  /** Calls `expired` once, at the current deadline. The returned function ends the watch. */
  watch(expired: () => void): () => void;
};
export const credentialDeadline = (c: Context<AuthContext>): CredentialDeadline => {
  let expiresAt = credentialExpiresAt(c);
  let onExpired: (() => void) | undefined;
  let stopTimer = () => {};
  const arm = () => {
    stopTimer();
    stopTimer = () => {};
    if (!onExpired || expiresAt === undefined) return;
    stopTimer = watchCredentialExpiry(expiresAt, () => {
      const expired = onExpired;
      onExpired = undefined;
      expired?.();
    });
  };
  return {
    renew: (current) => {
      if (current === expiresAt) return;
      expiresAt = current;
      arm();
    },
    watch: (expired) => {
      onExpired = expired;
      arm();
      return () => {
        onExpired = undefined;
        stopTimer();
      };
    },
  };
};
const identitySubject = (c: Context<AuthContext>) => {
  const proof = c.get("credentialProof");
  const actor = c.get("actor");
  return {
    userId: userFromActor(actor)?.id,
    serviceAccountId: actor?.kind === "service_account" ? actor.serviceAccount.id : undefined,
    sid: proof?.kind === "session" ? proof.sid : undefined,
  };
};
/** A socket without app access checks still closes when the application stops. */
const unguardedSocket = (events: WSEvents): WSEvents => {
  let shutdown = () => {};
  return {
    ...events,
    onOpen: (event, ws) => {
      shutdown = () => {
        connections.delete(shutdown);
        ws.close(1012, "server_restarting");
      };
      closeOnStop(shutdown);
      if (!stopped) return events.onOpen?.(event, ws);
    },
    onClose: (event, ws) => {
      connections.delete(shutdown);
      return events.onClose?.(event, ws);
    },
  };
};
export const guardAppAccessSocket = async (
  c: Context<AuthContext>,
  appId: string,
  events: WSEvents,
  _options: {
    /** @deprecated Kept for compatibility; no effect. All protected connections revalidate on events and periodically. */
    eventOnly?: boolean;
  } = {},
): Promise<WSEvents> => {
  let app: AccessApp | null;
  try {
    app = await getApp(appId);
  } catch {
    app = null;
  }
  if (app && (!app.access || appPublicRouteMatcher(app)(c.req.path))) return unguardedSocket(events);
  const authority = appAccessAuthority(c);
  if (!app || !(await canUseApp(authority, app))) {
    if (app) recordAppAccessDenied(app.id);
    return { onOpen: (_event, ws) => ws.close(1008, "app_access_denied") };
  }
  const deadline = credentialDeadline(c);
  const revalidate = appAccessRevalidation(c, app, deadline);
  // The last check's answer picks the close reason: an ended sign-in leads to sign-in, lost access to the app's notice.
  let signedOut = false;
  const check = async () => {
    const result = await revalidate();
    signedOut = result === "signed_out";
    return result === "allowed";
  };
  const subscribe = await subscribeApp(appId, identitySubject(c));
  let stop: (() => void) | undefined;
  let stopExpiry = () => {};
  let denied = false;
  let shutdown = () => {};
  return {
    ...events,
    onOpen: (event, ws) => {
      shutdown = () => {
        stop?.();
        stopExpiry();
        connections.delete(shutdown);
        denied = true;
        ws.close(1012, "server_restarting");
      };
      closeOnStop(shutdown);
      if (denied) return;
      stopExpiry = deadline.watch(() => {
        denied = true;
        stop?.();
        connections.delete(shutdown);
        ws.close(1008, "SESSION_EXPIRED");
      });
      if (denied) return;
      stop = watchAppAccess({
        check,
        subscribe,
        denied: () => {
          denied = true;
          stopExpiry();
          ws.close(1008, signedOut ? "SESSION_EXPIRED" : "app_access_denied");
          connections.delete(shutdown);
        },
      });
      return events.onOpen?.(event, ws);
    },
    onMessage: (event, ws) => {
      if (!denied) return events.onMessage?.(event, ws);
    },
    onClose: (event, ws) => {
      connections.delete(shutdown);
      stop?.();
      stopExpiry();
      return events.onClose?.(event, ws);
    },
    onError: (event, ws) => {
      connections.delete(shutdown);
      stop?.();
      stopExpiry();
      ws.close(1011, "app_access_check_failed");
      return events.onError?.(event, ws);
    },
  };
};

const guardSse = async (c: Context<AuthContext>, app: AccessApp, response: Response): Promise<Response> => {
  if (!response.body) return response;
  const subscribe = await subscribeApp(app.id, identitySubject(c));
  const reader = response.body.getReader();
  let ended = false;
  let stop = () => {};
  let stopExpiry = () => {};
  const deadline = credentialDeadline(c);
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
  const abort = () => {
    if (!ended) streamController?.close();
    finish();
  };
  const finish = () => {
    if (ended) return;
    ended = true;
    stop();
    stopExpiry();
    connections.delete(abort);
    c.req.raw.signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      closeOnStop(abort);
      if (ended) return;
      stop = watchAppAccess({
        check: appAccessRevalidator(c, app, deadline),
        subscribe,
        denied: () => {
          if (ended) return;
          controller.enqueue(new TextEncoder().encode(`event: error\ndata: ${JSON.stringify(appAccessDeniedBody(app))}\n\n`));
          controller.close();
          finish();
        },
      });
      stopExpiry = deadline.watch(abort);
      if (ended) return;
      c.req.raw.signal.addEventListener("abort", abort, { once: true });
      if (c.req.raw.signal.aborted) {
        controller.close();
        finish();
      }
    },
    async pull(controller) {
      try {
        const item = await reader.read();
        if (ended) return;
        if (item.done) {
          controller.close();
          finish();
        } else controller.enqueue(item.value);
      } catch (error) {
        if (!ended) {
          controller.error(error);
          finish();
        }
      }
    },
    cancel: finish,
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
};

/** Framework gate: install after static and internal invocation mounts, before every app-owned handler. */
export const requireAppAccess = (
  app: AccessApp,
  renderDenied: (c: Context<AuthContext>, message: string) => Promise<Response>,
  renderUnavailable?: (c: Context<AuthContext>) => Promise<Response>,
): MiddlewareHandler<AuthContext> => {
  const isPublic = appPublicRouteMatcher(app);
  return createMiddleware<AuthContext>(async (c, next) => {
    if (!app.access || isPublic(c.req.path)) return next();
    // The framework checks application entry before the app router is matched.
    // Route-level OAuth policy belongs to the app authentication middleware.
    await loadAuthenticatedActor(c);
    const resolved = appAccessAuthority(c);
    const browser =
      c.req.method === "GET" && c.req.header("accept")?.includes("text/html") && c.req.header("upgrade")?.toLowerCase() !== "websocket";
    if (!resolved) {
      // Let the established mobile launch flow renew an app session.
      if (browser && c.req.path.startsWith("/pwa/")) {
        const url = new URL(c.req.url);
        return c.redirect(
          url.searchParams.has("pwa_launch")
            ? "/pwa/?pwa=unavailable"
            : `/pwa/_auth/session/launch?to=${encodeURIComponent(url.pathname + url.search)}`,
        );
      }
      return browser ? c.redirect(createLoginRedirectUrl(c.req.url)) : c.json({ message: "Authentication required" }, 401);
    }
    if (browser) startPageResourceAccess(resolved);
    let allowed: boolean;
    try {
      allowed = await canUseApp(resolved, app);
    } catch (error) {
      if (!(error instanceof AppAccessUnavailableError)) throw error;
      c.header("Cache-Control", "private, no-store");
      c.header("Retry-After", "1");
      return browser && renderUnavailable ? renderUnavailable(c) : c.json({ code: error.code, app: app.id, message: error.message }, 503);
    }
    if (!allowed) {
      recordAppAccessDenied(app.id);
      c.header("Cache-Control", "private, no-store");
      const body = appAccessDeniedBody(app);
      const response = browser ? await renderDenied(c, body.message) : c.json(body, 403);
      response.headers.set("Cache-Control", "private, no-store");
      response.headers.set("X-Cloud-App-Access-Denied", app.id);
      return response;
    }
    await next();
    if (c.res.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) c.res = await guardSse(c, app, c.res);
  });
};
