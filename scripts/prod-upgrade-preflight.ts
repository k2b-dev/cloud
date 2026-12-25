import { dirname, relative, resolve } from "node:path";
import cloudPackage from "../packages/cloud/package.json";
import { assessRuntimeCompatibility } from "../packages/cloud/src/_internal/runtime-compatibility";
import type { AppRegistryEntry } from "../packages/cloud/src/contracts/registry";
import { devServiceName, imageName, releaseImages } from "./workspace";

const topFolder = resolve(import.meta.dir, "..");
const DEFAULT_COMPOSE_FILE = "apps/cloud/deploy/compose.prod.yml";
const EXPECTED_SYNC_VERSION = cloudPackage.dependencies["@k2b/sync"];
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** The two immutable tags every release image carries: the release itself, or the exact build behind it. */
const RELEASE_TAG = /^(?:v\d+\.\d+\.\d+|sha-[0-9a-f]{7,40})$/;
const cloudImages = new Set(releaseImages().map(({ image }) => image));
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  return Object.fromEntries(Object.entries(value));
};
const string = (value: unknown): string => {
  if (typeof value !== "string") throw new Error("Expected a string");
  return value;
};
const number = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Expected a finite number");
  return value;
};
const array = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) throw new Error("Expected an array");
  return value;
};
export const parseFleetInventory = (value: unknown): AppRegistryEntry[] =>
  array(record(value).apps).map((entry) => {
    const app = record(entry);
    const runtime = app.runtime === undefined ? undefined : record(app.runtime);
    return {
      id: string(app.id),
      name: string(app.name),
      icon: string(app.icon),
      description: string(app.description),
      baseUrl: string(app.baseUrl),
      routes: array(app.routes).map(string),
      ...(runtime
        ? {
            runtime: {
              ...(runtime.version === undefined ? {} : { version: string(runtime.version) }),
              release: string(runtime.release),
              syncVersion: string(runtime.syncVersion),
            },
          }
        : {}),
    };
  });
export const parseFleetResources = (value: unknown) => {
  const result = record(value);
  const health = record(result.health);
  return {
    health: {
      state: string(health.state),
      connection: string(health.connection),
      pendingResources: number(health.pendingResources),
      driftedResources: number(health.driftedResources),
    },
    resources: array(result.resources).map((entry) => {
      const resource = record(entry);
      return {
        namespace: string(resource.namespace),
        kind: string(resource.kind),
        id: string(resource.id),
        owner: string(resource.owner),
        state: string(resource.state),
        ...(resource.detail === undefined ? {} : { detail: record(resource.detail) }),
      };
    }),
  };
};
export type FleetResourceReport = { appId: string; result: ReturnType<typeof parseFleetResources> | null; error?: string };

const HELP = `Usage: bun run release:preflight [--project-only] [--compose <file>]...

Compare a running installation with the release in CLOUD_IMAGE_TAG. Changes nothing.

  --compose <file>  Compose file of the installation, repeatable, relative to the top folder.
                    Values come from the shell and from the .env beside the first file.
                    Default: ${DEFAULT_COMPOSE_FILE}
  --project-only    Only check that these files belong to the installation that already runs here,
                    before you start them. Needs Docker and nothing else.
`;

/** `--compose <file>` may repeat; without it the check reads the production file of this checkout. */
export const parseArguments = (argv: readonly string[]): { composeFiles: string[]; projectOnly: boolean } => {
  const files: string[] = [];
  let projectOnly = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--project-only") projectOnly = true;
    else if (argument === "--compose") {
      const file = argv[index + 1];
      if (!file || file.startsWith("--")) throw new Error("--compose requires a file path.");
      files.push(file);
      index += 1;
    } else if (argument?.startsWith("--compose=")) files.push(argument.slice("--compose=".length));
    else throw new Error(`Unknown argument ${argument}.`);
  }
  return { composeFiles: files.length ? files : [DEFAULT_COMPOSE_FILE], projectOnly };
};

export type ComposeContainer = {
  project: string;
  service: string;
  state: string;
  image: string;
  route: string;
  /** Folder that Compose started it from. */
  folder: string;
};
export type ComposeVolume = { project: string; volume: string };

/**
 * Compose finds an installation by its project name, which comes from the folder unless something sets it. Under a new
 * name, `up` leaves the old containers and volumes alone and starts an empty installation beside them.
 *
 * Nothing on the host tells for sure which of two installations has the data: an `up` by mistake leaves containers and
 * volumes too. So this does not guess. As soon as another one is here, somebody has to have set the name.
 */
export const assessComposeProject = (input: {
  project: string;
  /** Something sets the name, so it is no accident of the folder. */
  named: boolean;
  /** The `.env` that Compose reads for these files. */
  envFile: string;
  /** Volumes these files name after the project. */
  configuredVolumes: readonly string[];
  containers: readonly ComposeContainer[];
  volumes: readonly ComposeVolume[];
}): { failure?: string; note?: string } => {
  const { project, configuredVolumes, envFile } = input;
  // Core or a gateway makes an installation; Notes or Speedtest may run in a project of their own. An installation with
  // image names of its own shows by the service of Core.
  const core = devServiceName("core");
  const imageOfCloud = ({ image }: ComposeContainer) => [imageName("core"), imageName("gateway")].includes(repositoryName(image));
  const installations = new Set(
    input.containers.filter((entry) => imageOfCloud(entry) || entry.service === core).map((entry) => entry.project),
  );
  const cloud = input.containers.filter(
    (entry) => installations.has(entry.project) && (imageOfCloud(entry) || [core, "gateway"].includes(entry.service)),
  );
  const own = cloud.filter((entry) => entry.project === project);
  const routes = new Set(own.flatMap(({ route }) => route || []));
  // An installation that serves another address is a separate one, whatever its state.
  const separate = new Set(cloud.filter(({ route }) => routes.size && route && !routes.has(route)).map((entry) => entry.project));
  const others = cloud.filter((entry) => entry.project !== project && !separate.has(entry.project));
  const data = input.volumes.filter(({ volume }) => configuredVolumes.includes(volume));
  // `docker compose down` removes the containers and leaves the volumes.
  const left = data.filter((entry) => ![project, ...separate, ...others.map((other) => other.project)].includes(entry.project));
  // An interrupted `up` leaves containers that never ran, so those prove nothing.
  const known = own.some(({ state }) => state !== "created") || data.some((entry) => entry.project === project);

  const names = (list: readonly { project: string }[]) => [...new Set(list.map((entry) => `"${entry.project}"`))].sort().join(", ");
  const other = [...new Set([...others, ...left].map((entry) => entry.project))].sort();
  const setName = `set COMPOSE_PROJECT_NAME${other.length === 1 ? `=${other[0]} in ${envFile}` : ` in ${envFile} to that name`} and run this check again`;
  const ifThere = `If your data is in ${other.map((name) => `"${name}"`).join(" or ")}, ${setName}.`;
  const found = [
    others.length ? `Cloud runs or ran here as ${names(others)}` : "",
    left.length ? `${names(left)} has the volumes ${[...new Set(left.map(({ volume }) => volume))].sort().join(", ")} of these files` : "",
  ]
    .filter(Boolean)
    .join(", and ");

  if (!found) {
    const foreign = input.volumes.filter((entry) => entry.project !== project && !separate.has(entry.project));
    if (configuredVolumes.length || !foreign.length) return {};
    // A healthy installation beside a Traefik with a volume looks like an empty one beside a removed one, so no stop.
    if (known)
      return input.named
        ? {}
        : {
            note: `Compose project "${project}" has Cloud containers here, and these files name no volumes after the project. So this check cannot tell whether the volumes of ${names(foreign)} belong to an installation that was shut down. Name every Compose file that you start with --compose. If you did, compare the name yourself: if "${project}" is your installation, you can start it; otherwise set COMPOSE_PROJECT_NAME in ${envFile} to the name of your installation and run this check again.`,
          };
    return {
      failure: `Compose project "${project}" has no Cloud containers yet, and these files name no volumes after the project. So this check cannot tell whether the volumes of ${names(foreign)} belong to an installation that was shut down. Name every Compose file that you start with --compose. If you did, compare the name yourself: if "${project}" is your installation or a new one, start it without this check; otherwise set COMPOSE_PROJECT_NAME in ${envFile} to the name of your installation and run this check again.`,
    };
  }
  if (!input.named)
    return {
      failure: `Nothing sets the name of this Compose project, so Compose takes "${project}" from the folder. But ${found}. Starting "${project}" can create a second, empty installation or go on with one. ${ifThere} ${known ? `If your data is in "${project}", set COMPOSE_PROJECT_NAME=${project} there.` : "If you want a separate installation, set a name of its own there and start it without this check."}`,
    };
  if (!known)
    return {
      failure: `Compose project "${project}" has no containers or volumes of Cloud yet, but ${found}. Starting "${project}" would create a second, empty installation. ${ifThere} If you want a separate installation, start it without this check.`,
    };
  const twins = others.filter(({ state, route }) => state === "running" && routes.has(route));
  if (twins.length)
    return {
      failure: `Compose projects "${project}" and ${names(twins)} both serve ${[...routes].join(", ")}. One of them is a second installation; compare their data before you stop one. Then set COMPOSE_PROJECT_NAME in ${envFile} to the name of the one that you keep.`,
    };
  return {
    note: `Compose project "${project}" has containers or volumes here, but ${found} too. If your data is there, do not start, but ${setName}.`,
  };
};

/** Image references are immutable when they carry the expected tag or a content digest. */
export const imageReference = (image: string): string => {
  const digest = image.indexOf("@sha256:");
  return digest >= 0 ? image.slice(digest + 1) : image.slice(image.lastIndexOf(":") + 1);
};
export const isImmutableImage = (image: string, expectedTag: string): boolean => {
  const reference = imageReference(image);
  return reference === expectedTag || reference.startsWith("sha256:");
};

const repositoryName = (image: string): string => image.slice(image.lastIndexOf("/") + 1).split(/[:@]/, 1)[0] ?? "";

/** Postgres, NATS and other services of the same Compose project have versions of their own. */
export const isCloudImage = (image: string): boolean => cloudImages.has(repositoryName(image));

export const assessImages = (input: { configured: readonly string[]; running: readonly string[]; expectedTag: string }): string[] => {
  const failures: string[] = [];
  const outside = (images: readonly string[]) => images.filter((image) => !isImmutableImage(image, input.expectedTag));
  const configured = input.configured.filter(isCloudImage);
  const running = input.running.filter(isCloudImage);
  if (!configured.length) failures.push("Production Compose rendered no Cloud images.");
  if (outside(configured).length)
    failures.push(`Compose contains Cloud images outside ${input.expectedTag}: ${outside(configured).join(", ")}`);
  if (!running.length) failures.push("Production Compose has no running Cloud containers; live readiness is unverified.");
  if (outside(running).length)
    failures.push(`Running Cloud containers do not use ${input.expectedTag} or a digest: ${outside(running).join(", ")}`);
  const tags = new Set(running.map(imageReference).filter((reference) => !reference.startsWith("sha256:")));
  if (tags.size > 1) failures.push(`Running Cloud containers use mixed image tags: ${[...tags].sort().join(", ")}`);
  return failures;
};

/** An app reports the version and the build it was made from: `v1.2.3` names the version, `sha-…` the build. */
const reportedTag = (app: AppRegistryEntry, expectedTag: string): string | undefined => {
  if (!expectedTag.startsWith("v")) return app.runtime?.release;
  return app.runtime?.version === undefined ? undefined : `v${app.runtime.version}`;
};
export const findReleaseMismatches = (apps: readonly AppRegistryEntry[], expectedTag: string): string[] =>
  apps
    .map((app) => ({ id: app.id, tag: reportedTag(app, expectedTag) }))
    .filter(({ tag }) => tag !== expectedTag)
    .map(({ id, tag }) => `${id}=${tag ?? "unknown"}`);

export const assessFleetState = (input: {
  apps: readonly AppRegistryEntry[];
  reports: readonly FleetResourceReport[];
  expectedAppIds: readonly string[];
  expectedRelease?: string;
  expectedNamespace: string;
}): string[] => {
  const failures: string[] = [];
  const apps = new Set(input.apps.map((app) => app.id));
  if (apps.size === 0) failures.push("Core reports no registered apps.");
  for (const id of input.expectedAppIds) if (!apps.has(id)) failures.push(`Expected app ${id} is missing from the live registry.`);
  failures.push(
    ...assessRuntimeCompatibility(input.apps)
      .filter((issue) => issue.severity === "error")
      .map((issue) => issue.message),
  );
  for (const app of input.apps) {
    if (app.runtime?.syncVersion !== EXPECTED_SYNC_VERSION) failures.push(`${app.id} does not report @k2b/sync ${EXPECTED_SYNC_VERSION}.`);
    if (!input.reports.some((report) => report.appId === app.id)) failures.push(`${app.id} has no Sync resource report.`);
  }
  if (input.expectedRelease) {
    const mismatches = findReleaseMismatches(input.apps, input.expectedRelease);
    if (mismatches.length) failures.push(`Apps do not report ${input.expectedRelease}: ${mismatches.join(", ")}`);
  }
  for (const report of input.reports) {
    if (!report.result) {
      failures.push(`${report.appId}: ${report.error ?? "Sync resources unavailable"}`);
      continue;
    }
    const { health, resources } = report.result;
    if (health.state !== "ready" || health.connection !== "connected" || health.pendingResources || health.driftedResources) {
      failures.push(
        `${report.appId}: Sync is ${health.state}/${health.connection}, ${health.pendingResources} pending, ${health.driftedResources} drifted resources.`,
      );
    }
    for (const resource of resources) {
      if (resource.state !== "ready") failures.push(`${report.appId}/${resource.kind}/${resource.id}: ${resource.state}.`);
      if (resource.namespace !== input.expectedNamespace)
        failures.push(`${report.appId}/${resource.id}: unexpected namespace ${resource.namespace}.`);
      const deadLetters = resource.detail?.deadLetters;
      if (typeof deadLetters === "number" && deadLetters > 0)
        failures.push(`${report.appId}/${resource.id}: ${deadLetters} dead letters require review.`);
    }
  }
  return failures;
};

const run = async (command: string[], input = ""): Promise<string> => {
  const child = Bun.spawn(command, { cwd: topFolder, stdin: Buffer.from(input), stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) throw new Error(`${command.join(" ")} failed: ${stderr.trim() || `exit ${exitCode}`}`);
  return stdout.trim();
};

/** Tab-separated `--format` output of a Docker command. */
const rows = (output: string): string[][] =>
  output
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split("\t"));

const label = (name: string) => `{{index .Config.Labels "${name}"}}`;

const composeCommand = (composeFiles: readonly string[]) => ["docker", "compose", ...composeFiles.flatMap((file) => ["-f", file])];

/** Compose counts every path from the folder of its first file, and reads the `.env` there and no other one. */
const folderOf = (composeFiles: readonly string[]) => dirname(resolve(topFolder, composeFiles[0] ?? DEFAULT_COMPOSE_FILE));

/**
 * Lets Compose answer a question about the installation in `folder`: `question` is a Compose file of its own, read
 * before `composeFiles`. Only Compose knows how the shell, the `.env` and the files work together.
 */
const askCompose = async (folder: string, question: string, composeFiles: readonly string[], options: readonly string[]) => {
  const command = ["docker", "compose", "--project-directory", folder, "-f", "-", ...composeFiles.flatMap((file) => ["-f", file])];
  return record(JSON.parse(await run([...command, "config", ...options, "--format", "json"], question)));
};

/** A value for this script, from the shell or else from the `.env`, with the variables inside it replaced. */
const settingOf = async (folder: string, name: string): Promise<string> => {
  const inShell = process.env[name];
  if (inShell !== undefined) return inShell.trim();
  const config = await askCompose(folder, `x-value: "\${${name}-}"\n`, [], []);
  // `config` prints a Compose file, where a dollar sign is written twice.
  return string(config["x-value"]).replaceAll("$$", "$").trim();
};

/** Whether the shell, the `.env` or a Compose file sets the project name: each of them wins over the name of the first file. */
const projectIsNamed = async (folder: string, composeFiles: readonly string[]): Promise<boolean> => {
  const unset = "cloud-preflight-unset";
  return (await askCompose(folder, `name: ${unset}\n`, composeFiles, ["--no-interpolate"])).name !== unset;
};

/** Without interpolation the output holds no secrets, and a missing `.env` does not hide a wrong project name. */
const checkComposeProject = async (composeFiles: readonly string[]): Promise<string[]> => {
  const config = record(JSON.parse(await run([...composeCommand(composeFiles), "config", "--no-interpolate", "--format", "json"])));
  const project = string(config.name);
  const configured = Object.entries(record(config.volumes ?? {}));
  const inProject = ["--filter", "label=com.docker.compose.project"];
  const ids = (await run(["docker", "ps", "--all", "--quiet", ...inProject])).split(/\r?\n/).filter(Boolean);
  // `docker ps` shows only an ID for an image whose tag has moved on; the container still knows the name it was started with.
  const format = [
    label("com.docker.compose.project"),
    label("com.docker.compose.service"),
    "{{.State.Status}}",
    "{{.Config.Image}}",
    label("traefik.http.routers.cloud.rule"),
    label("com.docker.compose.project.working_dir"),
  ].join("\t");
  const containers = rows(ids.length ? await run(["docker", "inspect", "--format", format, ...ids]) : "").map(
    ([owner = "", service = "", state = "", image = "", route = "", folder = ""]) => ({
      project: owner,
      service,
      state,
      image,
      route,
      folder,
    }),
  );
  const volumes = await run([
    "docker",
    "volume",
    "ls",
    ...inProject,
    "--format",
    '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.volume"}}',
  ]);
  console.log(`Compose project: ${project}`);
  const folder = folderOf(composeFiles);
  const envFile = resolve(folder, ".env");
  const elsewhere = new Set(
    containers.flatMap((entry) => (entry.project === project && entry.folder !== folder ? entry.folder || [] : [])),
  );
  if (elsewhere.size)
    console.log(
      `Its containers were started in ${[...elsewhere].sort().join(", ")}, these files are in ${folder}. That is right after you moved the files. A second installation needs a name of its own: under this one it would replace those containers and use their data.`,
    );
  const { failure, note } = assessComposeProject({
    project,
    named: await projectIsNamed(folder, composeFiles),
    envFile: relative(topFolder, envFile).startsWith("..") ? envFile : relative(topFolder, envFile),
    configuredVolumes: configured.filter(([key, value]) => record(value ?? {}).name === `${project}_${key}`).map(([key]) => key),
    containers,
    volumes: rows(volumes).map(([owner = "", volume = ""]) => ({ project: owner, volume })),
  });
  if (note) console.log(`Note: ${note}`);
  return failure ? [failure] : [];
};

const blocked = (failures: readonly string[]): number => {
  console.error("Preflight blocked:");
  for (const failure of failures) console.error(`- ${failure}`);
  console.error("Resolve the reported failures before upgrading. This command never changes Redis, NATS resources, or containers.");
  return 1;
};

export const readCoreJson = async (origin: URL, path: string, token: string): Promise<unknown> => {
  const response = await fetch(new URL(path, origin), {
    headers: { authorization: `Bearer ${token}` },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Core ${path} returned HTTP ${response.status}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error(`Core ${path} returned no body`);
  let size = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new Error(`Core ${path} response exceeds ${MAX_RESPONSE_BYTES} bytes`);
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
};

/** Read-only v6 fleet check. Legacy Redis/Yjs evidence is a separate pre-cutover command. */
export const main = async (argv: readonly string[] = Bun.argv.slice(2)): Promise<number> => {
  if (argv.includes("--help")) {
    console.log(HELP);
    return 0;
  }
  let options: ReturnType<typeof parseArguments>;
  try {
    options = parseArguments(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const compose = composeCommand(options.composeFiles);
  const projectFailures = () =>
    checkComposeProject(options.composeFiles).catch((error) => [error instanceof Error ? error.message : String(error)]);
  if (options.projectOnly) {
    const failures = await projectFailures();
    if (failures.length) return blocked(failures);
    console.log("The check of the Compose project passed.");
    return 0;
  }
  const setting = (name: string) => settingOf(folderOf(options.composeFiles), name);
  let expectedTag: string;
  let coreUrl: string;
  let token: string;
  let namespace: string;
  try {
    expectedTag = await setting("CLOUD_IMAGE_TAG");
    if (!RELEASE_TAG.test(expectedTag)) {
      console.error("CLOUD_IMAGE_TAG must be a release tag (vX.Y.Z) or an immutable sha-<commit> tag.");
      return 1;
    }
    coreUrl = await setting("CLOUD_CORE_URL");
    token = await setting("CLOUD_ADMIN_TOKEN");
    namespace = await setting("SYNC_NAMESPACE");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  if (!coreUrl || !token || !namespace) {
    console.error("CLOUD_CORE_URL, CLOUD_ADMIN_TOKEN and SYNC_NAMESPACE are required for the read-only v6 fleet check.");
    return 1;
  }
  let origin: URL;
  try {
    origin = new URL(coreUrl);
  } catch {
    console.error("CLOUD_CORE_URL must be a valid Core origin.");
    return 1;
  }
  if (!["https:", "http:"].includes(origin.protocol) || origin.username || origin.password) {
    console.error("CLOUD_CORE_URL must be an HTTP(S) Core origin without URL credentials.");
    return 1;
  }
  // Everything below would describe the wrong installation.
  const wrongProject = await projectFailures();
  if (wrongProject.length) return blocked(wrongProject);
  const failures: string[] = [];
  let expectedAppIds: string[] = [];
  console.log(`Expected Cloud release: ${expectedTag}; Sync namespace: ${namespace}`);
  try {
    const configured = (await run([...compose, "config", "--images"])).split(/\r?\n/).filter(Boolean);
    expectedAppIds = (await run([...compose, "config", "--services"]))
      .split(/\r?\n/)
      .filter((name) => name.startsWith("app-"))
      .map((name) => name.slice(4));
    const containerIds = (await run([...compose, "ps", "-q"])).split(/\r?\n/).filter(Boolean);
    const running = containerIds.length
      ? (await run(["docker", "inspect", "--format", "{{.Config.Image}}", ...containerIds])).split(/\r?\n/).filter(Boolean)
      : [];
    failures.push(...assessImages({ configured, running, expectedTag }));
    const cloud = running.filter(isCloudImage);
    console.log(
      `Running Cloud containers: ${cloud.length}; image references: ${[...new Set(cloud.map(imageReference))].sort().join(", ")}`,
    );
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  }
  try {
    const apps = parseFleetInventory(await readCoreJson(origin, "/api/admin/sync", token));
    const reports: FleetResourceReport[] = [];
    // Serial requests bound load even when the fleet is large.
    for (const app of apps) {
      try {
        const result = parseFleetResources(await readCoreJson(origin, `/api/admin/sync/${encodeURIComponent(app.id)}/resources`, token));
        reports.push({ appId: app.id, result });
        console.log(
          `${app.id}: version ${app.runtime?.version ?? "unknown"}, build ${app.runtime?.release ?? "unknown"}, @k2b/sync ${app.runtime?.syncVersion ?? "unknown"}, ${result.resources.length} resources, ${result.health.state}`,
        );
      } catch (error) {
        reports.push({ appId: app.id, result: null, error: error instanceof Error ? error.message : String(error) });
      }
    }
    failures.push(
      ...assessFleetState({
        apps,
        reports,
        expectedAppIds,
        expectedRelease: expectedTag,
        expectedNamespace: namespace,
      }),
    );
  } catch (error) {
    failures.push(`Fleet preflight failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (failures.length) return blocked(failures);
  console.log("v6 fleet preflight passed. Legacy drain and Yjs snapshot evidence remain separate cutover requirements.");
  return 0;
};
if (import.meta.main) process.exitCode = await main();
