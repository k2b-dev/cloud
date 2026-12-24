import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { hashText } from "./checksums";

// From git hash-object --stdin in SHA-1 and SHA-256 repositories, with the input piped verbatim.
const blobs = [
  ["", "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391", "473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813"],
  ["Frühling 🌱", "a811ff73f68a795f2e50e75f447c5119b1275357", "e58728db526b876440c9f3090ff0efb9784340e555eafa1f31b43bf4773b3f98"],
  ["Frühling 🌱\n", "acf9bc17aa6d703de03c355cc2513c1b6ecb9c29", "80f3b1033cfcbd39540a2e8cf2b00984f9f700db2fafefa52e673c663bcc6b29"],
] as const;

test("Git blob IDs include the byte length and preserve a final newline", async () => {
  for (const [input, sha1, sha256] of blobs) {
    expect(await hashText("git-blob", input)).toBe(sha1);
    expect(await hashText("git-blob-sha256", input)).toBe(sha256);
  }
});

test("plain text digests use exactly the entered text", async () => {
  for (const algorithm of ["sha256", "sha384", "sha512"] as const) {
    for (const [input] of blobs) {
      expect(await hashText(algorithm, input)).toBe(createHash(algorithm).update(input).digest("hex"));
    }
  }
});
