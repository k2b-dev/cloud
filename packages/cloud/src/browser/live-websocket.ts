/** Transport event; the shell owns its visible recovery without coupling this client to UI. */
export const APP_ACCESS_REVOKED_EVENT = "cloud:app-access-revoked";
/** Lost app access, and an ended session from the app access guard or a live channel. */
const RECOVERED_CLOSE_REASONS = new Set(["app_access_denied", "SESSION_EXPIRED", "session_expired"]);

export type LiveWebSocketActivity = "always" | "visible";
export type LiveWebSocketStatus = "connecting" | "open" | "reconnecting" | "paused" | "closed";

export type LiveWebSocketError = {
  code: string;
  message: string;
};

export type LiveWebSocketClose = {
  code: number;
  reason: string;
};

export type LiveWebSocketControls = {
  markApplied: (cursor: string | null | undefined) => void;
  /**
   * The cursor the current connection subscribed from: the last applied cursor
   * when the socket opened. A server that confirms exactly this cursor resumes
   * the stream after it, so the page needs no snapshot refresh. Any other
   * cursor means events between the two were skipped.
   */
  subscribedCursor: () => string | null;
  /** Forget an expired cursor before resubscribing from a fresh snapshot. */
  resetCursor: () => void;
  send: (message: unknown) => boolean;
  terminate: (error: LiveWebSocketError, close?: LiveWebSocketClose) => void;
};

export type LiveWebSocketOptions<TMessage> = {
  url: string | (() => string);
  initialCursor?: string | null;
  activity?: LiveWebSocketActivity;
  /** The subscription sent when a socket opens; omit it when `onOpen` sends the subscriptions. */
  subscribe?: (cursor: string | null) => unknown;
  parse: (raw: string) => TMessage | null;
  onOpen?: (controls: LiveWebSocketControls) => void;
  onMessage: (message: TMessage, controls: LiveWebSocketControls) => void;
  onStatus?: (status: LiveWebSocketStatus) => void;
  onFatal?: (error: LiveWebSocketError) => void;
  classifyClose?: (close: LiveWebSocketClose) => LiveWebSocketError | null;
  reconnect?: Partial<{
    baseDelayMs: number;
    maxDelayMs: number;
    jitterMs: number;
  }>;
};

export type LiveWebSocket = {
  connect: () => void;
  markApplied: (cursor: string | null | undefined) => void;
  /** Forget an expired cursor before resubscribing from a fresh snapshot. */
  resetCursor: () => void;
  send: (message: unknown) => boolean;
  dispose: () => void;
};

const DEFAULT_RECONNECT = {
  baseDelayMs: 750,
  maxDelayMs: 10_000,
  jitterMs: 250,
} as const;

/**
 * Deadline for one opening handshake. The handshake is a single HTTP upgrade
 * round trip (the gateway accepts it before reaching the application), so a
 * healthy attempt finishes far sooner. Browsers can otherwise leave a socket in
 * `CONNECTING` indefinitely after sleep or a network change. Matching the
 * longest default reconnect delay means a stalled attempt never blocks recovery
 * for longer than an ordinary retry.
 */
const CONNECT_TIMEOUT_MS = DEFAULT_RECONNECT.maxDelayMs;

/**
 * Only a policy close (`1008`) ends live updates by default. Every other close,
 * including `1011` (internal error) and `1013` (try again later), reconnects
 * with backoff; the new subscription checks access again.
 */
const defaultCloseError = ({ code, reason }: LiveWebSocketClose): LiveWebSocketError | null =>
  code === 1008 ? { code: reason || "access_denied", message: "Live access changed or expired." } : null;

const socketUrl = (raw: string): string => {
  const url = new URL(raw, window.location.origin);
  if (url.protocol === "http:") url.protocol = "ws:";
  else if (url.protocol === "https:") url.protocol = "wss:";
  if (url.protocol !== "ws:" && url.protocol !== "wss:") throw new Error("Live WebSocket URL must use HTTP(S) or WS(S)");
  return url.href;
};

/**
 * Runs a cursor-backed, server-to-browser WebSocket subscription.
 *
 * The app owns its wire protocol, validation, permissions, and domain updates.
 * This helper owns only browser transport lifecycle: one socket, visibility,
 * reconnect backoff, connection deadlines, recovery when the tab or network
 * returns, applied-cursor resume, terminal closes, and disposal.
 */
export const createLiveWebSocket = <TMessage>(options: LiveWebSocketOptions<TMessage>): LiveWebSocket => {
  const activity = options.activity ?? "visible";
  const reconnect = { ...DEFAULT_RECONNECT, ...options.reconnect };
  const classifyClose = options.classifyClose ?? defaultCloseError;

  let socket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  let connectStartedAt = 0;
  let reconnectAttempt = 0;
  let lastAppliedCursor = options.initialCursor ?? null;
  let subscribedCursor = lastAppliedCursor;
  let started = false;
  let disposed = false;
  let terminated = false;
  let fatalSent = false;
  let status: LiveWebSocketStatus | null = null;

  const setStatus = (next: LiveWebSocketStatus) => {
    if (status === next) return;
    status = next;
    options.onStatus?.(next);
  };

  const clearReconnect = () => {
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    reconnectTimer = null;
  };

  const markApplied = (cursor: string | null | undefined) => {
    if (cursor) lastAppliedCursor = cursor;
  };

  const resetCursor = () => {
    lastAppliedCursor = null;
  };

  const send = (message: unknown): boolean => {
    if (!socket || socket.readyState !== WebSocket.OPEN || disposed || terminated) return false;
    try {
      const payload = JSON.stringify(message);
      if (payload === undefined) return false;
      socket.send(payload);
      return true;
    } catch {
      return false;
    }
  };

  const clearConnectDeadline = () => {
    if (connectTimer !== null) clearTimeout(connectTimer);
    connectTimer = null;
  };

  const closeSocket = (code = 1000, reason = "") => {
    const current = socket;
    socket = null;
    clearConnectDeadline();
    if (!current || current.readyState > WebSocket.OPEN) return;
    try {
      current.close(code, reason);
    } catch {
      // The browser already discarded the connection.
    }
  };

  const fatal = (error: LiveWebSocketError, close: LiveWebSocketClose = { code: 1008, reason: error.code }) => {
    if (terminated) return;
    terminated = true;
    clearReconnect();
    detachRecovery();
    closeSocket(close.code, close.reason);
    setStatus("closed");
    if (!fatalSent) {
      fatalSent = true;
      options.onFatal?.(error);
    }
  };

  const controls: LiveWebSocketControls = {
    markApplied,
    subscribedCursor: () => subscribedCursor,
    resetCursor,
    send,
    terminate: fatal,
  };

  const browserAvailable = () => typeof window !== "undefined" && typeof document !== "undefined" && typeof WebSocket !== "undefined";
  const isActive = () => browserAvailable() && (activity === "always" || document.visibilityState === "visible");

  const scheduleReconnect = () => {
    if (disposed || terminated || !started || !isActive() || reconnectTimer) return;
    setStatus("reconnecting");
    const exponential = Math.min(reconnect.maxDelayMs, reconnect.baseDelayMs * 2 ** reconnectAttempt);
    const delay = exponential + Math.floor(Math.random() * reconnect.jitterMs);
    reconnectAttempt = Math.min(reconnectAttempt + 1, 5);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, delay);
  };

  /** Gives up on an attempt that is still connecting and schedules a retry. */
  const abandonAttempt = (attempt: WebSocket) => {
    if (socket !== attempt) return;
    closeSocket();
    scheduleReconnect();
  };

  const openSocket = () => {
    if (disposed || terminated || !started || socket) return;
    if (!browserAvailable()) {
      fatal({ code: "unsupported", message: "Live WebSockets are not available in this browser" });
      return;
    }
    if (!isActive()) return;

    let next: WebSocket;
    setStatus(reconnectAttempt > 0 || status === "reconnecting" ? "reconnecting" : "connecting");
    try {
      next = new WebSocket(socketUrl(typeof options.url === "function" ? options.url() : options.url));
    } catch (error) {
      fatal({ code: "invalid_url", message: error instanceof Error ? error.message : "Invalid live WebSocket URL" });
      return;
    }
    socket = next;
    connectStartedAt = Date.now();
    // When the server first answered. A server can accept a subscription and fail right after, often with an error
    // frame, so the backoff starts over only once the connection stayed up for the longest delay after that.
    let answeredAt: number | null = null;
    connectTimer = setTimeout(() => {
      connectTimer = null;
      if (next.readyState === WebSocket.CONNECTING) abandonAttempt(next);
    }, CONNECT_TIMEOUT_MS);

    next.onopen = () => {
      if (socket !== next || disposed || terminated) return;
      clearConnectDeadline();
      try {
        subscribedCursor = lastAppliedCursor;
        if (options.subscribe && !send(options.subscribe(subscribedCursor)))
          throw new Error("Live WebSocket subscription could not be sent");
        setStatus("open");
        options.onOpen?.(controls);
      } catch (error) {
        fatal({ code: "subscribe_failed", message: error instanceof Error ? error.message : "Live subscription failed" });
      }
    };

    next.onmessage = (event) => {
      if (socket !== next || typeof event.data !== "string" || disposed || terminated) return;
      try {
        const message = options.parse(event.data);
        if (message) {
          answeredAt ??= Date.now();
          options.onMessage(message, controls);
        }
      } catch (error) {
        fatal(
          { code: "client_handler_failed", message: error instanceof Error ? error.message : "Live update handling failed" },
          { code: 1011, reason: "client_handler_failed" },
        );
      }
    };

    next.onclose = (event) => {
      if (socket !== next) return;
      socket = null;
      clearConnectDeadline();
      if (disposed || terminated) return;
      // A reload leads to sign-in after an ended session, and to the app's notice after lost access.
      if (event.code === 1008 && RECOVERED_CLOSE_REASONS.has(event.reason))
        window.dispatchEvent(new CustomEvent(APP_ACCESS_REVOKED_EVENT, { detail: next.url }));
      const closeError = classifyClose({ code: event.code, reason: event.reason.trim() });
      if (closeError) {
        fatal(closeError, { code: event.code, reason: event.reason });
        return;
      }
      if (answeredAt !== null && Date.now() - answeredAt >= reconnect.maxDelayMs) reconnectAttempt = 0;
      scheduleReconnect();
    };

    next.onerror = () => {
      try {
        next.close();
      } catch {
        if (socket === next) {
          closeSocket();
          scheduleReconnect();
        }
      }
    };
  };

  /**
   * Reconnects now when the tab or network returns. Open and closing sockets
   * are left alone; a closing socket's close event still decides between retry
   * and a terminal error. A handshake within its deadline is kept unless the
   * network just returned, because it began on the network that was gone. A
   * stalled handshake or a pending backoff is replaced by an immediate attempt
   * whose backoff starts over.
   */
  const recover = (event: Event) => {
    if (disposed || terminated || !started || !isActive()) return;
    if (socket) {
      if (socket.readyState !== WebSocket.CONNECTING) return;
      if (event.type !== "online" && Date.now() - connectStartedAt < CONNECT_TIMEOUT_MS) return;
      closeSocket();
    }
    clearReconnect();
    reconnectAttempt = 0;
    openSocket();
  };

  const syncVisibility = (event: Event) => {
    if (isActive()) recover(event);
    else if (activity === "visible") {
      clearReconnect();
      closeSocket(1000, "inactive");
      setStatus("paused");
    }
  };

  const attachRecovery = () => {
    document.addEventListener("visibilitychange", syncVisibility);
    window.addEventListener("online", recover);
    window.addEventListener("focus", recover);
  };

  const detachRecovery = () => {
    if (!started || !browserAvailable()) return;
    document.removeEventListener("visibilitychange", syncVisibility);
    window.removeEventListener("online", recover);
    window.removeEventListener("focus", recover);
  };

  return {
    connect: () => {
      if (started || disposed || terminated) return;
      started = true;
      if (!browserAvailable()) {
        fatal({ code: "unsupported", message: "Live WebSockets are not available in this browser" });
        return;
      }
      attachRecovery();
      openSocket();
    },
    markApplied,
    resetCursor,
    send,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      clearReconnect();
      detachRecovery();
      closeSocket();
      setStatus("closed");
    },
  };
};
