import { type JSX, untrack } from "solid-js";
import { readRailContext } from "../ssr/rail-context";
import { projectRailNavigation } from "../ssr/rail-navigation";
import { readShellData } from "../ssr/shell-data";
import { FileWindow, type FileWindowProps } from "./file-window.port";
import { createFileWindowMemory } from "./file-window-memory";

/** The applications as the person's app bar shows them, the pinned ones first. */
const barOrder = (locale: string): string[] => {
  const rail = readRailContext();
  if (!rail) return [];
  const { shortcuts, apps } = projectRailNavigation(rail.apps, rail.settings, locale);
  return [...new Set([...shortcuts.flatMap((shortcut) => shortcut.appId ?? []), ...apps.map((app) => app.id)])];
};

/** The window on a Cloud page: with the order of the person's app bar and what this browser keeps for them. */
export function FileWindowPage(props: Omit<FileWindowProps, "memory" | "order"> & { generation: string | null }): JSX.Element {
  const memory = untrack(() =>
    createFileWindowMemory({ userId: readShellData()?.profile?.userId, generation: props.generation }, () => props.caller()),
  );
  return <FileWindow {...props} memory={memory} order={untrack(() => barOrder(props.caller().locale))} />;
}
