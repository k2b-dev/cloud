import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createFingerprint, FINGERPRINT_PART_BYTES } from "./fingerprint";

const sha256 = (...parts: Uint8Array[]) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest();
};
const fingerprintOf = (content: Uint8Array, chunk: number) => {
  const fingerprint = createFingerprint();
  for (let start = 0; start < content.byteLength; start += chunk) fingerprint.add(content.subarray(start, start + chunk));
  return fingerprint.finish();
};
const bytes = (size: number) => Uint8Array.from({ length: size }, (_, index) => (index * 31 + (index >> 13)) % 251);

test("is the SHA-256 of the SHA-256 values of the parts, as the type says", () => {
  // Written out once, so that no change of the code can change the definition of stored values.
  expect(fingerprintOf(new Uint8Array(), 1)).toEqual({
    size: 0,
    fingerprint: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  });
  expect(fingerprintOf(new TextEncoder().encode("abc"), 2)).toEqual({
    size: 3,
    fingerprint: "4f8b42c22dd3729b519ba6f68d2da7cc5b2d606d05daed5ad5128cc03e6c6358",
  });
  expect(FINGERPRINT_PART_BYTES).toBe(8_388_608);
});

test("does not depend on how the bytes arrive, also at the borders of a part", () => {
  for (const size of [FINGERPRINT_PART_BYTES - 1, FINGERPRINT_PART_BYTES, FINGERPRINT_PART_BYTES + 1, 2 * FINGERPRINT_PART_BYTES + 77]) {
    const content = bytes(size);
    const parts: Uint8Array[] = [];
    for (let start = 0; start < size; start += FINGERPRINT_PART_BYTES)
      parts.push(sha256(content.subarray(start, start + FINGERPRINT_PART_BYTES)));
    const expected = { size, fingerprint: sha256(...parts).toString("hex") };
    for (const chunk of [65_536, 1_000_003, FINGERPRINT_PART_BYTES, size]) expect(fingerprintOf(content, chunk)).toEqual(expected);
  }
});
