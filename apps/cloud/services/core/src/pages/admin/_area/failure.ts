/** The most signs of a failure that stands in a room of its own; the whole sentence is its tooltip. */
export const MOST = 110;

/** The words of a lost connection, which the API client gives the error; `undefined` for any other failure. */
export const connectionLost = (failure: unknown): string | undefined =>
  failure instanceof TypeError && typeof failure.cause === "string" ? failure.message : undefined;

/** The general sentence with the server's own words behind it: "Could not save: …". */
export const withReason = (general: string, reason?: string) => (reason ? `${general.replace(/[.\s]+$/, "")}: ${reason}` : general);

export const cut = (words: string) => (words.length > MOST ? `${words.slice(0, MOST - 1).trimEnd()}…` : words);
