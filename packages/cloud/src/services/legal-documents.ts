import { createHash } from "node:crypto";
import * as settings from "./settings";

export type LegalDocumentKind = "terms" | "privacy";
export type LegalDocument = { kind: LegalDocumentKind; mode: "local" | "external"; value: string };

const KINDS: readonly LegalDocumentKind[] = ["terms", "privacy"];

/** The settings the agreed documents are made of, sorted: what an acceptance locks and reads again. */
export const LEGAL_DOCUMENT_KEYS = KINDS.flatMap((kind) => [`legal.${kind}.content`, `legal.${kind}.mode`, `legal.${kind}.url`]).sort();

/**
 * The documents a person agrees to and their version, a hash of both. Any change to what a document says or where it
 * lives gives a new version, so the next browser sign-in asks again. `read` resolves a setting; by default the cached
 * value, inside a transaction the stored one.
 */
export const legalDocuments = async (
  read: (key: string) => Promise<unknown> = settings.get,
): Promise<{ documents: LegalDocument[]; version: string }> => {
  const text = async (key: string) => {
    const value = await read(key);
    return typeof value === "string" ? value : "";
  };
  const document = async (kind: LegalDocumentKind): Promise<LegalDocument> => {
    const [mode, url, content] = await Promise.all([text(`legal.${kind}.mode`), text(`legal.${kind}.url`), text(`legal.${kind}.content`)]);
    return mode === "external" && url.trim()
      ? { kind, mode: "external", value: url.trim() }
      : { kind, mode: "local", value: content.trim() };
  };
  const documents = await Promise.all(KINDS.map(document));
  const version = createHash("sha256").update(JSON.stringify(documents)).digest("hex");
  return { documents, version };
};
