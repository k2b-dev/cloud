import type { UpcomingSlot } from "../../../contracts";
import { joinedSlot } from "./utils";

/** The sign-up dialog lists shifts in steps of this many days, starting today in the venue's time zone. */
export const SIGNUP_PAGE_DAYS = 14;

/** The shifts the dialog offers: those with a free place that the viewer does not have yet. */
export const signupSlots = (slots: readonly UpcomingSlot[], userId: string): UpcomingSlot[] =>
  slots.filter((slot) => !slot.full && !joinedSlot(slot, userId));
