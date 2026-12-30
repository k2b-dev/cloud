/** Builds small messages by hand, so a test can say exactly what is unusual about them. */
/** Bytes that look random and are the same in every run. */
export const noise = (length: number, seed = 1) => {
  const bytes = Buffer.alloc(length);
  let state = seed;
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    bytes[index] = state >>> 16;
  }
  return bytes;
};

export const lines = (bytes: Uint8Array, width = 76, eol = "\r\n") =>
  Buffer.from(bytes)
    .toString("base64")
    .match(new RegExp(`.{1,${width}}`, "g"))
    ?.join(eol) ?? "";

export type Section = { headers?: string[]; body: string };
export const attachment = (body: string, encoding = "base64", name = "plan.bin"): Section => ({
  headers: [
    "Content-Type: application/octet-stream",
    `Content-Transfer-Encoding: ${encoding}`,
    `Content-Disposition: attachment; filename="${name}"`,
  ],
  body,
});
export const text: Section = { headers: ["Content-Type: text/plain; charset=utf-8"], body: "Hello,\r\n\r\nthe plan is attached." };
export const multipart = (sections: Section[], { boundary = "=_frontier", type = "mixed", eol = "\r\n", close = true } = {}) =>
  Buffer.from(
    [
      "From: Ada Example <ada@sender.example>",
      "To: office@receiver.example",
      "Subject: Plan",
      "MIME-Version: 1.0",
      `Content-Type: multipart/${type}; boundary="${boundary}"`,
      "",
      "This is a message with several parts.",
      ...sections.flatMap((section) => [`--${boundary}`, ...(section.headers ?? []), "", section.body]),
      ...(close ? [`--${boundary}--`, ""] : []),
    ].join(eol),
    "latin1",
  );
