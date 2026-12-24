import { purposeSecretCipher } from "@k2b/cloud/services";
import type { UserFilesCall } from "./activity";
import type { UnixIdentity } from "./posix";

/**
 * A page's continuation as the person holds it: sealed (AES-256-GCM with a key for this purpose only, derived from the
 * platform's secret) and bound to the listing it continues. It says nothing of where the page ended among entries the
 * person may not see, and it only continues that listing; one that was changed, or belongs to another listing, does not
 * open. The sealed bytes travel as base64url, so a Filegate cursor of its full length still fits the API's limit.
 */
const cursors = () => purposeSecretCipher("filesv2.cursor.v1");
const PREFIX = "c1.";
// nonce (12 bytes) and tag (16 bytes) of the cipher's "v1:nonce:tag:bytes" form, in hex
const NONCE = 12;
const TAG = 16;

export const sealCursor = (value: unknown, listing: string): string => {
  const [, nonce, tag, bytes] = cursors().encrypt(JSON.stringify(value), listing).split(":");
  return `${PREFIX}${Buffer.from(`${nonce}${tag}${bytes}`, "hex").toString("base64url")}`;
};

/** The continuation's content, or undefined when it does not open for this listing. */
export const openCursor = (value: string, listing: string): unknown => {
  if (!value.startsWith(PREFIX)) return undefined;
  const sealed = Buffer.from(value.slice(PREFIX.length), "base64url");
  if (sealed.length < NONCE + TAG) return undefined;
  const parts = [sealed.subarray(0, NONCE), sealed.subarray(NONCE, NONCE + TAG), sealed.subarray(NONCE + TAG)].map((part) =>
    part.toString("hex"),
  );
  try {
    return JSON.parse(cursors().decrypt(`v1:${parts.join(":")}`, listing));
  } catch {
    return undefined;
  }
};

/**
 * Who reads a listing, for binding its continuation: the access subject of the request and, on FreeIPA, the Unix
 * identity Filegate reads as. Another person, or the same person under another identity, holds a cursor that does not
 * open.
 */
export const readerOf = (subject: UserFilesCall["accessSubject"], unix: UnixIdentity | null | undefined): string =>
  JSON.stringify([
    subject.type === "user"
      ? ["user", subject.userId, subject.delegatedByServiceAccountId ?? null]
      : ["service_account", subject.serviceAccountId],
    unix ? [unix.uid, [...unix.gids].sort((a, b) => a - b)] : null,
  ]);
