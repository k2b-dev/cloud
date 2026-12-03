/**
 * Put before a test bundle that carries Solid's development build: its warning about a memo or an effect made outside
 * any owner (a condition in a JSX prop read from an event handler, for one) becomes a page error, with the stack of
 * where it was made, so `pageErrors` fails the test. Such a computation is never disposed and runs again on every read.
 */
export const ownerlessGuard = `(() => {
  if (globalThis.__k2OwnerlessGuard) return;
  globalThis.__k2OwnerlessGuard = true;
  const warn = console.warn.bind(console);
  console.warn = (...args) => {
    warn(...args);
    if (!String(args[0]).includes("computations created outside a \\\`createRoot\\\`")) return;
    const error = new Error("Solid: computations created outside a createRoot or render will never be disposed");
    setTimeout(() => {
      throw error;
    });
  };
})();
`;
