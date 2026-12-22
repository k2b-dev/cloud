import { beginNavigation, type LinkNavigateEvent } from "@k2b/ssr/nav";
import { batch, createSignal, onCleanup } from "solid-js";
import { invokeCapabilityWithDataSchema } from "../../capabilities/client";
import type { CodePageInvoke } from "./data";
import {
  type CodeSourceTabInitial,
  type CodeSourceTabSelection,
  loadSourceTabInitial,
  loadSourceTabView,
  sourceTabSelection,
} from "./source-tab-load";

/** A file, version or comparison can take several reads. All of them belong to one choice in the code tab. */
export function createSourceReader(codeId: string) {
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const [pending, setPending] = createSignal<CodeSourceTabSelection | null>(null);
  const read = async (
    selection: CodeSourceTabSelection | null,
    accept: (result: CodeSourceTabInitial) => void,
    link?: LinkNavigateEvent,
  ) => {
    const owner = link ?? beginNavigation();
    const signal = AbortSignal.any([lifetime.signal, owner.signal]);
    const clear = () => setPending(null);
    const invoke: CodePageInvoke = (invocation, schema) => {
      signal.throwIfAborted();
      return invokeCapabilityWithDataSchema({ ...invocation, signal }, schema);
    };
    try {
      if (signal.aborted) return;
      const url = new URL(window.location.href);
      signal.addEventListener("abort", clear, { once: true });
      setPending(selection ?? sourceTabSelection(url));
      const result = await (selection ? loadSourceTabView(invoke, codeId, selection) : loadSourceTabInitial(invoke, codeId, url)).catch(
        () => ({ state: "error" }) as const,
      );
      // The response can already be in the browser when another navigation aborts this one.
      if (!signal.aborted)
        batch(() => {
          clear();
          accept(result);
        });
    } finally {
      signal.removeEventListener("abort", clear);
      if ("finish" in owner) owner.finish();
    }
  };
  return { pending, read };
}
