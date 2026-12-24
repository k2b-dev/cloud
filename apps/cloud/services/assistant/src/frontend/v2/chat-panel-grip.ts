import { type GripOptions, useGrip } from "@k2b/ui/v2";

/**
 * The side panel's grip: v2's column grip (pointer drag, arrows, Home/End, Enter back to the default, the separator's
 * values). The panel is a drawing the chat's `Canvas` holds (mockup-port standard), so it takes the behaviour from
 * here, as the ported parts take theirs from the screen around them.
 */
export const useChatPanelGrip = (options: GripOptions) => useGrip(options);
