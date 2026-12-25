import { expect, test } from "bun:test";
import { crypto } from "@k2b/stdlib";
import { decryptText, decryptWith, encryptFor, encryptText } from "./cipher";
import { encryptionMessages } from "./messages";

// Made with the encryption page of the Tools app in a running Cloud, with made-up keys and texts.
const text = "Grüße aus der Werkstatt 🌱\nzweite Zeile";
const password = "erfundenes-kennwort";
const hexKey = "00112233445566778899aabbccddeeff";
const stretched =
  "0101274c8cb937038157d277b4d3e1be4efaaa17f80b426ab036ea3a031663ffbd26fe5e88fb5416a462e6108225510f90547a7c4334b992fe7ff5cbcf58b182ad0f0d5c604cc59ad64f7b676cd906529871a14fb41a115194";
const fast =
  "0100f4e7ae75fd9b832276eae34cb3f2696d3aa4e99d163029e8635c5ec68b9713979126d19b5707b5525e699f83cf383f67a4d21c1ca2233c1b92858ebea88c6f05d0112200466585badc06418560720bc8db18f7bd32d0ce";
const publicKey =
  "P01:MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAExbBU7z8UGAanOdIb9imrytlbXaskIIaMyXf7MJnMsF5tc6m7mCNHSB7NgV/9KKvqn5H4krYY0Toflbjt5dopvQ==:MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEr6GMixR+AUIS7NRgnD/049QtTIecvQKUqW/9vnFoOZpbSdCiP8bK2ZI7Nu4CPLkx0Dp9Iv0UP6PDEMAK/WeOCQ==";
const privateKey =
  "S01:MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgS472I5F5tpcyW0bKzz7cJksCMDz8+s8qxZmmMxCobrShRANCAATFsFTvPxQYBqc50hv2KavK2VtdqyQghozJd/swmcywXm1zqbuYI0dIHs2BX/0oq+qfkfiSthjROh+VuO3l2im9:MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg498GLtYRgrEArklpvu8bE3YWMlfFfsNZfrKpPNQ4PWShRANCAASvoYyLFH4BQhLs1GCcP/Tj1C1Mh5y9ApSpb/2+cWg5mltJ0KI/xsrZkjs27gI8uTHQOn0i/RQ/o8MQwAr9Z44J";
const forPair =
  "BFAG8LC/2RHUcRxvj8Umi8fWPb1xvraI+u7k6/jTMkjkgwz58fcCkahc1tWXFVL88/tjfFszqoaXIb+uh74IhXo=:At1d6Wfp124vA5hr48favHZ4PxjLR68WPEhyg89BIoKPdgbtDoltTV9MrbmfIU8IWWF1wTQ8zuCD6TtHjMTPz065L7K/M+vt";

test("what the Tools app encrypted opens here, stretched, not stretched and for a key pair", async () => {
  expect(await decryptText(stretched, password)).toEqual({ ok: true, text });
  expect(await decryptText(fast, hexKey)).toEqual({ ok: true, text });
  expect(await decryptWith(forPair, privateKey)).toEqual({ ok: true, text });
});

test("a pasted value may end with a new line or come wrapped, and keys are taken as they are", async () => {
  const wrapped = (value: string) => ` ${value.replace(/.{40}/g, "$&\n")}\n`;
  expect(await decryptText(wrapped(stretched), password)).toEqual({ ok: true, text });
  expect(await decryptWith(wrapped(forPair), wrapped(privateKey))).toEqual({ ok: true, text });
  const made = await encryptFor(text, wrapped(publicKey));
  expect(made.ok && (await decryptWith(made.text, privateKey))).toEqual({ ok: true, text });
});

test("a wrong key or a changed text is named at its field", async () => {
  expect(await decryptText(stretched, "falsch")).toEqual({ ok: false, field: "key", reason: "wrongKey" });
  expect(await decryptText(fast, "ffeeddccbbaa99887766554433221100")).toEqual({ ok: false, field: "key", reason: "wrongKey" });
  expect(await decryptText(fast, password)).toEqual({ ok: false, field: "key", reason: "hexKey" });
  const changed = stretched.slice(0, -1) + (stretched.endsWith("0") ? "1" : "0");
  expect(await decryptText(changed, password)).toEqual({ ok: false, field: "key", reason: "wrongKey" });
  const other = await crypto.asymmetric.generate();
  expect(await decryptWith(forPair, other.privateKey)).toEqual({ ok: false, field: "privateKey", reason: "wrongPrivateKey" });
});

test("what is no encrypted text or no key is named at its field", async () => {
  for (const payload of [text, "0101abcd", stretched.slice(0, 91), ""])
    expect(await decryptText(payload, password), payload).toEqual({ ok: false, field: "payload", reason: "notEncrypted" });
  expect(await decryptWith(text, privateKey)).toEqual({ ok: false, field: "payload", reason: "notEncrypted" });
  for (const key of ["", password, publicKey, "S01:abc:def"])
    expect(await decryptWith(forPair, key), key).toEqual({ ok: false, field: "privateKey", reason: "notPrivateKey" });
  for (const key of ["", password, privateKey, "P01:abc:def"])
    expect(await encryptFor(text, key), key).toEqual({ ok: false, field: "publicKey", reason: "notPublicKey" });
});

test("without stretching only a hex key of 16 characters or more encrypts", async () => {
  for (const key of [password, "00112233", "00112233445566778"])
    expect(await encryptText(text, key, false), key).toEqual({ ok: false, field: "key", reason: "hexKey" });
});

test("very long text goes through", async () => {
  const long = "äöü 🌱 ".repeat(50_000);
  const made = await encryptText(long, password, true);
  expect(made.ok && (await decryptText(made.text, password))).toEqual({ ok: true, text: long });
});

test("the words are complete in German", () => {
  expect(encryptionMessages.check()).toEqual([]);
  expect(encryptionMessages.resolve(["de"]).t.encrypt).toBe("Verschlüsseln");
});
