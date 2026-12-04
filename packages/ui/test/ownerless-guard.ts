/** The prefix of the guard's report on the page's console, which the launcher reads (`ownerless-known.ts`). */
export const ownerlessMarker = "k2b-ownerless:";

/** What `pageErrors` reports for such a memo. */
export const ownerlessError = "Error: Solid: computations created outside a createRoot or render will never be disposed";

/**
 * Put before the page's own scripts (the launcher does, and @k2b/ui's harnesses put it first in their bundles): Solid's
 * development build warns about a memo or an effect made outside any owner (a condition in a JSX prop read from an
 * event handler, for one). The guard reports it on the page's console with the stack of where it was made, prefixed
 * with `ownerlessMarker`; the launcher counts it for the running test file, and `pageErrors` fails the test on it. Such
 * a computation is never disposed and runs again on every read. A debug message on the console, not a page error or
 * a console error, so a test's own `pageerror` or console error listener sees nothing of it and the launcher alone
 * decides (`ownerless-known.ts`).
 */
export const ownerlessGuard = `(() => {
  if (globalThis.__k2OwnerlessGuard) return;
  globalThis.__k2OwnerlessGuard = true;
  const warn = console.warn.bind(console);
  const report = console.debug.bind(console);
  console.warn = (...args) => {
    warn(...args);
    if (!String(args[0]).includes("computations created outside a \\\`createRoot\\\`")) return;
    report(${JSON.stringify(ownerlessMarker)} + " " + new Error(${JSON.stringify(ownerlessError.slice("Error: ".length))}).stack);
  };
})();
`;
