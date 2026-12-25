import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { publicCloudOrigin } from "../packages/cloud/src/shared/app-url";

const localOrigins = (port: string) => [`http://localhost:${port}`, `http://127.0.0.1:${port}`];

/** Browser origins that may use direct Filegate leases: the local gateway and the configured `APP_URL`. */
export const devFilegateAllowedOrigins = (appUrl: string, gatewayPort = "3000"): string[] => [
  ...new Set([...localOrigins(gatewayPort), publicCloudOrigin(appUrl || `localhost:${gatewayPort}`)]),
];

/** Filegate daemon configuration for the development stack. */
export const devFilegateConfig = (appUrl: string, gatewayPort = "3000", filegatePort = "4000"): string => `server:
  listen: "0.0.0.0:${filegatePort}"
  public_url: "http://127.0.0.1:${filegatePort}"
  allowed_origins: ${JSON.stringify(devFilegateAllowedOrigins(appUrl, gatewayPort))}
auth:
  token_file: /etc/filegate/token
state_dir: /var/lib/filegate
uploads:
  max_file_size: 1GiB
roots:
  - name: cloud
    path: /data/cloud
    managed: true
    index: true
    versioning:
      enabled: true
  - name: freeipa
    path: /data/freeipa
    execution: true
    index: false
`;

/**
 * Prepare a persistent backend token without printing it or rotating it on
 * restart, and write the daemon configuration for the configured `APP_URL`.
 * Filegate reads the configuration only on start, and Compose does not hash
 * file config contents; the service loads the configuration digest from
 * `conf.env`, so `docker compose up` recreates Filegate after a change.
 */
export async function prepareDevFilegate(
  directory = new URL("../.local/filegate/", import.meta.url).pathname,
  appUrl = process.env.APP_URL ?? "",
): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = `${directory}/token`;
  try {
    await readFile(path);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map((n) => n.toString(16).padStart(2, "0")).join("");
    await writeFile(path, `${token}\n`, { mode: 0o600, flag: "wx" });
  }
  await chmod(path, 0o600);

  // Write the digest after the configuration so Compose never sees a new digest with an old configuration.
  const config = devFilegateConfig(appUrl, process.env.CLOUD_DEV_PORT, process.env.CLOUD_DEV_FILEGATE_PORT);
  await writeFile(`${directory}/conf.yaml`, config, { mode: 0o600 });
  await writeFile(`${directory}/conf.env`, `FILEGATE_CONFIG_SHA256=${new Bun.CryptoHasher("sha256").update(config).digest("hex")}\n`, {
    mode: 0o600,
  });
}

if (import.meta.main) await prepareDevFilegate();
