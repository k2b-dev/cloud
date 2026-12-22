import { navigate as commitHistory, documentNavigate, listenPopState } from "@k2b/ssr/nav";
import { prompts, type ToastHandle, toast } from "@k2b/ui";
import { onCleanup, onMount } from "solid-js";
import { z } from "zod";
import { CODE_FRAME_LIMITS, type CodeFrameMessage, CodeFrameMessageSchema, frameRate, resolveFrameTarget } from "./frame-bridge";
import { codePageFailure, codePageMessages } from "./page-messages";
import type { CodePageLabel } from "./page-provenance-contracts";
import { CODE_PAGE_CHANGED_EVENT } from "./page-request";
import { pillLabel, provenanceMessages } from "./provenance-messages";

/** What hosting answers the host for the next page of its frame (`X-Code-Page: frame`). */
const FrameAnswerSchema = z.strictObject({
  document: z.string(),
  title: z.string(),
  scripts: z.boolean(),
  csrf: z.string().nullable(),
  /** Where the answering route's pages stand (`HostedCodePage.frame`). */
  frame: z.enum(["workspace", "reception", "plain"]),
});
type FrameAnswer = z.infer<typeof FrameAnswerSchema>;
type Request = { url: string; method: string; contentType: string; body: string };
const reloadRequest = (): Request => ({ url: location.href, method: "GET", contentType: "text/plain", body: "" });

/**
 * The Cloud side of a Code page's frame: a proxy the page never sees. The page uses plain web code, and Cloud's
 * script in the frame hands its `fetch`, links and forms to this host over a private port. The host sends only
 * requests to this Code's own routes, as the viewer, and answers them as the web would: a fetch gets its response,
 * a navigation shows the next page in the frame or saves the file a route answers with. Another site opens only
 * after the viewer agrees; every other address leads nowhere. It renders nothing of its own.
 */
export default function CodePageFrame(props: {
  codeId: string;
  csrf: string | null;
  locale: string;
  title: string;
  /** Whose page it is, as hosting reduced it to this viewer: every notice and question names it. */
  owner: CodePageLabel;
}) {
  let anchor: HTMLSpanElement | undefined;
  onMount(() => {
    const host = anchor?.closest<HTMLElement>("[data-code-page-host]");
    // The wrapper is a script-free document of the Cloud origin; the page's sandboxed frame sits inside it.
    const wrapper = host?.querySelector<HTMLIFrameElement>("iframe[data-code-page-frame]");
    if (!host || !wrapper) return;
    let frame: HTMLIFrameElement | null = null;
    const t = () => codePageMessages.resolve([props.locale]).t;
    let csrf = props.csrf;
    let title = props.title;
    let active: MessagePort | null = null;
    let disposed = false;
    let requests = 0;
    let asking = false;
    let generation = 0;
    const loads = new WeakMap<HTMLIFrameElement, number>();
    const aborts = new Map<number, AbortController>();
    const notices = new Set<ToastHandle>();
    const requestRate = frameRate(CODE_FRAME_LIMITS.requestsPerMinute, 60_000);
    const noticeRate = frameRate(CODE_FRAME_LIMITS.noticesPerMinute, 60_000);
    /** The page's questions count like notices: a page cannot keep the visitor answering. */
    const questionRate = frameRate(CODE_FRAME_LIMITS.noticesPerMinute, 60_000);
    const notify = (show: () => ToastHandle) => {
      if (noticeRate()) notices.add(show());
    };
    /** Where a notice or a question comes from, in Cloud's words the page cannot change: a Code page, its title, whose. */
    const from = () =>
      t().from({
        title: [...title].length > 80 ? `${[...title].slice(0, 79).join("")}…` : title,
        owner: pillLabel(provenanceMessages.resolve([props.locale]).t, props.owner),
      });
    const theme = () => (document.documentElement.classList.contains("dark") ? "dark" : "light");
    const failed = (message: string, titleText: string) => notify(() => toast.error(`${message} ${from()}`, { title: titleText }));
    const failureCode = (body: string) => {
      try {
        const value: unknown = JSON.parse(body);
        return value && typeof value === "object" && "code" in value && typeof value.code === "string" ? value.code : undefined;
      } catch {
        return undefined;
      }
    };

    /** Reads an answer up to the proxy's limit, never more. */
    const read = async (response: Response) => {
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (reader) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > CODE_FRAME_LIMITS.answerBytes) {
          await reader.cancel();
          throw new Error("code_answer_too_large");
        }
        chunks.push(chunk.value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    };
    /** An address of the page, resolved as the browser would against the page shown now; empty is that page. */
    const absolute = (url: string) =>
      URL.canParse(url || location.href, location.href) ? new URL(url || location.href, location.href).href : "";
    const codeAddress = (url: string) => {
      const address = new URL(url, location.href);
      return address.origin === location.origin && address.pathname.startsWith(`/code/${encodeURIComponent(props.codeId)}/`)
        ? address.pathname + address.search
        : null;
    };
    /** One request to an own route as the viewer. `frame` asks hosting for the next page; `raw` for the route's answer. */
    const send = (
      url: string,
      init: Request | Extract<CodeFrameMessage, { type: "upload" }>,
      marker: "frame" | "raw",
      signal?: AbortSignal,
    ) => {
      const bodyless = init.method === "GET" || init.method === "HEAD";
      return fetch(url, {
        method: init.method,
        headers: {
          "X-Code-Page": marker,
          ...(bodyless ? {} : { "Content-Type": init.contentType }),
          ...(init.body instanceof Blob ? { "X-Code-Upload-Bytes": String(init.body.size) } : {}),
          ...(csrf ? { "X-Code-CSRF": csrf } : {}),
        },
        ...(bodyless ? {} : { body: init.body }),
        credentials: "same-origin",
        cache: "no-store",
        ...(signal ? { signal } : {}),
      });
    };

    /** Shows the next page in the frame; Back returns to the previous one. */
    const show = (answer: FrameAnswer, url: string | null, mode: "push" | "replace") => {
      if (!frame) return;
      const previous = title;
      title = answer.title;
      csrf = answer.csrf;
      active?.close();
      active = null;
      // A new frame element, not a new srcdoc: changing srcdoc adds an entry to the window's history, so Back would
      // step through the frame's documents instead of returning to the previous page. It keeps the old height until
      // the new page reports its own, so nothing below it jumps.
      const next = frame.ownerDocument.createElement("iframe");
      for (const name of frame.getAttributeNames()) if (name !== "srcdoc") next.setAttribute(name, frame.getAttribute(name) ?? "");
      next.title = answer.title;
      next.srcdoc = answer.document;
      next.addEventListener("load", loaded);
      frame.removeEventListener("load", loaded);
      frame.replaceWith(next);
      frame = next;
      wrapper.title = answer.title;
      host.toggleAttribute("data-scripts", answer.scripts);
      if (document.title.startsWith(previous)) document.title = answer.title + document.title.slice(previous.length);
      if (url && url !== location.pathname + location.search) {
        commitHistory(url, { scroll: "manual", replace: mode === "replace", viewTransition: false });
        (host.closest(".code-page-main") ?? document.scrollingElement)?.scrollTo(0, 0);
        wrapper.focus({ preventScroll: true });
      }
      shownAt = location.href;
      host.dispatchEvent(new CustomEvent(CODE_PAGE_CHANGED_EVENT));
    };

    /** Opens a page of another frame as a whole page: Back and Reload then keep the frame its route draws. */
    const openWhole = (url: string, mode: "push" | "replace") => {
      const target = new URL(url, location.origin).href;
      if (target === location.href) location.reload();
      else documentNavigate(target, { replace: mode === "replace" });
    };
    /** The label as the card's head row, before the page, as the visitor frame draws it. */
    const labelToHead = () => {
      const label = host.querySelector<HTMLElement>(":scope > [data-code-provenance]");
      if (label && host.firstElementChild !== label) host.insertBefore(label, host.firstElementChild);
      host.setAttribute("data-frame", "reception");
    };

    /** A link, a form or a navigation of the page: its own route's answer is the next page, or a file to save. */
    const navigate = async (message: Request, mode: "push" | "replace" = "push") => {
      const target = resolveFrameTarget(props.codeId, location.origin, absolute(message.url));
      if (!target) return notify(() => toast(`${t().linkRefused} ${from()}`, { title: t().codePage }));
      if (target.kind === "external") {
        // One question at a time: a page that asks again while one is open asks nothing.
        if (asking) return;
        asking = true;
        try {
          const external = new URL(target.url);
          const questionText = t().openExternal({ host: external.host });
          const attribution = from();
          const agreed = await prompts.confirm(
            <>
              <p>{questionText}</p>
              <p class="text-secondary">{attribution}</p>
            </>,
            { title: t().openExternalTitle, confirmText: t().open },
          );
          if (agreed) window.open(external.href, "_blank", "noopener,noreferrer");
        } finally {
          asking = false;
        }
        return;
      }
      if (requests >= CODE_FRAME_LIMITS.concurrentRequests || !requestRate()) return;
      requests++;
      const ticket = ++generation;
      try {
        const response = await send(target.url, message, "frame");
        const download = response.headers.get("X-Code-Download");
        if (download) {
          const url = resolveFrameTarget(props.codeId, location.origin, absolute(download));
          if (url?.kind !== "own") throw new Error("code_request_refused");
          const link = document.createElement("a");
          link.href = url.url;
          link.download = "";
          link.click();
          return;
        }
        const body = new TextDecoder().decode(await read(response));
        if (response.headers.get("X-Code-Page") === "frame") {
          const answer = FrameAnswerSchema.parse(JSON.parse(body));
          // A POST answered in place keeps its address: only a GET or a redirect names the page it shows.
          const url = message.method === "GET" || response.redirected ? codeAddress(response.url) : null;
          // Only the latest navigation shows; an older answer that arrives late is dropped.
          if (disposed || ticket !== generation) return;
          if (answer.frame !== host.getAttribute("data-frame")) {
            // The page stands elsewhere (the workspace, the visitor frame, alone): the server draws that frame, so a
            // page with an address opens as a whole page. After a POST that redirected, that is the answered page by
            // GET, as after any form; the POST is never sent again.
            if (url !== null) return openWhole(url, mode);
            // A POST answered in place exists only here and is never sent again: it shows in this frame. A page for
            // visitors brings its label to the head of the page first, so "no passwords" stands before its fields.
            if (answer.frame === "reception") labelToHead();
          }
          show(answer, url, mode);
          return;
        }
        failed(codePageFailure(t(), failureCode(body), t().actionFailed), t().actionFailedTitle);
      } catch {
        // A request whose answer is lost may have run: never repeated, and said so.
        if (disposed) return;
        if (message.method === "GET") failed(t().refreshFailed, t().refreshFailedTitle);
        else failed(t().answerLost, t().outcomeUnknownTitle);
      } finally {
        requests--;
      }
    };

    /** The page's fetch: the route's answer goes back as it is, or fails as a network error would. */
    const proxy = async (port: MessagePort, message: Extract<CodeFrameMessage, { type: "fetch" | "upload" }>) => {
      const refuse = (error: string) => {
        if (port === active) port.postMessage({ type: "result", id: message.id, error });
      };
      const target = resolveFrameTarget(props.codeId, location.origin, absolute(message.url));
      if (target?.kind !== "own" || requests >= CODE_FRAME_LIMITS.concurrentRequests || !requestRate())
        return refuse("code_request_refused");
      requests++;
      const abort = new AbortController();
      aborts.set(message.id, abort);
      try {
        const response = await send(target.url, message, "raw", abort.signal);
        const body = await read(response);
        const answered = response.redirected ? response.url : new URL(target.url, location.origin).href;
        // A page answer is the route's HTML as text, never a document of the Cloud origin.
        const contentType =
          response.headers.get("X-Code-Answer") === "html" ? "text/html; charset=utf-8" : (response.headers.get("Content-Type") ?? "");
        const value = { status: response.status, url: answered, redirected: response.redirected, contentType, body: body.buffer };
        if (port === active) port.postMessage({ type: "result", id: message.id, value }, [body.buffer]);
      } catch (error) {
        refuse(error instanceof Error && error.message === "code_answer_too_large" ? "code_answer_too_large" : "code_request_failed");
      } finally {
        aborts.delete(message.id);
        requests--;
      }
    };

    /** The page's confirm(): one question at a time, shared with the question before another site opens. */
    const question = async (port: MessagePort, message: Extract<CodeFrameMessage, { type: "confirm" }>) => {
      const answer = (value: boolean) => {
        if (port === active) port.postMessage({ type: "result", id: message.id, value });
      };
      if (asking || !questionRate()) return answer(false);
      asking = true;
      try {
        const questionText = message.text;
        const attribution = from();
        const agreed = await prompts.confirm(
          <>
            <p>{questionText}</p>
            <p class="text-secondary">{attribution}</p>
          </>,
          { title: t().pageAsksTitle, confirmText: t().ok },
        );
        answer(agreed === true);
      } finally {
        asking = false;
      }
    };

    const handle = (port: MessagePort, message: CodeFrameMessage) => {
      switch (message.type) {
        case "confirm":
          return void question(port, message);
        case "unconfirmed":
          return notify(() => toast(`${t().unconfirmed} ${from()}`, { title: t().codePage, variant: "warning" }));
        case "alert":
          return notify(() => toast(`${message.text} ${from()}`, { title: t().codePage }));
        case "height":
          wrapper.style.height = `${Math.ceil(message.px)}px`;
          wrapper.style.minHeight = "0px";
          return;
        case "upload":
        case "fetch":
          return void proxy(port, message);
        case "abort":
          return aborts.get(message.id)?.abort();
        case "navigate":
          return void navigate(message);
        case "ready":
          return;
      }
    };

    /** A new channel for the document the frame holds now; the first one the frame answers on is the live one. */
    const connect = () => {
      const target = frame?.contentWindow;
      if (!target || disposed) return;
      const channel = new MessageChannel();
      let invalid = 0;
      channel.port1.onmessage = (event: MessageEvent) => {
        const parsed = CodeFrameMessageSchema.safeParse(event.data);
        if (!parsed.success) {
          if (++invalid > CODE_FRAME_LIMITS.invalidMessages) return channel.port1.close();
          // A refused fetch still gets its answer, so the page's promise settles instead of waiting forever.
          const id: unknown = event.data && typeof event.data === "object" ? (event.data as { id?: unknown }).id : undefined;
          if (channel.port1 === active && typeof id === "number" && Number.isSafeInteger(id) && id > 0)
            channel.port1.postMessage({ type: "result", id, error: "code_message_refused" });
          return;
        }
        if (parsed.data.type === "ready") {
          if (active && active !== channel.port1) active.close();
          active = channel.port1;
          // The wrapper finishes loading after its inner frame. Only then can a first load have been missed.
          if (frame && wrapper.contentDocument?.readyState === "complete") loads.set(frame, Math.max(loads.get(frame) ?? 0, 1));
          active.postMessage({ type: "theme", theme: theme() });
          return;
        }
        if (channel.port1 === active) handle(channel.port1, parsed.data);
      };
      // The frame's origin is opaque, so no origin can be named; the port itself is private to this frame.
      target.postMessage({ type: "cloud:connect" }, "*", [channel.port2]);
    };
    /**
     * A frame element's first load is the page Cloud put there. Any later load is the page reloading itself
     * (`location.reload()`, a refresh meta tag): Cloud asks the route again, as a browser would.
     */
    const loaded = (event: Event) => {
      // The frame lives in the wrapper's document, another realm: compare the element, not its class.
      const element = frame;
      if (!element || event.currentTarget !== element) return;
      const count = (loads.get(element) ?? 0) + 1;
      loads.set(element, count);
      if (count > 1) void navigate(reloadRequest(), "replace");
      else if (!active) connect();
    };
    /** The page tried to navigate itself; the wrapper's policy stopped it before any request. An own route opens here. */
    const blocked = (event: SecurityPolicyViolationEvent) => {
      if (!event.effectiveDirective.startsWith("frame-src") || !event.blockedURI) return;
      void navigate({ url: event.blockedURI, method: "GET", contentType: "text/plain", body: "" });
    };

    let shownAt = location.href;
    const returned = () => {
      if (location.href === shownAt) return;
      if (codeAddress(location.href)) void navigate(reloadRequest(), "replace");
    };
    const themes = new MutationObserver(() => active?.postMessage({ type: "theme", theme: theme() }));
    /** The frame inside the wrapper, once the wrapper's document stands. */
    const attach = () => {
      const inner = wrapper.contentDocument?.querySelector<HTMLIFrameElement>("iframe");
      if (!inner || inner === frame) return;
      wrapper.contentDocument?.addEventListener("securitypolicyviolation", blocked);
      frame?.removeEventListener("load", loaded);
      frame = inner;
      inner.addEventListener("load", loaded);
      connect();
    };
    wrapper.addEventListener("load", attach);
    const stopFollowing = listenPopState(returned);
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    attach();
    onCleanup(() => {
      disposed = true;
      active?.close();
      for (const abort of aborts.values()) abort.abort();
      themes.disconnect();
      wrapper.removeEventListener("load", attach);
      wrapper.contentDocument?.removeEventListener("securitypolicyviolation", blocked);
      frame?.removeEventListener("load", loaded);
      stopFollowing();
      for (const notice of notices) notice.dismiss();
    });
  });
  return <span ref={anchor} hidden data-code-page-bridge="" />;
}
