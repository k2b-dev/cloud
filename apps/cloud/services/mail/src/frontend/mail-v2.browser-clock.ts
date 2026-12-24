/** The v2 tests' clock: a Friday morning, so the demo reads "gestern", "Mi." and "Mo." as in the mockup. */
export const MAIL_V2_NOW = "2026-11-27T10:00:00.000Z";

/** Pins only the page's Date to the server's frozen instant, so SSR and hydration name the same day (timers run). */
export const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};
