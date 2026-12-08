import type { platformMessages } from "./platform-messages";

export const SHELL_SHORTCUT_ORDER = ["cloud.search", "cloud.panel"] as const;
/** The shell's always-present shortcuts, without their actions; ShellRuntime adds the actions. */
export const shellShortcuts = (t: ReturnType<typeof platformMessages.resolve>["t"], options: { panel?: boolean } = {}) => [
  { id: "cloud.search", title: t.openGlobalSearch, description: t.globalSearchDescription, icon: "ti ti-search", shortcut: "mod+k" },
  ...(options.panel
    ? [
        {
          id: "cloud.panel",
          title: t.togglePanel,
          description: t.togglePanelDescription,
          icon: "ti ti-layout-sidebar-right",
          shortcut: "mod+j",
        },
      ]
    : []),
];
