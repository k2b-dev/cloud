import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { beginNavigation, getFormUrl, Link, type LinkProps, linkClick, navigate, replaceUrl, savePageState } from "../../src/nav";
import { islandOwnsLink } from "../../src/nav-prefetch";

const disposers: Array<() => void> = [];

const setUrl = (url: string) => {
  (window as unknown as Window & { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(url);
};

const mountLink = (props: LinkProps): HTMLAnchorElement => {
  const root = document.createElement("div");
  document.body.append(root);
  disposers.push(render(() => Link(props), root));

  const anchor = root.querySelector("a");
  if (!anchor) throw new Error("Link did not render an anchor");
  return anchor;
};

const click = (anchor: HTMLAnchorElement, init: MouseEventInit = {}): MouseEvent => {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  anchor.dispatchEvent(event);
  return event;
};

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

afterEach(() => {
  while (disposers.length) disposers.pop()!();
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  Reflect.deleteProperty(document, "startViewTransition");
  setUrl("https://example.test/app?view=alpha");
});

describe("@k2b/ssr/nav browser behavior", () => {
  test("press and click agree when a persistent row gains or loses its island handler", () => {
    const [owns, setOwns] = createSignal(false);
    const open = mock(() => {});
    const link = mountLink({
      href: "/target",
      viewTransition: false,
      get onNavigate() {
        return owns() ? open : undefined;
      },
    });
    expect(islandOwnsLink(link)).toBe(false);
    setOwns(true);
    expect(islandOwnsLink(link)).toBe(true);
    expect(click(link).defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    setOwns(false);
    expect(islandOwnsLink(link)).toBe(false);
  });

  test("an enclosing sheet can finish Back before a link starts, and a later click still wins", async () => {
    const follow = mock(() => {});
    const opening = Promise.withResolvers<boolean>();
    const reading = Promise.withResolvers<void>();
    const link = mountLink({
      href: "/target",
      viewTransition: false,
      beforeNavigate: () => opening.promise,
      onNavigate: async ({ push }) => {
        follow();
        await reading.promise;
        push();
      },
    });
    expect(click(link).defaultPrevented).toBe(true);
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(true);
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(true);
    opening.resolve(true);
    await flushPromises();
    expect(follow).toHaveBeenCalledTimes(1);
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(true);
    reading.resolve();
    await flushPromises();
    expect(location.pathname).toBe("/target");
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(false);

    const closed = Promise.withResolvers<boolean>();
    const later = mountLink({ href: "/late", beforeNavigate: () => closed.promise, onNavigate: follow });
    click(later);
    click(mountLink({ href: "/later", viewTransition: false, onNavigate: ({ push }) => push() }));
    closed.resolve(true);
    await flushPromises();
    expect(follow).toHaveBeenCalledTimes(1);
    expect(location.pathname).toBe("/later");
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(false);
    click(mountLink({ href: "/blocked", beforeNavigate: () => false, onNavigate: follow }));
    await flushPromises();
    expect(follow).toHaveBeenCalledTimes(1);
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(false);
  });

  test("leaving the page releases a menu selection even when the overlay has not closed", async () => {
    const closing = Promise.withResolvers<boolean>();
    const follow = mock(() => {});
    click(mountLink({ href: "/late", beforeNavigate: () => closing.promise, onNavigate: follow }));
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(true);
    window.dispatchEvent(new Event("pagehide"));
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(false);
    closing.resolve(true);
    await flushPromises();
    expect(follow).not.toHaveBeenCalled();
  });

  test("a link in an overlay runs only when the page is back at the address of the click", async () => {
    const follow = mock(() => {});
    for (const [returned, calls] of [
      ["https://example.test/menu?view=open", 0],
      ["https://example.test/menu?view=favorites", 1],
    ] as const) {
      setUrl("https://example.test/menu?view=favorites");
      const closing = Promise.withResolvers<boolean>();
      click(mountLink({ href: "/note", viewTransition: false, beforeNavigate: () => closing.promise, onNavigate: follow }));
      setUrl(returned);
      closing.resolve(true);
      await flushPromises();
      expect(follow).toHaveBeenCalledTimes(calls);
      expect(window.location.href).toBe(returned);
      expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(false);
    }
  });

  test("an explicit query started while a menu closes owns the pending state, even on the same URL", async () => {
    setUrl("https://example.test/menu");
    const closing = Promise.withResolvers<boolean>();
    const follow = mock(() => {});
    click(mountLink({ href: "/late", beforeNavigate: () => closing.promise, onNavigate: follow }));
    const current = beginNavigation();
    closing.resolve(true);
    await flushPromises();
    expect(follow).not.toHaveBeenCalled();
    expect(current.signal.aborted).toBe(false);
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(true);
    current.finish();
  });

  test("a second link owns the result and the pending indicator even when the first ignores abort", async () => {
    setUrl("https://example.test/app?view=alpha");
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const assign = spyOn(window.location, "assign");
    const signals: AbortSignal[] = [];
    const link = (href: string, ready: Promise<void>) =>
      mountLink({
        href,
        onNavigate: async ({ signal, push, fallback }) => {
          signals.push(signal);
          await ready;
          push();
          if (href === "/older") {
            fallback();
            throw new Error("superseded");
          }
        },
      });
    try {
      click(link("/older", first.promise));
      expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(true);
      click(link("/newer", second.promise));
      expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
      first.resolve();
      await flushPromises();
      expect(window.location.pathname).toBe("/app");
      expect(assign).not.toHaveBeenCalled();
      expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(true);
      second.resolve();
      await flushPromises();
      expect(window.location.pathname).toBe("/newer");
      expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(false);
    } finally {
      assign.mockRestore();
    }
  });

  test("navigation can skip document capture and still respects native links", async () => {
    const capture = mock(() => ({}));
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: capture });
    const onNavigate = mock(() => {});
    click(mountLink({ href: "/immediate", viewTransition: false, onNavigate }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(capture).not.toHaveBeenCalled();
    for (const props of [{ rel: "external" }, { download: "" }, { target: "_blank" }]) {
      expect(click(mountLink({ ...props, href: "/native", onNavigate })).defaultPrevented).toBe(false);
    }
    expect(onNavigate).toHaveBeenCalledTimes(1);
    await flushPromises();
  });

  test("replaceUrl changes only local state and does not supersede a query", () => {
    window.history.replaceState({ selection: 2 }, "", "/app?view=alpha");
    const length = window.history.length;
    const request = beginNavigation();
    replaceUrl("?view=beta#chosen");
    expect(window.history.state).toEqual({ selection: 2 });
    expect(window.history.length).toBe(length);
    expect(window.location.href).toBe("https://example.test/app?view=beta#chosen");
    expect(request.signal.aborted).toBe(false);
    expect(() => replaceUrl("/another")).toThrow(TypeError);
    expect(() => replaceUrl("https://other.example/app")).toThrow(TypeError);
    navigate("/newer", { viewTransition: false });
    expect(request.signal.aborted).toBe(true);
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(false);
  });

  test("saving list progress preserves the URL, other state and a pending query", () => {
    window.history.replaceState(null, "", "/app?view=alpha");
    const length = window.history.length;
    const request = beginNavigation();
    try {
      savePageState({ selection: 2, rows: 20 });
      savePageState({ rows: 60 });
      expect(window.history.state).toEqual({ selection: 2, rows: 60 });
      expect(window.history.length).toBe(length);
      expect(window.location.search).toBe("?view=alpha");
      expect(request.signal.aborted).toBe(false);
      window.history.replaceState(["custom"], "");
      savePageState({ rows: 100 });
      expect(window.history.state).toEqual(["custom"]);
    } finally {
      request.finish();
    }
  });

  test("a host can skip view capture for all its enhanced links", async () => {
    const capture = mock(() => ({}));
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: capture });
    const onNavigate = mock(() => {});
    const link = mountLink({ href: "/immediate", onNavigate });
    link.parentElement!.setAttribute("data-nav-transition", "none");
    click(link);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(capture).not.toHaveBeenCalled();
    await flushPromises();
  });

  test("a link in a menu mounted beside the shell respects its transition setting", async () => {
    const shell = document.createElement("main");
    shell.setAttribute("data-nav-shell", "example");
    shell.setAttribute("data-nav-transition", "none");
    document.body.append(shell);
    const capture = mock(() => ({}));
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: capture });
    const onNavigate = mock(() => {});
    click(mountLink({ href: "/menu", onNavigate }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(capture).not.toHaveBeenCalled();
    await flushPromises();
  });

  test("a delayed view capture cannot write history over a newer navigation", () => {
    let update: (() => void) | undefined;
    Object.defineProperty(document, "startViewTransition", {
      configurable: true,
      value: (callback: () => void) => {
        update = callback;
      },
    });
    navigate("/slow");
    expect(update).toBeDefined();
    navigate("/chosen", { viewTransition: false });
    update?.();
    expect(window.location.pathname).toBe("/chosen");
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(false);
  });

  test("a traversal or pagehide cancels an outstanding island navigation", () => {
    const first = beginNavigation();
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(first.signal.aborted).toBe(true);
    const second = beginNavigation();
    first.finish();
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(true);
    window.dispatchEvent(new Event("pagehide"));
    expect(second.signal.aborted).toBe(true);
    expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(false);
  });

  test("keeps reactive anchor props synchronized with island state", async () => {
    const [view, setView] = createSignal<"alpha" | "beta">("alpha");
    const alpha = mountLink({
      href: "/app?view=alpha",
      get class() {
        return view() === "alpha" ? "active" : "inactive";
      },
      onNavigate: (navigation) => {
        setView("alpha");
        navigation.replaceWith();
      },
      children: "alpha",
    });
    const beta = mountLink({
      href: "/app?view=beta",
      get class() {
        return view() === "beta" ? "active" : "inactive";
      },
      onNavigate: (navigation) => {
        setView("beta");
        navigation.replaceWith();
      },
      children: "beta",
    });

    click(beta);
    await flushPromises();
    expect(alpha.className).toBe("inactive");
    expect(beta.className).toBe("active");
    expect(window.location.search).toBe("?view=beta");

    click(alpha);
    await flushPromises();
    expect(alpha.className).toBe("active");
    expect(beta.className).toBe("inactive");
    expect(window.location.search).toBe("?view=alpha");
  });

  test("supports Solid bound onClick handlers", () => {
    let received = "";
    const anchor = mountLink({
      href: "/target",
      onClick: [
        (data: string, event) => {
          received = data;
          event.preventDefault();
        },
        "bound-data",
      ],
      children: "bound",
    });

    const event = click(anchor);

    expect(received).toBe("bound-data");
    expect(event.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe("/app");
  });

  test("leaves same-document hash links to native browser behavior", () => {
    const anchor = mountLink({ href: "#details", children: "details" });

    const event = click(anchor);

    expect(event.defaultPrevented).toBe(false);
  });

  test("leaves handlerless links to native document navigation", () => {
    const pushState = spyOn(window.history, "pushState");
    const anchor = mountLink({ href: "/target", replace: true, scroll: "preserve", children: "target" });

    const event = click(anchor);

    expect(event.defaultPrevented).toBe(false);
    expect(pushState).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/target");
    pushState.mockRestore();
  });

  test("uses the browser-resolved anchor URL for enhanced navigation", async () => {
    setUrl("https://example.test/current/page");
    const anchor = mountLink({
      href: "child?tab=two",
      onNavigate: (navigation) => navigation.push(),
      children: "child",
    });
    Object.defineProperty(anchor, "href", {
      configurable: true,
      value: "https://example.test/base/child?tab=two",
    });

    click(anchor);
    await flushPromises();

    expect(window.location.href).toBe("https://example.test/base/child?tab=two");
  });

  test("falls back to document navigation when async onNavigate fails", async () => {
    const error = new Error("load failed");
    const consoleError = spyOn(console, "error").mockImplementation(() => undefined);
    const anchor = mountLink({
      href: "/recovery",
      onNavigate: async () => {
        throw error;
      },
      children: "recovery",
    });

    click(anchor);
    await flushPromises();

    expect(consoleError).toHaveBeenCalledWith("[@k2b/ssr/nav] onNavigate failed; falling back to document navigation.", error);
    expect(window.location.pathname).toBe("/recovery");
    consoleError.mockRestore();
  });

  test("keeps callback helper semantics and uses one view transition", async () => {
    const pushState = spyOn(window.history, "pushState");
    const replaceState = spyOn(window.history, "replaceState");
    const startViewTransition = mock((callback: () => void | Promise<void>) => {
      void callback();
      return {};
    });
    Object.defineProperty(document, "startViewTransition", {
      configurable: true,
      value: startViewTransition,
    });
    const anchor = mountLink({
      href: "/target",
      onNavigate: (navigation) => {
        navigation.push(undefined, { replace: true, viewTransition: true });
      },
      children: "target",
    });

    click(anchor);
    await flushPromises();

    expect(pushState).toHaveBeenCalledTimes(1);
    expect(replaceState).not.toHaveBeenCalled();
    expect(startViewTransition).toHaveBeenCalledTimes(1);
    pushState.mockRestore();
    replaceState.mockRestore();
  });

  test("does not repeat a document fallback when the callback later rejects", async () => {
    const error = new Error("late failure");
    const consoleError = spyOn(console, "error").mockImplementation(() => undefined);
    const assign = spyOn(window.location, "assign");
    const anchor = mountLink({
      href: "/target",
      onNavigate: async (navigation) => {
        navigation.fallback("/fallback");
        throw error;
      },
      children: "target",
    });

    click(anchor);
    await flushPromises();

    expect(assign).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/fallback");
    assign.mockRestore();
    consoleError.mockRestore();
  });

  test("preserves native behavior for modified, targeted, and download clicks", () => {
    const onNavigate = mock(() => {});
    const modified = mountLink({ href: "/modified", onNavigate });
    const targeted = mountLink({ href: "/targeted", target: "_blank", onNavigate });
    const download = mountLink({ href: "/download", download: "download.txt", onNavigate });

    expect(click(modified, { metaKey: true }).defaultPrevented).toBe(false);
    expect(click(targeted).defaultPrevented).toBe(false);
    expect(click(download).defaultPrevented).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  test("Link respects the document target unless its own target overrides it", () => {
    const calls: string[] = [];
    const anchor = mountLink({
      href: "/note",
      viewTransition: false,
      onNavigate: ({ href }) => {
        calls.push(href);
      },
    });
    document.head.innerHTML = '<base target="_blank">';
    expect(click(anchor).defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
    anchor.target = "_SELF";
    expect(click(anchor).defaultPrevented).toBe(true);
    anchor.target = "";
    expect(click(anchor).defaultPrevented).toBe(true);
    expect(calls).toEqual(["/note", "/note"]);
  });

  test("delegated clicks distinguish leave checks from local navigation without taking the event", () => {
    const anchor = document.createElement("a");
    anchor.href = "/note";
    anchor.innerHTML = "<span>Open</span>";
    document.body.append(anchor);
    const clicks: boolean[] = [];
    const leaving: boolean[] = [];
    anchor.addEventListener("click", (event) => {
      clicks.push(linkClick(event) === anchor);
      leaving.push(linkClick(event, { includeDocument: true }) === anchor);
      expect(event.defaultPrevented).toBe(false);
      event.preventDefault();
    });
    const label = anchor.querySelector("span")!;
    label.click();
    anchor.rel = "nofollow EXTERNAL";
    label.click();
    anchor.target = "_parent";
    label.click();
    anchor.target = " _self ";
    label.click();
    expect(clicks).toEqual([true, false, false, false]);
    expect(leaving).toEqual([true, true, false, false]);
  });

  test("GET replaces an action's query, keeps repeated values in order and leaves the submitter in control", () => {
    const form = document.createElement("form");
    form.setAttribute("action", "results?old=1#heading");
    form.innerHTML = '<input name="tag" value="a b"><input disabled name="skip"><input name="tag" value="c">';
    document.body.append(form);
    const actions: string[] = [];
    const urls: Array<string | undefined> = [];
    form.addEventListener("submit", (event) => {
      const url = getFormUrl(event, (action) => {
        actions.push(action.pathname);
        return action.pathname === "/results";
      });
      urls.push(url?.href);
      expect(event.defaultPrevented).toBe(false);
      event.preventDefault();
    });
    const submit = () => form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    submit();
    form.action = "/other";
    submit();
    form.action = "https://elsewhere.test/results";
    submit();
    expect(actions).toEqual(["/results", "/other"]);
    expect(urls).toEqual(["https://example.test/results?tag=a+b&tag=c#heading", undefined, undefined]);
  });
});
