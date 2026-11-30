import { prompts, type ToastHandle, toast } from "@k2b/ui";
import { onCleanup, onMount } from "solid-js";
import { z } from "zod";
import {
  CODE_FRAME_LIMITS,
  type CodeFrameMessage,
  CodeFrameMessageSchema,
  frameDownloadFile,
  frameDownloadName,
  frameRate,
  resolveFrameTarget,
} from "./frame-bridge";
import { codePageFailure, codePageMessages } from "./page-messages";
import { CODE_PAGE_CHANGED_EVENT } from "./page-request";

/** What hosting answers the host for the next page of its frame (`X-Code-Page: frame`). */
const FrameAnswerSchema = z.strictObject({
  document: z.string(),
  title: z.string(),
  takesInput: z.boolean(),
  csrf: z.string().nullable(),
});

const variants = { info: "default", ok: "success", warn: "warning", bad: "error" } as const;

/**
 * The Cloud side of the `cloud` bridge. It hands the frame a private port on every new document and answers only
 * what the contract allows: requests to this Code's own routes as the viewer, its own dialogs and notices drawn
 * outside the frame, downloads it builds itself, and the frame's height. It renders nothing of its own.
 */
export default function CodePageFrame(props: { codeId: string; csrf: string | null; locale: string; title: string }) {
  let anchor: HTMLSpanElement | undefined;
  onMount(() => {
    const host = anchor?.closest<HTMLElement>("[data-code-page-host]");
    const first = host?.querySelector<HTMLIFrameElement>("iframe[data-code-page-frame]");
    if (!host || !first) return;
    let frame: HTMLIFrameElement = first;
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
    const toastRate = frameRate(CODE_FRAME_LIMITS.toastsPerMinute, 60_000);
    const downloadRate = frameRate(CODE_FRAME_LIMITS.downloadsPerMinute, 60_000);
    const notify = (handle: ToastHandle) => notices.add(handle);
    /** The page's name, short enough for a notice's title, so a notice always says which page it comes from. */
    const source = () => ([...title].length > 32 ? `${[...title].slice(0, 31).join("")}…` : title);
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
      const next = frame.cloneNode(false) as HTMLIFrameElement;
      next.title = answer.title;
      next.srcdoc = answer.document;
      next.addEventListener("load", connect);
      frame.removeEventListener("load", connect);
      frame.replaceWith(next);
      frame = next;
      if (document.title.startsWith(previous)) document.title = answer.title + document.title.slice(previous.length);
      host.querySelector("[data-code-provenance-warning]")?.toggleAttribute("data-form", answer.takesInput);
      if (url && url !== location.pathname + location.search) {
        if (mode === "push") history.pushState(null, "", url);
        else history.replaceState(null, "", url);
        (host.closest(".code-page-main") ?? document.scrollingElement)?.scrollTo(0, 0);
        frame.focus({ preventScroll: true });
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
    const failed = (message: string, titleText: string) => notify(toast.error(message, { title: titleText }));

    const load = async (url: string, mode: "push" | "replace") => {
      try {
        const answer = await request(url, { method: "GET" }, mode);
        if (!("page" in answer)) failed(codePageFailure(t(), failureCode(answer.body), t().refreshFailed), t().refreshFailedTitle);
      } catch {
        if (!disposed) failed(t().refreshFailed, t().refreshFailedTitle);
      }
    };

    const handle = async (port: MessagePort, message: CodeFrameMessage) => {
      switch (message.type) {
        case "height":
          frame.style.height = `${Math.ceil(message.px)}px`;
          frame.style.minHeight = "0px";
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
          if (!target) return notify(toast(t().linkRefused, { title: source() }));
          if (!requestRate()) return;
          if (target.kind === "own") return load(target.url, "push");
          const external = new URL(target.url);
          if (await prompts.confirm(t().openExternal({ host: external.host }), { title: t().openExternalTitle, confirmText: t().open }))
            window.open(external.href, "_blank", "noopener,noreferrer");
          return;
        }
        case "toast":
          if (toastRate()) notify(toast(message.text, { variant: variants[message.tone], title: source() }));
          return;
        case "confirm": {
          // One question at a time; a page that asks again while one is open gets no.
          if (confirming) return send(port, { type: "result", id: message.id, value: false });
          confirming = true;
          try {
            const agreed = await prompts.confirm(message.text, {
              title: t().pageAsks({ title: source() }),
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
            return notify(toast.error(t().downloadFailed, { title: t().actionFailedTitle }));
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
      const target = frame.contentWindow;
      if (!target || disposed) return;
      const channel = new MessageChannel();
      let invalid = 0;
      channel.port1.onmessage = (event: MessageEvent) => {
        const parsed = CodeFrameMessageSchema.safeParse(event.data);
        if (!parsed.success) {
          if (++invalid > CODE_FRAME_LIMITS.invalidMessages) channel.port1.close();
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
    frame.addEventListener("load", connect);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("popstate", returned);
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    connect();
    onCleanup(() => {
      disposed = true;
      active?.close();
      themes.disconnect();
      frame.removeEventListener("load", connect);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("popstate", returned);
      for (const notice of notices) notice.dismiss();
    });
  });
  return <span ref={anchor} hidden data-code-page-bridge="" />;
}
