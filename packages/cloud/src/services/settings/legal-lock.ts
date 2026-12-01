import type { sql } from "../../runtime/clients";

type SqlClient = typeof sql;

/** The settings the agreed legal documents are made of (terms and privacy policy), sorted. */
export const LEGAL_DOCUMENT_KEYS: readonly string[] = ["terms", "privacy"]
  .flatMap((kind) => [`legal.${kind}.content`, `legal.${kind}.mode`, `legal.${kind}.url`])
  .sort();

const LEGAL = new Set(LEGAL_DOCUMENT_KEYS);

/** Whether a change to one of `keys` changes the agreed documents. */
export const touchesLegalDocuments = (keys: Iterable<string>): boolean => [...keys].some((key) => LEGAL.has(key));

/**
 * Holds every legal document setting until the transaction ends, always the whole set and in one order, before any
 * other setting's lock. Every change of a document (any write, reset or first write of its key) and every acceptance
 * of the documents take it, so an acceptance decides on the documents as they stay until it commits, and two of
 * them never wait on each other in opposite order. The locks are the ones the administration's versioned save takes.
 */
export const lockLegalDocuments = async (tx: SqlClient): Promise<void> => {
  for (const key of LEGAL_DOCUMENT_KEYS) await tx`SELECT pg_advisory_xact_lock(hashtext(${`settings:${key}`}))`;
};
