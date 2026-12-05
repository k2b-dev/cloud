/** rsql's budget for one statement; a template's whole installation shares one such deadline (bases.ts). */
export const RSQL_STATEMENT_MS = 30_000;

/**
 * How long making a base may take at most: a template's installation deadline and the final response read. The API
 * holds the request this long (api/v2-bases.ts); the dialog "Neue Base" waits as long, then looks whether the base came.
 * Browser-safe: no server import.
 */
export const BASE_CREATE_MS = 2 * RSQL_STATEMENT_MS;
