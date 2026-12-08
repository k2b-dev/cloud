/**
 * Reads `value` as a plain call (internal). A condition written in a JSX prop becomes a memo each time the prop is read;
 * a behaviour that reads the prop from an event handler, outside any owner, would make one there that is never
 * disposed (Solid's "computations created outside a `createRoot`"). Inside this call it is an ordinary expression.
 */
export const noMemo = <T>(value: () => T): T => value();
