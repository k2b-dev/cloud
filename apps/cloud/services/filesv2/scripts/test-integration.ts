import { relative, resolve } from "node:path";
import { listIntegrationFiles } from "../../../../../scripts/run-tests";

const filesRoot = resolve(import.meta.dir, "..");
const workspaceRoot = resolve(filesRoot, "../../../..");

/** Keep the private-database preload, selecting only concrete infrastructure files. */
export const filesIntegrationCommand = async (only: string[] = []): Promise<string[]> => {
  const all = await listIntegrationFiles(filesRoot);
  const selected = [...new Set(only.map((file) => relative(filesRoot, resolve(filesRoot, file))))];
  const unknown = selected.filter((file) => !all.includes(file));
  if (unknown.length > 0) throw new Error(`not a Filesv2 integration file: ${unknown.join(", ")}`);
  return [
    process.execPath,
    "--no-env-file",
    "test",
    "--isolate",
    "--preload",
    resolve(workspaceRoot, "scripts/fixtures/test-infra.ts"),
    "--preload",
    resolve(filesRoot, "test/integration-preload.ts"),
    "--preload",
    resolve(filesRoot, "test/solid-ssr-preload.ts"),
    ...(selected.length > 0 ? selected : all).map((file) => resolve(filesRoot, file)),
  ];
};

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args.includes("--help")) {
    console.log(
      "Usage: bun run test:integration [<file>...]\n       bun run test:integration --list\n\nRuns Filesv2 infrastructure files with its private-database preload and APP_DIR.\nGiven files are relative to apps/cloud/services/filesv2; each must be an infrastructure file.\n--list prints the files without loading either preload.",
    );
  } else {
    const files = args.filter((arg) => arg !== "--list");
    const command = await filesIntegrationCommand(files);
    if (args.includes("--list"))
      console.log(
        command
          .slice(10)
          .map((file) => relative(filesRoot, file))
          .join("\n"),
      );
    else {
      const child = Bun.spawn(command, {
        cwd: workspaceRoot,
        env: { ...process.env, APP_DIR: "apps/cloud/services/filesv2" },
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      });
      process.on("SIGINT", () => child.kill("SIGINT"));
      process.on("SIGTERM", () => child.kill("SIGTERM"));
      process.exit(await child.exited);
    }
  }
}
