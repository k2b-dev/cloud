import { fieldInternals } from "../src/elements/internals";
import { anySignal } from "../src/internal/any-signal";
import { hidePopover, MODAL, POPOVER_OPEN, showPopover } from "../src/internal/top-layer";
import { isVisible } from "../src/internal/visible";

export const parts = { anySignal, fieldInternals, hidePopover, isVisible, MODAL, POPOVER_OPEN, showPopover };
Object.assign(window, { parts });
