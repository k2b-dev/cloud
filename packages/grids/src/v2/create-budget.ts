/** rsql's budget for one statement; a template's whole installation shares one such deadline (bases.ts). */
export const RSQL_STATEMENT_MS = 30_000;

/**
 * How long making a base may take at most: a template's installation deadline and the final response read. The API
 * holds the request this long (api/v2-bases.ts). Browser-safe: no server import.
 */
export const BASE_CREATE_MS = 2 * RSQL_STATEMENT_MS;

/**
 * How long the dialog "Neue Base" waits for an answer before it looks whether the base came: the server's bound plus
 * one statement budget, because the server's clock starts on receipt, later than the dialog's, and its last step
 * (publishing the base) may still finish past its bound.
 */
export const BASE_CREATE_WAIT_MS = BASE_CREATE_MS + RSQL_STATEMENT_MS;
