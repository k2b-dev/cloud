import { join } from "node:path";
import { CLOUD_CLI_API_VERSION, type CloudCliModule, type CloudCliPluginManifest, cloudCliPluginDigest, sha512Hex } from "@k2b/cloud/cli";

export type ServedPlugin = { manifest: CloudCliPluginManifest; files: Map<string, Uint8Array<ArrayBuffer>> };

const echoBundles = new Map<string, Uint8Array>();

/**
 * The echo fixture as a Cloud application serves it. `variant` changes the
 * bundle bytes, so each variant is a different plugin version.
 */
export const servedEchoPlugin = async (
  version: string,
  variant = version,
  config: Pick<CloudCliModule, "name" | "alias" | "shortcuts"> = { name: "echo" },
): Promise<ServedPlugin> => {
  const key = JSON.stringify(config);
  let echoBundle = echoBundles.get(key);
  if (!echoBundle) {
    const result = await Bun.build({
      entrypoints: [join(import.meta.dir, "served-echo.ts")],
      target: "bun",
      format: "esm",
      define: { ECHO_CONFIG: key },
    });
    if (!result.success) throw new AggregateError(result.logs, "Failed to build the echo plugin fixture.");
    echoBundle = new Uint8Array(await result.outputs[0]!.arrayBuffer());
    echoBundles.set(key, echoBundle);
  }
  return servedPlugin(config.name, version, new Uint8Array([...echoBundle, ...new TextEncoder().encode(`\n// ${variant}\n`)]), "Echo");
};

/** A bundled module as a Cloud application serves it. */
export const servedPlugin = (name: string, version: string, bundle: Uint8Array, title = name): ServedPlugin => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>([
    ["cli.js", new Uint8Array(bundle)],
    ["references/index.md", new TextEncoder().encode(`# ${title} ${version}\n`)],
  ]);
  const list = [...files].map(([path, bytes]) => ({ path, size: bytes.byteLength, sha512: sha512Hex(bytes) }));
  return {
    manifest: {
      apiVersion: CLOUD_CLI_API_VERSION,
      name,
      app: "echo-app",
      version,
      entry: "cli.js",
      digest: cloudCliPluginDigest(list),
      files: list,
    },
    files,
  };
};

export type PluginCloudState = {
  plugins: ServedPlugin[];
  /** Status for every plugin route instead of content, e.g. 403. */
  status?: number;
  /** Status for the served-name listing only, leaving manifests and files available. */
  listStatus?: number;
  /** Bytes sent instead of a file's content, keyed by path. */
  tampered?: Map<string, Uint8Array<ArrayBuffer>>;
  authorizations: string[];
  /** Answers requests that are not about plugins, as the applications of a Cloud do. */
  respond?: (request: Request) => Response | undefined;
  /** Refresh tokens that `/oauth/revoke` received, when set. */
  revoked?: string[];
  /** Status `/oauth/revoke` answers with instead of 200, e.g. 503. */
  revokeStatus?: number;
};

/** A Cloud that serves `state.plugins` the way applications do, plus `/api/echo` for the echo plugin. */
export const startPluginCloud = (state: PluginCloudState) =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      const authorization = request.headers.get("authorization") ?? "";
      state.authorizations.push(authorization);
      if (pathname === "/api/echo") return Response.json({ authorization, locale: request.headers.get("accept-language") });
      // Just enough OAuth for `cld login`: every code and refresh token is accepted.
      if (pathname === "/oauth/token") {
        return Response.json({ access_token: "login-access", token_type: "Bearer", expires_in: 3600, refresh_token: "login-refresh" });
      }
      if (pathname === "/oauth/revoke") {
        return request.formData().then((form) => {
          state.revoked?.push(String(form.get("token")));
          return new Response(null, { status: state.revokeStatus ?? 200 });
        });
      }
      if (!pathname.startsWith("/cli/plugins")) return state.respond?.(request) ?? new Response("not found", { status: 404 });
      if (!authorization) return Response.json({ message: "Authentication required" }, { status: 401 });
      if (state.status) return Response.json({ message: "denied" }, { status: state.status });
      if (pathname === "/cli/plugins") {
        if (state.listStatus) return new Response(null, { status: state.listStatus });
        return Response.json({
          plugins: state.plugins.map(({ manifest }) => ({ name: manifest.name, app: manifest.app, version: manifest.version })),
        });
      }
      const [, , , name, ...rest] = pathname.split("/");
      const plugin = state.plugins.find(({ manifest }) => manifest.name === name);
      const path = rest.join("/");
      if (!plugin) return new Response("not found", { status: 404 });
      if (path === "manifest.json") return Response.json(plugin.manifest);
      const bytes = state.tampered?.get(path) ?? plugin.files.get(path);
      return bytes ? new Response(bytes) : new Response("not found", { status: 404 });
    },
  });
