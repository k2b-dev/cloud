import { registerElements } from "./index";

const ui = registerElements();
if (!("ui" in window)) Object.defineProperty(window, "ui", { value: ui, configurable: true });
