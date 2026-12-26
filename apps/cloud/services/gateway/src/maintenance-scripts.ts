import { brotliCompressSync, gzipSync, constants as zlib } from "node:zlib";
import { appAssetPath } from "@k2b/cloud/server/app-assets.ts";
import { chooseEncoding } from "./compression";
import { bundleMaintenanceScript, type ScriptName, scriptAsset } from "./maintenance-scripts-bundle";

/** Set by the image build, which bundles both scripts into `assets/` (`scripts/build-extras.ts`). */
declare const __CLOUD_APP_ASSETS__: string | undefined;

const read = (name: ScriptName): Promise<string> =>
  typeof __CLOUD_APP_ASSETS__ === "string" ? Bun.file(appAssetPath(scriptAsset(name))).text() : bundleMaintenanceScript(name);

const [offer, game] = await Promise.all([read("offer"), read("game")]);

/** Offers the game and loads it. The page carries it inline. */
export const OFFER_SCRIPT = offer;

const GAME_PATH_PREFIX = "/_cloud/gateway/game-";
/** Where this gateway serves the game: the checksum of the file is in its name, so it may be cached for good. */
export const GAME_SCRIPT_PATH = `${GAME_PATH_PREFIX}${new Bun.CryptoHasher("sha256").update(game).digest("hex").slice(0, 16)}.js`;
const GAME_PATH = /^\/_cloud\/gateway\/game-[0-9a-f]{16}\.js$/;

const plain = Buffer.from(game);
const bodies = {
  br: brotliCompressSync(plain, { params: { [zlib.BROTLI_PARAM_QUALITY]: zlib.BROTLI_MAX_QUALITY } }),
  gzip: gzipSync(plain, { level: 9 }),
};

/** `GET|HEAD` for the game's script, this gateway's or the one of an earlier version. */
export const isGameScriptRequest = (req: Request, url: URL): boolean =>
  (req.method === "GET" || req.method === "HEAD") && GAME_PATH.test(url.pathname);

/**
 * The game's script from memory, the same for everyone. A page from before an update of the gateway asks for a checksum
 * that is gone; it gets a „not found“ that no cache keeps, and offers the game again.
 */
export const gameScriptAnswer = (req: Request, url: URL): Response => {
  const headers = new Headers({ "X-Content-Type-Options": "nosniff" });
  if (url.pathname !== GAME_SCRIPT_PATH) {
    headers.set("Content-Type", "text/plain; charset=utf-8");
    headers.set("Cache-Control", "no-store");
    return new Response(req.method === "HEAD" ? null : "Not found", { status: 404, headers });
  }
  const encoding = chooseEncoding(req.headers.get("Accept-Encoding"));
  const body = encoding ? bodies[encoding] : plain;
  headers.set("Content-Type", "text/javascript; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("Vary", "Accept-Encoding");
  headers.set("Content-Length", String(body.byteLength));
  if (encoding) headers.set("Content-Encoding", encoding);
  return new Response(req.method === "HEAD" ? null : body, { headers });
};
