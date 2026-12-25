import { crypto } from "@k2b/stdlib";

// The formats are those of `@k2b/stdlib`, the same as in the Tools app. This file only tells which field is wrong.

export type Problem =
  | { field: "payload"; reason: "notEncrypted" }
  | { field: "key"; reason: "hexKey" | "wrongKey" }
  | { field: "publicKey"; reason: "notPublicKey" }
  | { field: "privateKey"; reason: "notPrivateKey" | "wrongPrivateKey" };

export type Result = { ok: true; text: string } | ({ ok: false } & Problem);

const done = (text: string): Result => ({ ok: true, text });
const wrong = (problem: Problem): Result => ({ ok: false, ...problem });

/** Without stretching, the key is the key material itself, in hex. */
const isHexKey = (key: string) => /^(?:[0-9a-f]{2})+$/i.test(key);

/** Whether a text is long enough and can be used to make a fast (HKDF) encryption with. */
export const fastKeyFits = (key: string) => key.length >= 16 && isHexKey(key);

export const encryptText = async (payload: string, key: string, stretched: boolean): Promise<Result> => {
  if (!stretched && !fastKeyFits(key)) return wrong({ field: "key", reason: "hexKey" });
  return done(await crypto.symmetric.encrypt({ payload, key, stretched }));
};

export const decryptText = async (payload: string, key: string): Promise<Result> => {
  // a pasted value often ends with a new line or comes wrapped into lines
  const data = payload.replace(/\s+/g, "").toLowerCase();
  // version, stretched or not, then salt, initialisation vector and at least the tag: 46 bytes
  if (!/^0[12]0[01](?:[0-9a-f]{2}){44,}$/.test(data)) return wrong({ field: "payload", reason: "notEncrypted" });
  if (data.slice(2, 4) === "00" && !isHexKey(key)) return wrong({ field: "key", reason: "hexKey" });
  try {
    return done(await crypto.symmetric.decrypt({ payload: data, key }));
  } catch {
    return wrong({ field: "key", reason: "wrongKey" });
  }
};

const keyShape = (prefix: "P01" | "S01") => new RegExp(`^${prefix}:[A-Za-z0-9+/]+={0,2}:[A-Za-z0-9+/]+={0,2}$`);

export const encryptFor = async (payload: string, publicKey: string): Promise<Result> => {
  const key = publicKey.replace(/\s+/g, "");
  const notPublicKey = () => wrong({ field: "publicKey", reason: "notPublicKey" });
  if (!keyShape("P01").test(key)) return notPublicKey();
  try {
    return done(await crypto.asymmetric.encrypt({ payload, publicKey: key }));
  } catch {
    return notPublicKey();
  }
};

export const decryptWith = async (payload: string, privateKey: string): Promise<Result> => {
  const data = payload.replace(/\s+/g, "");
  const key = privateKey.replace(/\s+/g, "");
  if (!keyShape("S01").test(key)) return wrong({ field: "privateKey", reason: "notPrivateKey" });
  const notEncrypted = () => wrong({ field: "payload", reason: "notEncrypted" });
  if (!/^[A-Za-z0-9+/]+={0,2}:[A-Za-z0-9+/]{20,}={0,2}$/.test(data)) return notEncrypted();
  try {
    return done(await crypto.asymmetric.decrypt({ payload: data, privateKey: key }));
  } catch (error) {
    // AES-GCM refuses with an `OperationError`; anything else failed before it, on the key or on the text
    if (error instanceof Error && error.name === "OperationError") return wrong({ field: "privateKey", reason: "wrongPrivateKey" });
    try {
      // a key that can encrypt to itself is readable, so the text is what is wrong
      const [, , ecdh] = key.split(":");
      await globalThis.crypto.subtle.importKey(
        "pkcs8",
        Uint8Array.from(atob(ecdh!), (sign) => sign.charCodeAt(0)),
        { name: "ECDH", namedCurve: "P-256" },
        false,
        ["deriveBits"],
      );
    } catch {
      return wrong({ field: "privateKey", reason: "notPrivateKey" });
    }
    return notEncrypted();
  }
};
