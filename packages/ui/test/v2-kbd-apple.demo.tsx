import { KeyboardPlatformProvider } from "../src/intl/keyboard-platform";
import { Demo as Shortcuts } from "./v2-kbd.demo";

// The server of a request from an Apple keyboard: its provider names the keyboard, as Cloud's Layout does.
export const Demo = () => (
  <KeyboardPlatformProvider platform="apple">
    <Shortcuts />
  </KeyboardPlatformProvider>
);
