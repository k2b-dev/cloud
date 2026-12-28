import { hydrate } from "solid-js/web";
import { browserClock } from "../src/v2/time-calendar/clock";
import { watchPress } from "../src/v2/time-calendar/press";
import { TimeCalendarScene } from "./v2-time-calendar.fixture";

hydrate(() => <TimeCalendarScene scene={window.calendarScene ?? {}} />, document.getElementById("root")!);
window.calendarPress = { watchPress, clock: browserClock };
document.body.dataset.hydrated = "";
