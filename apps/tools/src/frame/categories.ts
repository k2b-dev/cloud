import type { ToolCategory } from "../tools/tool";

/**
 * The categories in the order of the overview, each with its symbol and its data colour, so the areas read apart at a
 * glance. Their names are in the messages of the frame. A category without a tool stands nowhere.
 */
export const categories: readonly { id: ToolCategory; icon: string; color: string }[] = [
  { id: "images", icon: "photo", color: "#0e7490" },
  { id: "documents", icon: "files", color: "#1d4ed8" },
  { id: "text", icon: "text-size", color: "#7c3aed" },
  { id: "security", icon: "shield-lock", color: "#be123c" },
  { id: "network", icon: "network", color: "#0f766e" },
];
