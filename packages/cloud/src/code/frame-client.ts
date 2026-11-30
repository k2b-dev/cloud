/**
 * The `cloud` bridge inside a Code page's frame. Cloud puts it into the frame's head, in front of the page, so the
 * page's own scripts find `cloud` ready. It talks only over the port the Cloud page around the frame hands it; that
 * page checks every message, so nothing here is a security boundary. Links and forms of the page go through it, so
 * plain HTML works without a script of the page's own.
 */
export const CODE_FRAME_CLIENT = String.raw`(() => {
  "use strict";
  const root = document.documentElement;
  // The frame's policy has no word for peer connections, whose ICE requests would reach any server. They go before
  // the page's first script runs.
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription", "RTCIceCandidate"])
    try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch {}
  let port = null;
  let sequence = 0;
  const waiting = [];
  const pending = new Map();
  const listeners = new Map();
  const post = message => (port ? port.postMessage(message) : waiting.push(message));
  const ask = (type, payload) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      post(Object.assign({ type, id }, payload));
    });
  const failure = code => Object.assign(new Error(code), { code });
  const text = value => (typeof value === "string" ? value : String(value ?? ""));
  const tone = value => (["info", "ok", "warn", "bad"].includes(value) ? value : "info");
  const receive = event => {
    const message = event.data;
    if (!message || typeof message !== "object") return;
    if (message.type === "result" && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      return message.error ? reject(failure(message.error)) : resolve(message.value);
    }
    if (message.type === "theme" && (message.theme === "light" || message.theme === "dark")) {
      root.dataset.theme = message.theme;
      root.style.colorScheme = message.theme;
    }
    if (message.type === "event") for (const callback of listeners.get(message.eventType) ?? []) callback({ type: message.eventType });
  };
  // Only the Cloud page around the frame hands over the port, once per document.
  addEventListener("message", event => {
    if (port || event.source !== parent || event.data?.type !== "cloud:connect" || !event.ports?.[0]) return;
    port = event.ports[0];
    port.onmessage = receive;
    port.postMessage({ type: "ready" });
    for (const message of waiting.splice(0)) port.postMessage(message);
    measure();
  });

  // The frame is as tall as its content: the body's box and its margins.
  let measured = -1;
  let frame = 0;
  const measure = () => {
    if (frame || !document.body) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const style = getComputedStyle(document.body);
      const height = Math.ceil(document.body.getBoundingClientRect().height + parseFloat(style.marginTop) + parseFloat(style.marginBottom));
      if (height !== measured) post({ type: "height", px: (measured = height) });
    });
  };
  const observe = () => {
    new ResizeObserver(measure).observe(document.body);
    measure();
  };
  if (document.body) observe();
  else addEventListener("DOMContentLoaded", observe, { once: true });

  const encode = body =>
    body instanceof FormData
      ? { contentType: "application/x-www-form-urlencoded",
          body: new URLSearchParams([...body].filter(([, value]) => typeof value === "string")).toString() }
      : body instanceof URLSearchParams
        ? { contentType: "application/x-www-form-urlencoded", body: body.toString() }
        : typeof body === "string"
          ? { contentType: "text/plain", body }
          : body === undefined || body === null
            ? { contentType: "text/plain", body: "" }
            : { contentType: "application/json", body: JSON.stringify(body) };
  const answer = value => Object.freeze({
    ok: value.status >= 200 && value.status < 300,
    status: value.status,
    page: value.page === true,
    text: async () => value.body ?? "",
    json: async () => JSON.parse(value.body ?? "null"),
  });

  // A form's request lets Cloud say outside the frame when it did not complete; a script's own fetch decides itself.
  const send = async (path, init, form) => {
    const { contentType, body } = encode(init.body);
    const type = init.headers && (init.headers["Content-Type"] ?? init.headers["content-type"]);
    return answer(await ask("fetch", { path: text(path), method: text(init.method ?? "GET").toUpperCase(),
      contentType: typeof type === "string" ? type.split(";")[0].trim() : contentType, body, form }));
  };
  const cloud = Object.freeze({
    locale: root.lang,
    get theme() { return root.dataset.theme; },
    fetch: (path, init = {}) => send(path, init, false),
    reload: () => post({ type: "reload" }),
    open: target => post({ type: "open", href: text(target) }),
    toast: (message, options = {}) => post({ type: "toast", text: text(message), tone: tone(options.tone) }),
    confirm: (message, options = {}) => ask("confirm", { text: text(message), confirm: text(options.confirm ?? ""), tone: tone(options.tone) }),
    download: (rows, format = "csv", name = "export") => post({ type: "download", rows, format: text(format), name: text(name) }),
    /** Draws a chart description into an element with Cloud's chart renderer, loaded on first use. */
    async chart(element, spec) {
      if (!(element instanceof Element)) throw failure("cloud_chart_element");
      if (!root.dataset.kitChart) throw failure("cloud_chart_unavailable");
      (await import(root.dataset.kitChart)).draw(element, spec, root.lang);
      measure();
    },
    on(eventType, callback) {
      const type = text(eventType);
      if (typeof callback !== "function") throw failure("cloud_on_callback");
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(callback);
      post({ type: "on", types: [...listeners.keys()] });
      return () => {
        listeners.get(type)?.delete(callback);
        if (!listeners.get(type)?.size) listeners.delete(type);
        post({ type: "on", types: [...listeners.keys()] });
      };
    },
  });
  Object.defineProperty(window, "cloud", { value: cloud, enumerable: true });

  // A link opens through Cloud: an own path inside the page, another site only after the viewer agrees.
  addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const href = link?.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    event.preventDefault();
    cloud.open(href);
  });
  // A form sends through Cloud: its answer is the next page, or the current page loads again.
  addEventListener("submit", async event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();
    if (form.getAttribute("aria-busy") === "true") return;
    const question = form.dataset.confirm || event.submitter?.dataset?.confirm;
    if (question && !(await cloud.confirm(question, { tone: "bad" }))) return;
    const data = new FormData(form, event.submitter ?? undefined);
    const action = form.getAttribute("action") || "";
    if ((form.getAttribute("method") || "get").toLowerCase() !== "post") {
      const query = new URLSearchParams([...data].filter(([, value]) => typeof value === "string")).toString();
      return cloud.open(action.split("?")[0] + (query ? "?" + query : ""));
    }
    form.setAttribute("aria-busy", "true");
    try {
      const result = await send(action, { method: "POST", body: data }, true);
      if (!result.page && result.ok) cloud.reload();
    } catch {
      // Cloud has already said what went wrong, outside the frame.
    } finally {
      form.removeAttribute("aria-busy");
    }
  });
})();`;
