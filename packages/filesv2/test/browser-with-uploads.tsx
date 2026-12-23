import type { ComponentProps } from "solid-js";
import type { InspectorProps } from "../src/frontend/FileInspector";

type BrowserComponent = typeof import("../src/frontend/Browser").default;

/** Browser as the workspace mounts it, with an upload queue of its own. Import after the test's module mocks. */
export async function browserWithUploads() {
  const { default: Browser } = await import("../src/frontend/Browser");
  const { createFilesUploads } = await import("../src/frontend/files-uploads");
  return (props: Omit<ComponentProps<BrowserComponent>, "uploads">) => {
    const uploads = createFilesUploads();
    return <Browser {...props} uploads={uploads} />;
  };
}

/** An entry's details with their head, as a wide screen shows them. Import after the test's module mocks. */
export async function fileInspector() {
  const { createInspector } = await import("../src/frontend/FileInspector");
  return (props: InspectorProps) => createInspector(props).content();
}

/** The button of a menu inside `area`, by its words or its name. */
export const menuButton = (area: ParentNode, name: string): HTMLButtonElement => {
  const button = [...area.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')].find(
    (node) => node.getAttribute("aria-label") === name || node.textContent?.trim() === name,
  );
  if (!button) throw new Error(`No menu button "${name}".`);
  return button;
};

/** Opens the menu behind the button `name` inside `area` and gives its entries. */
export const openMenu = async (area: ParentNode, name: string): Promise<HTMLElement[]> => {
  const button = menuButton(area, name);
  if (button.getAttribute("aria-expanded") !== "true") button.click();
  for (let round = 0; round < 20; round++) await Promise.resolve();
  return [...button.ownerDocument.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')];
};
