import { stat } from "node:fs/promises";
import { join, normalize, sep } from "node:path";

/**
 * Whether an address is one of a page and not of a file that a page loads. The address decides, because browsers send
 * `Sec-Fetch-Dest` only over https and to the own computer.
 */
export const isPageAddress = (pathname: string) => /(?:^|\/)[^./]*$|\.html$/.test(pathname);

/**
 * Answers a request from a folder the way a plain static server does: a folder's address ends with a slash and shows
 * its `index.html`, and an unknown address gets `404.html`. The redirect names no host, so it also works behind a proxy.
 */
export const staticFile = async (folder: string, request: Request): Promise<Response> => {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
  const headers = { "Cache-Control": "no-cache" };
  const url = new URL(request.url);
  let path: string;
  try {
    path = normalize(join(folder, decodeURIComponent(url.pathname)));
  } catch {
    return new Response(null, { status: 400 });
  }
  if (path.startsWith(normalize(folder + sep))) {
    const found = await stat(path).catch(() => undefined);
    if (found?.isFile()) return new Response(Bun.file(path), { headers });
    if (found?.isDirectory() && (await Bun.file(join(path, "index.html")).exists())) {
      if (url.pathname.endsWith("/")) return new Response(Bun.file(join(path, "index.html")), { headers });
      const name = url.pathname.split("/").at(-1);
      return new Response(null, { status: 301, headers: { ...headers, Location: `${name}/${url.search}` } });
    }
  }
  return new Response(Bun.file(join(folder, "404.html")), { status: 404, headers });
};
