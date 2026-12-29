import { createSignal, type JSX, onCleanup, untrack } from "solid-js";
import { readRailContext } from "../ssr/rail-context";
import { projectRailNavigation } from "../ssr/rail-navigation";
import { readShellData } from "../ssr/shell-data";
import type { FileProviderList } from "./choose-files-options";
import { FileWindow, type FileWindowProps } from "./file-window.port";
import { createFileWindowMemory, type FilePage } from "./file-window-memory";

/** The applications as the person's app bar shows them, the pinned ones first. */
const barOrder = (locale: string): string[] => {
  const rail = readRailContext();
  if (!rail) return [];
  const { shortcuts, apps } = projectRailNavigation(rail.apps, rail.settings, locale);
  return [...new Set([...shortcuts.flatMap((shortcut) => shortcut.appId ?? []), ...apps.map((app) => app.id)])];
};

/**
 * The window on a Cloud page: with the order of the person's app bar and what this browser keeps for them. A page that
 * changed hands still names its first person, so from then on it is asked for nothing about the person.
 *
 * The window has an owner before it has applications. Where the page names nobody, they wait until the server has named
 * the person, and without an answer they count as not loaded.
 */
export function FileWindowPage(props: Omit<FileWindowProps, "memory" | "order"> & { page: FilePage }): JSX.Element {
  const { page, locale } = untrack(() => ({ page: props.page, locale: props.caller().locale }));
  if (!page.changed) page.userId ??= readShellData()?.profile?.userId;
  const memory = createFileWindowMemory(page, () => props.caller());
  const [owned, setOwned] = createSignal<"asking" | "yes" | "no">(memory.named() ? "yes" : "asking");
  const look = async () => {
    await memory.check();
    setOwned(memory.named() ? "yes" : "no");
  };
  if (!memory.named()) void look();
  const providers = (): FileProviderList => (owned() === "yes" ? props.providers() : { state: owned() === "asking" ? "loading" : "error" });
  const retryProviders = () => {
    if (props.providers().state === "error") props.retryProviders();
    if (owned() !== "no") return;
    setOwned("asking");
    void look();
  };
  // Someone else signs in on another tab, so the person who comes back to this one may be the next.
  const back = () => void look();
  // A sign-out in another tab changes what this browser keeps, which needs no question.
  const signedOut = () => void memory.still();
  addEventListener("focus", back);
  addEventListener("storage", signedOut);
  onCleanup(() => {
    removeEventListener("focus", back);
    removeEventListener("storage", signedOut);
  });
  return (
    <FileWindow
      {...props}
      providers={providers}
      retryProviders={retryProviders}
      memory={memory}
      order={page.changed ? [] : barOrder(locale)}
    />
  );
}
