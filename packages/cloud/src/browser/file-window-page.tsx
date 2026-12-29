import { type JSX, onCleanup, untrack } from "solid-js";
import { readRailContext } from "../ssr/rail-context";
import { projectRailNavigation } from "../ssr/rail-navigation";
import { readShellData } from "../ssr/shell-data";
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
 */
export function FileWindowPage(props: Omit<FileWindowProps, "memory" | "order"> & { page: FilePage }): JSX.Element {
  const { page, locale } = untrack(() => ({ page: props.page, locale: props.caller().locale }));
  if (!page.changed) page.userId ??= readShellData()?.profile?.userId;
  const memory = createFileWindowMemory(page, () => props.caller());
  // Someone else signs in on another tab, so the person who comes back to this one may be the next.
  const back = () => void memory.check();
  addEventListener("focus", back);
  onCleanup(() => removeEventListener("focus", back));
  return <FileWindow {...props} memory={memory} order={page.changed ? [] : barOrder(locale)} />;
}
