import { crypto as stdCrypto, toHex } from "@k2b/stdlib";

/** Browser and CLI share the same formats and preserve a final newline. */
export const checksums = [
  { id: "sha256", label: "SHA-256" },
  { id: "sha384", label: "SHA-384" },
  { id: "sha512", label: "SHA-512" },
  { id: "git-blob", label: "Git blob (SHA-1)" },
  { id: "git-blob-sha256", label: "Git blob (SHA-256)" },
  { id: "fnv1a", label: "FNV-1a" },
] as const;

type Checksum = (typeof checksums)[number]["id"];

export async function hashText(algorithm: Checksum, input: string): Promise<string> {
  if (algorithm === "fnv1a") return stdCrypto.common.fnv1aHash(input);
  if (algorithm === "sha256") return stdCrypto.common.hash(input);
  const encoder = new TextEncoder();
  const bytes = encoder.encode(input);
  if (algorithm === "sha384" || algorithm === "sha512") {
    const digest = await crypto.subtle.digest(algorithm === "sha384" ? "SHA-384" : "SHA-512", bytes);
    return toHex(new Uint8Array(digest));
  }
  // Git hashes the object header and the uncompressed content. Length counts bytes, even for non-ASCII text.
  const header = encoder.encode(`blob ${bytes.length}\0`);
  const blob = new Uint8Array(header.length + bytes.length);
  blob.set(header);
  blob.set(bytes, header.length);
  const digest = await crypto.subtle.digest(algorithm === "git-blob" ? "SHA-1" : "SHA-256", blob);
  return toHex(new Uint8Array(digest));
}
