import type { Page } from "playwright";
import type { At } from "./time-calendar-hand";

/** What stands on the page around the calendar, and what is dragged from there into it. */

/** Gives the calendar only a part of the window, `left` and `top` px from its edges and `right` px from the other side. */
export const besideCalendar = (page: Page, { left = 0, top = 0, right = 0 }: { left?: number; top?: number; right?: number }) =>
  page.evaluate(
    ({ left, top, right }) => {
      const root = document.getElementById("root")!;
      root.style.cssText = `position: fixed; left: ${left}px; top: ${top}px; right: ${right}px; bottom: 0; height: auto`;
    },
    { left, top, right },
  );

/** A card of the page that can be dragged into the calendar. The page hears what became of it as `outside …`. */
export const cardOutside = (page: Page, at: At, minutes = 45) =>
  page.evaluate(
    ({ at, minutes }) => {
      const card = document.createElement("div");
      card.id = "outside";
      card.style.cssText = `position: fixed; left: ${at.x - 40}px; top: ${at.y - 10}px; width: 80px; height: 20px; z-index: 9; touch-action: none`;
      document.body.append(card);
      card.addEventListener("pointerdown", (event) =>
        window.calendarPage.controller!.dragIn(event, { title: "Lieferschein", minutes }, ({ start, end, allDay }) =>
          window.calendarPage.heard.push(
            ["outside", start.toISOString().slice(0, 16), end.toISOString().slice(0, 16), ...(allDay ? ["all day"] : [])].join(" "),
          ),
        ),
      );
    },
    { at, minutes },
  );

/** What of a drag shows right now: the card at the pointer, and how many places are marked. */
export const dragged = (page: Page) =>
  page.evaluate(() => ({
    held: document.querySelector<HTMLElement>(".k2-tcal")!.dataset.carrying !== undefined,
    card: document.querySelectorAll(".k2-tcal-ghost").length,
  }));
