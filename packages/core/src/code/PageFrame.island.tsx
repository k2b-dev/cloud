import { prompts, type ToastHandle, toast } from "@k2b/ui";
import { onCleanup, onMount } from "solid-js";
import { z } from "zod";
import {
  CODE_FRAME_LIMITS,
  type CodeFrameMessage,
  CodeFrameMessageSchema,
  frameDownloadFile,
  frameDownloadInBounds,
  frameDownloadName,
  frameRate,
  resolveFrameTarget,
} from "./frame-bridge";
import { codePageFailure, codePageMessages } from "./page-messages";
import type { CodePageLabel } from "./page-provenance-contracts";
import { CODE_PAGE_CHANGED_EVENT } from "./page-request";
import { pillLabel, provenanceMessages } from "./provenance-messages";

/** What hosting answers the host for the next page of its frame (`X-Code-Page: frame`). */
const FrameAnswerSchema = z.strictObject({
  document: z.string(),
  title: z.string(),
  csrf: z.string().nullable(),
});

const variants = { info: "default", ok: "success", warn: "warning", bad: "error" } as const;

/**
 * The Cloud side of the `cloud` bridge. It hands the frame a private port on every new document and answers only
 * what the contract allows: requests to this Code's own routes as the viewer, its own dialogs and notices drawn
 * outside the frame, downloads it builds itself, and the frame's height. It renders nothing of its own.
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
    let confirming = false;
    let subscribed = new Set<string>();
    let generation = 0;
    const notices = new Set<ToastHandle>();
    const requestRate = frameRate(CODE_FRAME_LIMITS.requestsPerMinute, 60_000);
    // Every notice the page can cause shares one limit, its own toasts and the ones Cloud draws about its requests.
    const noticeRate = frameRate(CODE_FRAME_LIMITS.toastsPerMinute, 60_000);
    const downloadRate = frameRate(CODE_FRAME_LIMITS.downloadsPerMinute, 60_000);
    const notify = (show: () => ToastHandle) => {
      if (noticeRate()) notices.add(show());
    };
    /**
     * Where a notice or a question comes from, in Cloud's words the page cannot change: a Code page, its title and
     * whose it is. A page that names itself "Cloud" still reads as a Code page.
     */
    const from = () =>
      t().from({
        title: [...title].length > 80 ? `${[...title].slice(0, 79).join("")}…` : title,
        owner: pillLabel(provenanceMessages.resolve([props.locale]).t, props.owner),
      });
    const attributed = (text: string) => (
      <>
        <p>{text}</p>
        <p class="text-secondary">{from()}</p>
      </>
    );
    const theme = () => (document.documentElement.classList.contains("dark") ? "dark" : "light");

    const send = (port: MessagePort, message: object) => {
      if (port === active) port.postMessage(message);
    };
    /** Reads an answer up to the bridge's limit, never more. */
    const read = async (response: Response) => {
      const reader = response.body?.getReader();
      if (!reader) return "";
      const decoder = new TextDecoder();
      let text = "";
      let size = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return text + decoder.decode();
        size += chunk.value.byteLength;
        if (size > CODE_FRAME_LIMITS.answerBytes) {
          await reader.cancel();
          throw new Error("code_answer_too_large");
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
    };
    const codeAddress = (url: string) => {
      const address = new URL(url, location.href);
      return address.origin === location.origin && address.pathname.startsWith(`/code/${encodeURIComponent(props.codeId)}/`)
        ? address.pathname + address.search
        : null;
    };

    /** Shows the next page in the frame; Back returns to the previous one. */
    const show = (answer: z.infer<typeof FrameAnswerSchema>, url: string | null, mode: "push" | "replace") => {
      const previous = title;
      title = answer.title;
      csrf = answer.csrf;
      active?.close();
      active = null;
      // A new frame element, not a new srcdoc: changing srcdoc adds an entry to the window's history, so Back would
      // step through the frame's documents instead of returning to the previous page. It keeps the old height until
      // the new page reports its own, so nothing below it jumps.
      if (!frame) return;
      const next = frame.ownerDocument.createElement("iframe");
      for (const name of frame.getAttributeNames()) if (name !== "srcdoc") next.setAttribute(name, frame.getAttribute(name) ?? "");
      next.title = answer.title;
      next.srcdoc = answer.document;
      next.addEventListener("load", connect);
      frame.removeEventListener("load", connect);
      frame.replaceWith(next);
      frame = next;
      wrapper.title = answer.title;
      if (document.title.startsWith(previous)) document.title = answer.title + document.title.slice(previous.length);
      if (url && url !== location.pathname + location.search) {
        if (mode === "push") history.pushState(null, "", url);
        else history.replaceState(null, "", url);
        (host.closest(".code-page-main") ?? document.scrollingElement)?.scrollTo(0, 0);
        wrapper.focus({ preventScroll: true });
      }
      shownAt = location.href;
      host.dispatchEvent(new CustomEvent(CODE_PAGE_CHANGED_EVENT));
    };

    /** One request to an own route as the viewer. A page answer replaces the frame's page. */
    const request = async (url: string, init: { method: string; contentType?: string; body?: string }, mode: "push" | "replace") => {
      const ticket = ++generation;
      const response = await fetch(url, {
        method: init.method,
        headers: {
          "X-Code-Page": "frame",
          ...(init.contentType ? { "Content-Type": init.contentType } : {}),
          ...(csrf ? { "X-Code-CSRF": csrf } : {}),
        },
        ...(init.method === "GET" ? {} : { body: init.body ?? "" }),
        credentials: "same-origin",
        cache: "no-store",
      });
      const body = await read(response);
      if (response.ok && response.headers.get("X-Code-Page") === "frame") {
        const answer = FrameAnswerSchema.parse(JSON.parse(body));
        // Only the latest navigation shows; an older answer that arrives late is dropped.
        // A POST answered in place keeps its address: only a GET or a redirect names the page it shows.
        const url = init.method === "GET" || response.redirected ? codeAddress(response.url) : null;
        if (!disposed && ticket === generation) show(answer, url, mode);
        return { status: response.status, page: true as const };
      }
      return { status: response.status, body, contentType: response.headers.get("Content-Type") ?? "" };
    };
    const failureCode = (body: string | undefined) => {
      try {
        const value: unknown = JSON.parse(body ?? "");
        return value && typeof value === "object" && "code" in value && typeof value.code === "string" ? value.code : undefined;
      } catch {
        return undefined;
      }
    };
    const failed = (message: string, titleText: string) => notify(() => toast.error(`${message} ${from()}`, { title: titleText }));

    /** Opens a page in the frame, in one of the requests the frame may have at once. */
    const load = async (url: string, mode: "push" | "replace") => {
      if (requests >= CODE_FRAME_LIMITS.concurrentRequests) return;
      requests++;
      try {
        const answer = await request(url, { method: "GET" }, mode);
        if (!("page" in answer)) failed(codePageFailure(t(), failureCode(answer.body), t().refreshFailed), t().refreshFailedTitle);
      } catch {
        if (!disposed) failed(t().refreshFailed, t().refreshFailedTitle);
      } finally {
        requests--;
      }
    };

    const handle = async (port: MessagePort, message: CodeFrameMessage) => {
      switch (message.type) {
        case "height":
          wrapper.style.height = `${Math.ceil(message.px)}px`;
          wrapper.style.minHeight = "0px";
          return;
        case "fetch": {
          const target = resolveFrameTarget(props.codeId, location.pathname, message.path);
          if (target?.kind !== "own") return send(port, { type: "result", id: message.id, error: "code_foreign_path" });
          if (requests >= CODE_FRAME_LIMITS.concurrentRequests || !requestRate())
            return send(port, { type: "result", id: message.id, error: "code_request_rate_limit" });
          requests++;
          try {
            const answer = await request(
              target.url,
              { method: message.method, contentType: message.contentType, body: message.body },
              "push",
            );
            if ("page" in answer) return send(port, { type: "result", id: message.id, value: answer });
            if (message.form && (answer.status < 200 || answer.status >= 300))
              failed(codePageFailure(t(), failureCode(answer.body), t().actionFailed), t().actionFailedTitle);
            return send(port, { type: "result", id: message.id, value: { status: answer.status, body: answer.body } });
          } catch {
            // A request whose answer is lost may have run: never repeated, and said so.
            const code = message.method === "GET" ? "code_request_failed" : "code_answer_lost";
            if (message.form) failed(codePageFailure(t(), code, t().actionFailed), t().outcomeUnknownTitle);
            return send(port, { type: "result", id: message.id, error: code });
          } finally {
            requests--;
          }
        }
        case "reload":
          if (!requestRate()) return;
          return load(location.pathname + location.search, "replace");
        case "open": {
          const target = resolveFrameTarget(props.codeId, location.pathname, message.href);
          if (!target) return notify(() => toast(`${t().linkRefused} ${from()}`, { title: t().codePage }));
          if (!requestRate()) return;
          if (target.kind === "own") return load(target.url, "push");
          // One question at a time, links and confirmations alike: a page that asks again while one is open asks nothing.
          if (confirming) return;
          confirming = true;
          try {
            const external = new URL(target.url);
            if (
              await prompts.confirm(attributed(t().openExternal({ host: external.host })), {
                title: t().openExternalTitle,
                confirmText: t().open,
              })
            )
              window.open(external.href, "_blank", "noopener,noreferrer");
          } finally {
            confirming = false;
          }
          return;
        }
        case "toast":
          notify(() => toast(`${message.text} ${from()}`, { variant: variants[message.tone], title: t().codePage }));
          return;
        case "confirm": {
          // One question at a time, links included; a page that asks again while one is open gets no.
          if (confirming) return send(port, { type: "result", id: message.id, value: false });
          confirming = true;
          try {
            const agreed = await prompts.confirm(attributed(message.text), {
              title: t().pageAsks,
              confirmText: message.confirm || t().confirm,
              ...(message.tone === "bad" ? { variant: "danger" as const } : {}),
            });
            return send(port, { type: "result", id: message.id, value: agreed === true });
          } finally {
            confirming = false;
          }
        }
        case "download": {
          if (!downloadRate()) return;
          const file = frameDownloadFile(message.rows, message.format);
          if (new TextEncoder().encode(file.text).byteLength > CODE_FRAME_LIMITS.downloadBytes)
            return notify(() => toast.error(`${t().downloadFailed} ${from()}`, { title: t().actionFailedTitle }));
          const link = document.createElement("a");
          link.href = URL.createObjectURL(new Blob([file.text], { type: file.mediaType }));
          link.download = frameDownloadName(message.name, message.format);
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 0);
          return;
        }
        case "on":
          subscribed = new Set(message.types);
          return;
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
        // A download's rows are counted before any parsing, so an oversized one costs no validation.
        const parsed = frameDownloadInBounds(event.data) ? CodeFrameMessageSchema.safeParse(event.data) : null;
        if (!parsed?.success) {
          if (++invalid > CODE_FRAME_LIMITS.invalidMessages) return channel.port1.close();
          // A refused request still gets its answer, so the page's promise settles instead of waiting forever.
          const id: unknown = event.data && typeof event.data === "object" ? (event.data as { id?: unknown }).id : undefined;
          if (channel.port1 === active && typeof id === "number" && Number.isSafeInteger(id) && id > 0)
            channel.port1.postMessage({ type: "result", id, error: "cloud_message_refused" });
          return;
        }
        if (parsed.data.type === "ready") {
          if (active && active !== channel.port1) active.close();
          active = channel.port1;
          active.postMessage({ type: "theme", theme: theme() });
          return;
        }
        if (channel.port1 === active) void handle(channel.port1, parsed.data);
      };
      // The frame's origin is opaque, so no origin can be named; the port itself is private to this frame.
      target.postMessage({ type: "cloud:connect" }, "*", [channel.port2]);
    };

    let shownAt = location.href;
    let hidden = false;
    const visibility = () => {
      if (document.visibilityState === "hidden") hidden = true;
      else if (hidden) {
        // Platform events reach open pages once the event service delivers them; until then a returning tab may
        // have missed some, so the page hears of every type it follows.
        hidden = false;
        if (active) for (const eventType of subscribed) active.postMessage({ type: "event", eventType });
      }
    };
    const returned = () => {
      if (location.href === shownAt) return;
      const url = codeAddress(location.href);
      if (url) void load(url, "replace");
    };
    const themes = new MutationObserver(() => active?.postMessage({ type: "theme", theme: theme() }));
    /** The frame inside the wrapper, once the wrapper's document stands. */
    const attach = () => {
      const inner = wrapper.contentDocument?.querySelector<HTMLIFrameElement>("iframe");
      if (!inner || inner === frame) return;
      frame?.removeEventListener("load", connect);
      frame = inner;
      inner.addEventListener("load", connect);
      connect();
    };
    wrapper.addEventListener("load", attach);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("popstate", returned);
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    attach();
    onCleanup(() => {
      disposed = true;
      active?.close();
      themes.disconnect();
      wrapper.removeEventListener("load", attach);
      frame?.removeEventListener("load", connect);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("popstate", returned);
      for (const notice of notices) notice.dismiss();
    });
  });
  return <span ref={anchor} hidden data-code-page-bridge="" />;
}
