import { Frame } from "./v2-nav-compact.demo";

// The same frame without a head, as the Assistant's chat draws it: its column starts with its content, so the buttons of
// a drawer or a collapsed sidebar stand in a row of their own; its main action is a menu of what can be created.
export const Demo = () => <Frame headless />;
