/** Part of the definition of a fingerprint, see `VersionSchema`. It never changes, whatever the size of an upload's parts. */
export const FINGERPRINT_PART_BYTES = 8 * 1024 ** 2;

/** Calculates the fingerprint that `VersionSchema` defines from chunks of any size. */
export const createFingerprint = () => {
  const whole = new Bun.CryptoHasher("sha256");
  let part = new Bun.CryptoHasher("sha256");
  let inPart = 0;
  let size = 0;
  const closePart = () => {
    whole.update(part.digest());
    part = new Bun.CryptoHasher("sha256");
    inPart = 0;
  };
  return {
    add(chunk: Uint8Array) {
      for (let start = 0; start < chunk.byteLength; ) {
        const piece = chunk.subarray(start, start + FINGERPRINT_PART_BYTES - inPart);
        part.update(piece);
        inPart += piece.byteLength;
        start += piece.byteLength;
        if (inPart === FINGERPRINT_PART_BYTES) closePart();
      }
      size += chunk.byteLength;
    },
    finish() {
      if (inPart > 0) closePart();
      return { size, fingerprint: whole.digest("hex") };
    },
  };
};
