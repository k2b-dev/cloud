/**
 * Cloud's script in a Code page's frame. It runs first, by its hash, and gives the page no API of its own: it lets
 * the page's plain web code reach its own Code routes as the viewer. `fetch`, links, forms and `form.submit()` go to
 * the Cloud page around the frame's wrapper, over a private port; that page checks every message and sends only
 * requests to this Code's routes. Nothing here is a security boundary: the page could send the same messages itself.
 */
export const CODE_FRAME_CLIENT = String.raw`(() => {
  "use strict";
  const root = document.documentElement;
  let port = null;
  let sequence = 0;
  const waiting = [];
  const pending = new Map();
  const post = message => (port ? port.postMessage(message) : waiting.push(message));
  const ask = (type, payload, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason ?? new DOMException("The request was aborted.", "AbortError"));
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      post(Object.assign({ type, id }, payload));
      signal?.addEventListener("abort", () => {
        if (!pending.has(id)) return;
        pending.delete(id);
        post({ type: "abort", id });
        reject(signal.reason ?? new DOMException("The request was aborted.", "AbortError"));
      }, { once: true });
    });
  const receive = event => {
    const message = event.data;
    if (!message || typeof message !== "object") return;
    if (message.type === "result" && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      return message.error ? reject(new TypeError("Failed to fetch")) : resolve(message.value);
    }
    if (message.type === "theme" && (message.theme === "light" || message.theme === "dark")) {
      root.dataset.theme = message.theme;
      root.style.colorScheme = message.theme;
    }
  };
  // Only the Cloud page around the frame's wrapper hands over the port, once per document; the wrapper runs no script.
  addEventListener("message", event => {
    if (port || event.source !== parent.parent || event.data?.type !== "cloud:connect" || !event.ports?.[0]) return;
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

  // Request bodies Code routes read: text, JSON, URL-encoded forms; a FormData sends its text fields.
  const encode = (body, type) => {
    if (body === undefined || body === null) return { contentType: type || "text/plain", body: "" };
    if (body instanceof FormData || body instanceof URLSearchParams)
      return {
        contentType: "application/x-www-form-urlencoded",
        body: new URLSearchParams([...body].filter(([, value]) => typeof value === "string")).toString(),
      };
    if (typeof body === "string") return { contentType: type || "text/plain", body };
    throw new TypeError("A Code page sends text, JSON or form fields.");
  };
  // Addresses go as the page wrote them; the Cloud page resolves them against the address of the page it shows.
  const address = value => (value instanceof Request ? value.url : String(value));

  // fetch as on any page, for this Code's own routes; every other address fails as a network error does.
  window.fetch = async (input, init = {}) => {
    const request = input instanceof Request ? input : null;
    const headers = new Headers(init.headers ?? request?.headers ?? undefined);
    const { contentType, body } = encode(
      init.body ?? (request && request.method !== "GET" && request.method !== "HEAD" ? await request.text() : undefined),
      headers.get("content-type")?.split(";")[0].trim(),
    );
    const value = await ask("fetch", {
      url: address(input),
      method: String(init.method ?? request?.method ?? "GET").toUpperCase(),
      contentType,
      body,
    }, init.signal ?? request?.signal);
    const response = new Response([101, 204, 205, 304].includes(value.status) ? null : value.body, {
      status: value.status,
      headers: value.contentType ? { "content-type": value.contentType } : {},
    });
    Object.defineProperties(response, { url: { value: value.url }, redirected: { value: value.redirected } });
    return response;
  };

  const navigate = (url, method = "GET", body = "") =>
    post({ type: "navigate", url, method, contentType: "application/x-www-form-urlencoded", body });
  const fields = (form, submitter) =>
    new URLSearchParams([...new FormData(form, submitter ?? undefined)].filter(([, value]) => typeof value === "string")).toString();
  const send = (form, submitter) => {
    const method = (submitter?.getAttribute("formmethod") || form.getAttribute("method") || "get").toLowerCase();
    const action = submitter?.getAttribute("formaction") || form.getAttribute("action") || "";
    if (method === "post") return navigate(action, "POST", fields(form, submitter));
    // A GET form replaces the action's query with its fields, as a browser does.
    return navigate(action.split(/[?#]/)[0] + "?" + fields(form, submitter));
  };
  // A link opens its own route in the frame, or another site behind Cloud's question; a fragment stays in the page.
  addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const href = link?.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    event.preventDefault();
    navigate(href);
  });
  // A form submits after the browser validated it, as on any page; the answer becomes the next page.
  addEventListener("submit", event => {
    if (event.defaultPrevented || !(event.target instanceof HTMLFormElement)) return;
    event.preventDefault();
    send(event.target, event.submitter);
  });
  // confirm() and alert() as on any page, drawn by Cloud outside the frame, where a question names the page that asks;
  // the browser's own dialogs stay closed in the frame. confirm() cannot wait for that answer, so it returns false at
  // once. When the visitor agrees, Cloud repeats the click or submit that asked, and then confirm() returns true.
  let activation = null;
  let approved = null;
  const remember = event => {
    const current = { type: event.type, target: event.target, submitter: event.submitter ?? null };
    activation = current;
    setTimeout(() => { if (activation === current) activation = null; }, 0);
  };
  addEventListener("click", remember, true);
  addEventListener("submit", remember, true);
  const repeat = asked => {
    if (asked.type === "submit" && asked.target instanceof HTMLFormElement)
      return asked.target.requestSubmit(asked.submitter?.form === asked.target ? asked.submitter : undefined);
    if (asked.target instanceof HTMLElement) asked.target.click();
  };
  const text = value => String(value ?? "").slice(0, 1000);
  Object.defineProperty(window, "confirm", {
    value: function (value) {
      const question = text(value);
      if (approved && activation && approved.target === activation.target && approved.question === question) {
        approved = null;
        return true;
      }
      const asked = activation;
      ask("confirm", { text: question }).then(agreed => {
        if (agreed !== true || !asked) return;
        approved = { target: asked.target, question };
        try { repeat(asked); } finally { approved = null; }
      }, () => {});
      return false;
    },
    writable: false,
    configurable: false,
  });
  Object.defineProperty(window, "alert", {
    value: function (value) { post({ type: "alert", text: text(value) }); },
    writable: false,
    configurable: false,
  });
  // A refresh meta tag loads the page, or its address, again after its seconds, as a browser does.
  const refresh = () => {
    const meta = document.querySelector('meta[http-equiv="refresh" i]');
    const match = /^\s*(\d+(?:\.\d+)?)\s*(?:[;,]\s*(?:url\s*=\s*)?['"]?([^'"]*)['"]?)?\s*$/i.exec(meta?.getAttribute("content") ?? "");
    if (match) setTimeout(() => navigate(match[2] || ""), Math.max(1, Number(match[1])) * 1000);
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", refresh, { once: true });
  else refresh();
  // form.submit() skips validation and the submit event, as on any page.
  Object.defineProperty(HTMLFormElement.prototype, "submit", {
    value: function () { send(this); },
    writable: false,
    configurable: false,
  });
})();`;
