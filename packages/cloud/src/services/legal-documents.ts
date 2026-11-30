import { createHash } from "node:crypto";
import * as settings from "./settings";

export type LegalDocumentKind = "terms" | "privacy";
export type LegalDocument = { kind: LegalDocumentKind; mode: "local" | "external"; value: string };

/**
 * The documents a person agrees to and their version, a hash of both. Any change to what a document says or where it
 * lives gives a new version, so the next browser sign-in asks again.
 */
export const legalDocuments = async (): Promise<{ documents: LegalDocument[]; version: string }> => {
  const document = async (kind: LegalDocumentKind): Promise<LegalDocument> => {
    const [mode, url, content] = await Promise.all([
      settings.get<string>(`legal.${kind}.mode`),
      settings.get<string>(`legal.${kind}.url`),
      settings.get<string>(`legal.${kind}.content`),
    ]);
    return mode === "external" && url?.trim()
      ? { kind, mode: "external", value: url.trim() }
      : { kind, mode: "local", value: (content ?? "").trim() };
  };
  const documents = await Promise.all([document("terms"), document("privacy")]);
  const version = createHash("sha256").update(JSON.stringify(documents)).digest("hex");
  return { documents, version };
};
