/**
 * The shell's data of a request (rail, announcements, Help, panel consent, code approvals, screen preferences), read
 * only for a page that shows the shell. The platform renders a page first; `Layout` asks for the data with
 * `requireShellData`, and while it is unread the render stops with `ShellDataNeeded`, the wrapper reads it once and
 * renders again. A page without the shell, such as one in the Empfang frame, reads none of it (#4889). `Layout` is the
 * outermost part of a page, so the first render stops before it drew anything.
 */

/** The request's shell data is unread: the wrapper reads it and renders the page again. */
export class ShellDataNeeded extends Error {
  constructor() {
    super("The shell's data of this request is read before the page renders again.");
    this.name = "ShellDataNeeded";
  }
}

const unread = new WeakMap<object, () => Promise<unknown>>();

/** Keeps how a request reads its shell data, until a part of the shell asks for it. */
export const deferShellData = (context: object, read: () => Promise<unknown>): void => {
  unread.set(context, read);
};

/** Called by every part of the shell before it reads the request's shell data. */
export const requireShellData = (context: object): void => {
  if (unread.has(context)) throw new ShellDataNeeded();
};

/** Reads the request's shell data once; a request that needs none or read it already reads nothing. */
export const readShellData = async (context: object): Promise<void> => {
  const read = unread.get(context);
  unread.delete(context);
  await read?.();
};
