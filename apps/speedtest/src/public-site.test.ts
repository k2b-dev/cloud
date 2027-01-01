import { expect, test } from "bun:test";
import { mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** A production bundle catches island discovery, manifest and runtime asset seams. */
test("standalone production page serves localized SSR and local assets without cookies or Cloud", async () => {
  const root = resolve(import.meta.dir, "../../..");
  const outdir = await mkdtemp(join(tmpdir(), "speedtest-site-"));
  const removeBuild = async (directory: string): Promise<void> => {
    // Enumerate the owned build before deleting individual files and empty directories.
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await removeBuild(path);
      else await unlink(path);
    }
    await rmdir(directory);
  };
  let process: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined;
  let build: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined;
  try {
    build = Bun.spawn(["bun", "apps/speedtest/scripts/build.ts", "--outdir", outdir], {
      cwd: root,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, stdout, stderr] = await Promise.all([build.exited, new Response(build.stdout).text(), new Response(build.stderr).text()]);
    if (code !== 0) throw new Error(`Production build failed: ${stdout}\n${stderr}`);
    const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = reservation.port!;
    await reservation.stop(true);
    const origin = `http://127.0.0.1:${port}`;
    process = Bun.spawn(["bun", join(outdir, "server.js")], {
      cwd: outdir,
      env: { ...Bun.env, SPEEDTEST_HOST: "127.0.0.1", SPEEDTEST_PORT: String(port), SPEEDTEST_PUBLIC_URL: origin, SPEEDTEST_UDP_PORT: "" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const reader = process.stdout.getReader();
    const deadline = setTimeout(() => {
      void reader.cancel();
    }, 10_000);
    try {
      const ready = await reader.read();
      expect(new TextDecoder().decode(ready.value)).toContain("Speedtest HTTP listening");
    } finally {
      clearTimeout(deadline);
      reader.releaseLock();
    }
    const local = (path: string) => fetch(`${origin}${path}`, { signal: AbortSignal.timeout(5_000) });
    for (const [locale, title, action] of [
      ["de", "Internet-Speedtest", "Test starten"],
      ["en", "Internet speed test", "Start test"],
    ]) {
      const response = await local(`/${locale}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-language")).toBe(locale!);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(response.headers.get("content-security-policy")).toContain("font-src 'self' data:");
      const html = await response.text();
      expect(html).toContain(`<html lang="${locale}">`);
      expect(html).toContain(`<body class="k2-ui">`);
      expect(html).toContain(`data-k2-part="Text" data-type="body" >${title}</span>`);
      expect(html).toContain(action!);
      // the four figures stand in the server's markup, each with its unit, before a measurement
      expect(html).toContain(`class="spd-figs"`);
      expect(html.match(/<small>(Mbit\/s|ms)<\/small>/g)?.length).toBe(4);
      expect(html).not.toContain(`data-k2-part="Loading"`);
      // the command stands word by word (each word whole), so its text is read without the markup
      const text = html.replace(/<!--[\s\S]*?-->|<[^>]+>/g, "");
      expect(text).toContain("node speedtest.mjs");
      expect(text).not.toContain("cld tools speedtest --server");
      expect(html).toContain(`rel="canonical" href="${origin}/${locale}"`);
      expect(html).toContain(origin);
      const stylesheet = html.match(/href="(\/assets\/site-[a-z0-9]+\.css)"/)?.[1];
      expect(stylesheet).toBeDefined();
      const css = await local(stylesheet!);
      expect(css.status).toBe(200);
      expect(css.headers.get("content-type")).toContain("text/css");
      expect(css.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      const styles = await css.text();
      expect(styles).toContain(".k2-ui");
      // The page waits for its stylesheet, so each part of the icon font is a file that loads with the first icon it draws.
      const icons = new Set([...styles.matchAll(/url\(\.\/(tabler-icons-[^)]+\.woff2)\)/g)].map((match) => match[1]!));
      expect(icons.size).toBeGreaterThan(40);
      for (const icon of icons) {
        const font = await local(`/assets/${icon}`);
        expect(font.status, icon).toBe(200);
        expect(font.headers.get("content-type"), icon).toBe("font/woff2");
        // Only a name with a hash of the content may stay in a browser. The complete font has the same name in every version.
        const hashed = /-[0-9a-f]{16}\.woff2$/.test(icon);
        expect(font.headers.get("cache-control"), icon).toBe(hashed ? "public, max-age=3600" : "no-cache");
        await font.body?.cancel();
      }
      // The browser asks for the complete font on every use, so an unchanged one must not travel again.
      const complete = `${origin}/assets/tabler-icons-complete.woff2`;
      const ask = (tag?: string) => fetch(complete, { headers: tag ? { "If-None-Match": tag } : {}, signal: AbortSignal.timeout(5_000) });
      const first = await ask();
      const whole = await first.bytes();
      const tag = first.headers.get("etag")!;
      expect(whole.length).toBeGreaterThan(400_000);
      // The tag names the content, so another version of the font never passes for this one.
      expect(tag).toBe(`"${new Bun.CryptoHasher("sha256").update(whole).digest("hex").slice(0, 16)}"`);
      for (const known of [tag, `W/${tag}`, `"0123456789abcdef", ${tag}`]) {
        const again = await ask(known);
        expect(again.status, known).toBe(304);
        expect((await again.bytes()).length, known).toBe(0);
        expect(again.headers.get("etag"), known).toBe(tag);
        expect(again.headers.get("cache-control"), known).toBe("no-cache");
      }
      const other = await ask('"0123456789abcdef"');
      expect(other.status).toBe(200);
      expect((await other.bytes()).length).toBe(whole.length);
      const prefix = html.match(/data-ssr-assets="([^"<>]+)"/)?.[1];
      expect(prefix).toMatch(/^\/_ssr\/[a-z0-9]+$/);
      const scripts = [...html.matchAll(/data-id="([a-z0-9]+)"/g)].map((match) => `${prefix}/${match[1]}.js`);
      expect(scripts.length).toBeGreaterThan(0);
      for (const script of scripts) {
        const asset = await local(script);
        expect(asset.status).toBe(200);
        expect(asset.headers.get("content-type")).toContain("javascript");
        expect(asset.headers.has("set-cookie")).toBe(false);
        await asset.body?.cancel();
      }
    }
    expect((await local("/download?size=1")).status).toBe(401);
    for (let index = 0; index < 2; index++) {
      const session = await fetch(`${origin}/session`, { method: "POST" });
      expect(session.status).toBe(201);
      const data: unknown = await session.json();
      if (!data || typeof data !== "object" || !("token" in data) || typeof data.token !== "string")
        throw new Error("Missing session token");
      const token = data.token;
      const end = await fetch(`${origin}/session/end`, { method: "POST", headers: { "X-Speedtest-Token": token } });
      expect(end.status).toBe(204);
    }
    const limited = await fetch(`${origin}/session`, { method: "POST" });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  } finally {
    build?.kill();
    await build?.exited;
    process?.kill();
    await process?.exited;
    await removeBuild(outdir);
  }
}, 60_000);
