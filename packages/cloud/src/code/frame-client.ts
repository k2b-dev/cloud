import { CODE_REQUEST_LIMITS } from "./request-limits";

/**
 * Cloud's script in a Code page's frame. It runs first, by its hash, and gives the page no API of its own: it lets
 * the page's plain web code reach its own Code routes as the viewer. `fetch`, links, forms and `form.submit()` go to
 * the Cloud page around the frame's wrapper, over a private port; that page checks every message and sends only
 * requests to this Code's routes. Nothing here is a security boundary: the page could send the same messages itself.
 */
export const CODE_FRAME_CLIENT = String.raw`(() => {
  "use strict";
  const root = document.documentElement;
  // The frame's policy has no word for peer connections, whose ICE requests would reach any server. They go before
  // the page's first script runs.
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription", "RTCIceCandidate"])
    try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch {}
  // A nested frame is a fresh window with its own peer connections, and no policy can stop a srcdoc frame. So no
  // frame, object or embed stays in the page: each is removed before the browser loads it, in the document and in
  // every shadow root, with the originals of the methods taken before the page's scripts can replace them.
  const FRAMES = "iframe, frame, frameset, object, embed, fencedframe, portal";
  const removeNode = Element.prototype.remove;
  const matches = Element.prototype.matches;
  const queryAll = Element.prototype.querySelectorAll;
  const observeTree = MutationObserver.prototype.observe;
  const attachShadow = Element.prototype.attachShadow;
  const sweep = node => {
    if (!(node instanceof Element)) return;
    if (matches.call(node, FRAMES)) return removeNode.call(node);
    for (const frame of queryAll.call(node, FRAMES)) removeNode.call(frame);
    for (const host of [node, ...queryAll.call(node, "*")]) if (host.shadowRoot) guard(host.shadowRoot);
  };
  const frames = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) sweep(node);
  });
  const guarded = new WeakSet();
  const guard = root => {
    if (guarded.has(root)) return;
    guarded.add(root);
    observeTree.call(frames, root, { childList: true, subtree: true });
    for (const node of root.children) sweep(node);
  };
  guard(document);
  // A declarative shadow root attaches without attachShadow, and a closed one hides its frame from every observer.
  // Every way to parse HTML that can declare one gets its markup without the attribute; Cloud does the same to the
  // page's own HTML before the frame parses it.
  const declarative = value => (typeof value === "string" ? value.replace(/shadowrootmode/gi, "data-shadowrootmode") : value);
  const neutral = (owner, name, isStatic) => {
    const original = owner?.[name];
    if (typeof original !== "function") return;
    Object.defineProperty(owner, name, {
      value: isStatic
        ? function (html, ...rest) { return original.call(this, declarative(html), ...rest); }
        : function (...parts) { return original.apply(this, parts.map(declarative)); },
      writable: false,
      configurable: false,
    });
  };
  neutral(Document.prototype, "write");
  neutral(Document.prototype, "writeln");
  neutral(Element.prototype, "setHTMLUnsafe");
  neutral(typeof ShadowRoot === "undefined" ? undefined : ShadowRoot.prototype, "setHTMLUnsafe");
  neutral(Document, "parseHTMLUnsafe", true);
  Object.defineProperty(Element.prototype, "attachShadow", {
    value: function (init) {
      const root = attachShadow.call(this, init);
      guard(root);
      return root;
    },
    writable: false,
    configurable: false,
  });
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
      return message.error ? reject(new TypeError(message.error === "code_answer_too_large" ? "code_answer_too_large" : "Failed to fetch")) : resolve(message.value);
    }
    if (message.type === "theme" && (message.theme === "light" || message.theme === "dark")) {
      root.dataset.theme = message.theme;
      if (root.classList.contains("k2-ui")) root.classList.toggle("dark", message.theme === "dark");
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

  // Send text fields or one file. Refuse mixed data instead of silently dropping part of the request.
  const encode = (body, type) => {
    if (body === undefined || body === null) return { contentType: type || "text/plain", body: "" };
    if (body instanceof FormData) {
      const entries = [...body.values()];
      if (entries.some(value => value instanceof Blob)) {
        if (entries.length !== 1) throw new TypeError("Send one file per request. Put other fields in the URL.");
        body = entries[0];
      }
    }
    if (body instanceof Blob) {
      if (!body.size || body.size > ${CODE_REQUEST_LIMITS.uploadBytes}) throw new RangeError("Invalid Code upload size.");
      return { contentType: "application/octet-stream", body };
    }
    if (body instanceof FormData || body instanceof URLSearchParams)
      return {
        contentType: "application/x-www-form-urlencoded",
        body: new URLSearchParams([...body].filter(([, value]) => typeof value === "string")).toString(),
      };
    if (typeof body === "string") return { contentType: type || "text/plain", body };
    throw new TypeError("A Code page sends text, JSON, form fields or one file.");
  };
  // Addresses go as the page wrote them; the Cloud page resolves them against the address of the page it shows.
  const address = value => (value instanceof Request ? value.url : String(value));

  // fetch as on any page, for this Code's own routes; every other address fails as a network error does.
  window.fetch = async (input, init = {}) => {
    const request = input instanceof Request ? input : null;
    const headers = new Headers(init.headers ?? request?.headers ?? undefined);
    const type = headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    let source = init.body;
    if (source == null && request && request.method !== "GET" && request.method !== "HEAD") {
      if (type === "multipart/form-data") source = await request.formData();
      else if (type === "application/octet-stream" || type?.startsWith("image/")) source = await request.blob();
      else source = await request.text();
    }
    const { contentType, body } = encode(source, type);
    const method = String(init.method ?? request?.method ?? "GET").toUpperCase();
    if (body instanceof Blob && method !== "POST") throw new TypeError("Send the file with POST.");
    const value = await ask(body instanceof Blob ? "upload" : "fetch", {
      url: address(input),
      method,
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
  const formRequest = (form, submitter) => ({
    method: (submitter?.getAttribute("formmethod") || form.getAttribute("method") || "get").toLowerCase(),
    action: submitter?.getAttribute("formaction") || form.getAttribute("action") || "",
    body: fields(form, submitter),
  });
  // What a click or submit would send, as text: a confirmed yes holds only for exactly this request.
  const requestOf = (type, target, submitter) => {
    if (type === "submit" && target instanceof HTMLFormElement) return JSON.stringify(["form", formRequest(target, submitter)]);
    const element = target instanceof Element ? target : null;
    const button = element?.closest("button, input");
    if (button?.form && (button.type === "submit" || button.type === "image"))
      return JSON.stringify(["form", formRequest(button.form, button)]);
    const link = element?.closest("a[href]");
    return JSON.stringify(link ? ["link", link.getAttribute("href")] : ["element"]);
  };
  // Set while Cloud repeats an approved click or submit; what it finally sends must be what the viewer approved.
  let approved = null;
  // A yes is used once: the first send of the repeat must be the approved request. After that, or after a refusal,
  // every further send of the repeat is refused; nothing restores the approval.
  const unapproved = request => {
    if (!approved?.used) return false;
    if (!approved.spent && approved.request === request) {
      approved.spent = true;
      return false;
    }
    // One notice per repeat, and none for a second copy of the request that already went out.
    if (!approved.told && (!approved.spent || approved.request !== request)) post({ type: "unconfirmed" });
    approved.told = true;
    approved.spent = true;
    return true;
  };
  const send = (form, submitter) => {
    const { method, action, body } = formRequest(form, submitter);
    if (unapproved(JSON.stringify(["form", { method, action, body }]))) return;
    if (method === "post") return navigate(action, "POST", body);
    // A GET form replaces the action's query with its fields, as a browser does.
    return navigate(action.split(/[?#]/)[0] + "?" + body);
  };
  // A link opens its own route in the frame, or another site behind Cloud's question; a fragment stays in the page.
  addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const href = link?.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    event.preventDefault();
    if (unapproved(JSON.stringify(["link", href]))) return;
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
      const current = activation && requestOf(activation.type, activation.target, activation.submitter);
      if (approved && !approved.used && activation && approved.target === activation.target && approved.question === question) {
        if (approved.request !== current) {
          // Refused, and the rest of this repeat stays refused.
          Object.assign(approved, { used: true, spent: true, told: true });
          post({ type: "unconfirmed" });
          return false;
        }
        approved.used = true;
        return true;
      }
      const asked = activation && { ...activation, request: current };
      ask("confirm", { text: question }).then(agreed => {
        if (agreed !== true || !asked) return;
        // The page changed what it would send while Cloud asked: the yes was for something else.
        if (requestOf(asked.type, asked.target, asked.submitter) !== asked.request) return post({ type: "unconfirmed" });
        approved = { target: asked.target, question, request: asked.request, used: false };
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
