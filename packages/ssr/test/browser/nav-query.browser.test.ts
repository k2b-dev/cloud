import { afterEach, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { beginNavigation, createNavigation, listenPopState, trackNavigation } from "../../src/nav";

let dispose: () => void;
const fixture = () => {
  history.replaceState({ owner: "fixture" }, "", "/app?item=a");
  return createRoot((stop) => {
    dispose = stop;
    const [source, setSource] = createSignal("a");
    const [shown, show] = createSignal("a");
    const [error, fail] = createSignal<Error | null>(null);
    const nav = createNavigation({
      source,
      setSource: (target) => {
        fail(null);
        setSource(target);
      },
      href: (item) => `/app?item=${item}`,
      ready: () => source() === shown(),
      error,
    });
    nav.follow((url) => url.searchParams.get("item") ?? undefined);
    const traverse = (item: string) => {
      history.replaceState(null, "", "/app?item=" + item);
      window.dispatchEvent(new PopStateEvent("popstate"));
    };
    return { nav, source, show, shown, fail, traverse };
  });
};

const pending = () => document.documentElement.hasAttribute("data-nav-pending");
afterEach(() => {
  dispose();
  history.replaceState(null, "", "/app?view=alpha");
});

test("entry metadata belongs to the confirmed result, including after a retry and traversal", () => {
  history.replaceState({ search: true }, "", "/app?item=a");
  const length = history.length;
  const { nav, source, show, fail } = createRoot((stop) => {
    dispose = stop;
    const [source, setSource] = createSignal({ item: "a", fromSearch: true });
    const [shown, show] = createSignal("a");
    const [error, fail] = createSignal<Error>();
    const nav = createNavigation({
      source,
      setSource: (target) => {
        fail(undefined);
        setSource(target);
      },
      href: (target) => `/app?item=${target.item}`,
      state: (target) => (target.fromSearch ? { search: true } : null),
      ready: () => source().item === shown(),
      error,
    });
    nav.follow((url, state) => ({
      item: url.searchParams.get("item")!,
      fromSearch: !!state && typeof state === "object" && "search" in state,
    }));
    return { source, nav, show, fail };
  });
  const next = { item: "b", fromSearch: false };
  nav.navigate(next);
  fail(new Error("offline"));
  expect(nav.failed()?.target).toEqual(next);
  expect(history.length).toBe(length);
  expect(history.state).toEqual({ search: true });
  nav.failed()?.retry();
  show("b");
  expect(history.length).toBe(length + 1);
  expect(history.state).toBeNull();
  history.replaceState({ search: true }, "", "/app?item=a");
  window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  expect(source()).toEqual({ item: "a", fromSearch: true });
  fail(new Error("offline"));
  expect(location.search).toBe("?item=b");
  expect(history.state).toBeNull();
  nav.cancel();
  expect(nav.failed()).toBeUndefined();
  expect(history.length).toBe(length + 1);
});

test("independent panes share progress without cancelling each other's selection", () => {
  const close = createRoot((stop) => {
    dispose = stop;
    const [active, setActive] = createSignal(true);
    trackNavigation(active);
    trackNavigation(() => true);
    return () => setActive(false);
  });
  const first = beginNavigation();
  const second = beginNavigation();
  expect(first.signal.aborted).toBe(true);
  first.finish();
  second.finish();
  close();
  expect(pending()).toBe(true);
  dispose();
  expect(pending()).toBe(false);
});

test("the shown source owns history until the latest query succeeds", () => {
  const { nav, source, show, shown } = fixture();
  const length = history.length;
  expect(pending()).toBe(false);
  nav.navigate("b");
  nav.navigate("c");
  expect(pending()).toBe(true);
  expect(shown()).toBe("a");
  show("b");
  expect(location.search).toBe("?item=a");
  expect(source()).toBe("c");
  show("c");
  expect(location.search).toBe("?item=c");
  expect(history.length).toBe(length + 1);
  expect(pending()).toBe(false);
});

test("a failed filter returns to the applied source and offers just the failed target again", () => {
  const { nav, source, show, fail } = fixture();
  const length = history.length;
  nav.navigate("b", { replace: true });
  const error = new Error("offline");
  fail(error);
  expect(nav.failed()?.error).toBe(error);
  expect(source()).toBe("a");
  expect(pending()).toBe(false);
  expect(location.search).toBe("?item=a");
  nav.failed()?.retry();
  expect(source()).toBe("b");
  show("b");
  expect(nav.failed()).toBeUndefined();
  expect(location.search).toBe("?item=b");
  expect(history.length).toBe(length);
  expect(history.state).toEqual({ owner: "fixture" });
});

test("traversal does not add entries, rolls back on failure, and loses to a newer intent", () => {
  const { nav, source, show, fail, traverse } = fixture();
  const length = history.length;
  traverse("b");
  expect(source()).toBe("b");
  show("b");
  expect(pending()).toBe(false);
  traverse("c");
  fail(new Error("offline"));
  expect(location.search).toBe("?item=b");
  expect(source()).toBe("b");
  expect(history.length).toBe(length);
  nav.navigate("d");
  const other = beginNavigation();
  expect(source()).toBe("b");
  show("d");
  expect(location.search).toBe("?item=b");
  expect(pending()).toBe(true);
  other.finish();
  expect(pending()).toBe(false);
});

test("choosing the shown item again ends the pending choice without another entry", () => {
  const { nav, source, show } = fixture();
  const length = history.length;
  nav.navigate("b");
  nav.navigate("a");
  expect(source()).toBe("a");
  expect(history.length).toBe(length);
  expect(location.search).toBe("?item=a");
  expect(pending()).toBe(false);
  show("b");
  expect(location.search).toBe("?item=a");
});

test("cancellation and disposal never leave progress behind", () => {
  const { nav, source } = fixture();
  nav.navigate("b");
  nav.cancel();
  expect(source()).toBe("a");
  expect(pending()).toBe(false);
  nav.navigate("b");
  dispose();
  expect(pending()).toBe(false);
});

test("cancelling an unresolved Back keeps the address on the visible result", () => {
  const { nav, source, shown, traverse } = fixture();
  const length = history.length;
  traverse("b");
  nav.cancel();
  expect(source()).toBe(shown());
  expect(location.search).toBe("?item=a");
  expect(history.length).toBe(length);
  expect(pending()).toBe(false);
});

test("another control can interrupt Back without leaving its unread address behind", () => {
  const { source, shown, traverse } = fixture();
  const length = history.length;
  traverse("b");
  const other = beginNavigation();
  other.cancel();
  expect(source()).toBe(shown());
  expect(location.search).toBe("?item=a");
  expect(history.length).toBe(length);
  expect(pending()).toBe(false);
});

test("a history handler taking over before the old listener sees the traversal keeps the arriving address", () => {
  const { source, shown, traverse } = fixture();
  const stop = listenPopState(({ beginNavigation }) => beginNavigation().finish());
  try {
    traverse("b");
    expect(location.search).toBe("?item=b");
    expect(source()).toBe(shown());
    expect(pending()).toBe(false);
  } finally {
    stop();
  }
});

test("two traversals to the same URL own separate arrivals", () => {
  const { source, show, traverse } = fixture();
  traverse("b");
  traverse("b");
  expect(source()).toBe("b");
  show("b");
  expect(location.search).toBe("?item=b");
  expect(pending()).toBe(false);
});

test("a failed filter that overtakes Back rolls back the address once, and retry replaces it", () => {
  const { nav, source, show, fail, traverse } = fixture();
  const length = history.length;
  traverse("b");
  nav.navigate("c", { replace: true });
  nav.navigate("d", { replace: true });
  fail(new Error("offline"));
  expect(source()).toBe("a");
  expect(location.search).toBe("?item=a");
  nav.failed()?.retry();
  show("d");
  expect(location.search).toBe("?item=d");
  expect(history.length).toBe(length);
  expect(pending()).toBe(false);
});

test("a second traversal wins while the first traversal is pending", () => {
  const { source, show, traverse } = fixture();
  traverse("b");
  traverse("c");
  show("b");
  expect(source()).toBe("c");
  expect(location.search).toBe("?item=c");
  show("c");
  expect(location.search).toBe("?item=c");
  expect(pending()).toBe(false);
});
