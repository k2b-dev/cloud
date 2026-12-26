import { generateHydrationScript, renderToString } from "solid-js/web";
import { type CalendarScene, TimeCalendarScene } from "./v2-time-calendar.fixture";

export const render = (scene: CalendarScene) => renderToString(() => <TimeCalendarScene scene={scene} />);
export const script = generateHydrationScript();
