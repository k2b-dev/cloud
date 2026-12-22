/** An explicit empty target overrides the page's default. Reserved names are case-insensitive. */
export const browsingTarget = (element: HTMLAnchorElement | HTMLFormElement, submitter?: HTMLElement | null) =>
  (
    submitter?.getAttribute("formtarget") ??
    element.getAttribute("target") ??
    element.ownerDocument.querySelector("base[target]")?.getAttribute("target") ??
    ""
  ).toLowerCase();

const documentOnly = (element: HTMLAnchorElement | HTMLFormElement) =>
  element.hasAttribute("data-nav-document") || /(^|\s)external(\s|$)/i.test(element.getAttribute("rel") ?? "");

/** A native navigation of an ancestor also supersedes any pending changes in this frame. */
export const linkTarget = (event: MouseEvent, anchor: HTMLAnchorElement) => {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    anchor.hasAttribute("download")
  )
    return;
  const target = browsingTarget(anchor);
  if (target === "_top" || target === "_parent") return "ancestor";
  if (!target || target === "_self") return documentOnly(anchor) ? "document" : "self";
};

export const sameTabLink = (event: MouseEvent) => {
  // The composed path reaches a link inside a shadow root, where event.target is the host.
  const anchor = event
    .composedPath()
    .find((node): node is HTMLAnchorElement => node instanceof window.HTMLAnchorElement && node.hasAttribute("href"));
  if (!anchor) return;
  const target = linkTarget(event, anchor);
  if (target) return { anchor, target };
};

/**
 * The anchor for a plain click or press in this frame. Check the origin and route before taking the click.
 * Only observers such as leave guards should include links that require a full document load.
 */
export const linkClick = (event: MouseEvent, options?: { includeDocument?: boolean }): HTMLAnchorElement | undefined => {
  const link = sameTabLink(event);
  if (link && (link.target === "self" || (link.target === "document" && options?.includeDocument))) return link.anchor;
};

export const parseUrl = (href: string, base?: string): URL | undefined => {
  try {
    return new URL(href, base);
  } catch {
    return undefined;
  }
};

/** The URL a plain local GET form would submit. Check its action before collecting any fields. */
export const getFormUrl = (event: SubmitEvent, accepts?: (action: URL) => boolean): URL | undefined => {
  const form = event.target;
  if (event.defaultPrevented || !event.cancelable || !(form instanceof HTMLFormElement)) return;
  if (
    documentOnly(form) ||
    (form.getAttribute("method") ?? "get").toLowerCase() !== "get" ||
    (form.getAttribute("enctype") ?? "application/x-www-form-urlencoded").toLowerCase() !== "application/x-www-form-urlencoded" ||
    event.submitter?.matches("[formaction],[formmethod],[formenctype],[formtarget],[name],input[type=image],[data-nav-document]")
  )
    return;
  const target = browsingTarget(form);
  if (target && target !== "_self") return;
  const url = parseUrl(form.getAttribute("action") || window.location.href, form.ownerDocument.baseURI);
  if (!url || url.origin !== window.location.origin || (accepts && !accepts(url))) return;
  // A GET replaces the action query. Preserve repeated fields, omit disabled controls and leave files native.
  const params = new URLSearchParams();
  for (const [name, value] of new FormData(form)) {
    if (typeof value !== "string") return;
    params.append(name, value);
  }
  url.search = params.toString();
  return url;
};
