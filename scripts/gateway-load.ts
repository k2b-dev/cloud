/** The nightly fixture calls this only after the CLOUD_TEST_* gate has passed. */
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { join, resolve } from "node:path";
import { errorReason, type FailedRequest, printLogsAround, type RequestFailure, recordFailure } from "./gateway-load-failures";
import { IMAGE_WAIT_MS, mainBuild, waitForImage } from "./gateway-load-images";
import { compare, type Metrics, PHASES, type Phase, type Round, type Sample, summarize } from "./gateway-load-metrics";
import { productPackage, releaseUnits } from "./workspace";

// Reuse the measured #5660 profile: one arrival per 50 ms and a two-second client deadline.
export const PROFILE = {
  intervalMs: 50,
  deadlineMs: 2_000,
  rounds: 5,
  // Match scale-acceptance's 70-second observation window after a replica stops.
  requestsPerPhase: { single: 80, dual: 80, swap: 1_400 },
} as const;
export const COMPARISON_TIMEOUT_MS = 25 * 60_000;
// The release images exist already: five pulls of at most one minute each, and their backoffs.
const RELEASE_PULL_BUDGET_MS = 6 * 60_000;
// Waiting for images has a time of its own and takes none from the comparison.
export const TEST_TIMEOUT_MS = IMAGE_WAIT_MS + RELEASE_PULL_BUDGET_MS + COMPARISON_TIMEOUT_MS;
// Leave three minutes for the at-most twelve containers and two networks owned by this comparison.
const CLEANUP_BUDGET_MS = 3 * 60_000;
const MAX_PENDING = Math.ceil(PROFILE.deadlineMs / PROFILE.intervalMs);
const ROOT = resolve(import.meta.dir, "..");
const REPORT = join(ROOT, ".local", "gateway-load-report.json");
const INFRA_IMAGES = {
  postgres: "ghcr.io/k2b-dev/mirror/postgres:17-alpine@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24",
  valkey: "ghcr.io/k2b-dev/mirror/valkey/valkey:8-alpine@sha256:081c2f5cb575efc901aa80ff9cdbd1ec6a301682fd35e1ebb4b0990a4a4a8507",
  nats: "ghcr.io/k2b-dev/mirror/nats:2.14.3-alpine@sha256:c11af972c99ae542de8925e6a7d9c533aa1eb039660420d2074beed6089b3bf0",
};
const HOST = "cloud.gateway-load.test";
// Docker 28 takes a replica's fixed address only on a network whose subnet the caller chose. Docker
// refuses to create one that overlaps a network it already has, so a clash stops the run with its error.
const SUBNET_PREFIXES = { release: "10.231.71", candidate: "10.231.72" } as const;

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

export const imageTags = (version: unknown, sha: string | undefined) => {
  check(typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version), "Invalid Cloud release version");
  check(sha && /^[0-9a-f]{40}$/.test(sha), "GITHUB_SHA must identify the exact main commit");
  return { release: `v${version}`, candidate: `sha-${sha.slice(0, 12)}` };
};

export type LoadAnswer = { status: number; reason?: string };

/** The load of one phase: one request per interval, none sent a second time. */
export const sendLoad = async (options: {
  requests: number;
  path: string;
  send: () => Promise<LoadAnswer>;
  /** Stops the older replica while the load runs. */
  swap?: () => Promise<void>;
  signal?: AbortSignal;
  onFailure: (failure: RequestFailure) => void;
}): Promise<Metrics> => {
  const samples: Sample[] = [];
  const pending = new Set<Promise<void>>();
  const began = performance.now();
  // Start stop only once the load is active; requests are never retried by the generator.
  let stopped: Promise<void> | undefined;
  let stopBegan: number | undefined;
  const failed = (at: number, ms: number, reason: string) =>
    options.onFailure({
      path: options.path,
      reason,
      at: new Date(performance.timeOrigin + at).toISOString(),
      ms,
      msAfterStop: stopBegan === undefined ? null : at - stopBegan,
    });
  for (let index = 0; index < options.requests; index++) {
    options.signal?.throwIfAborted();
    const scheduled = began + index * PROFILE.intervalMs;
    await Bun.sleep(Math.max(0, scheduled - performance.now()));
    const at = performance.now();
    if (pending.size >= MAX_PENDING) {
      samples.push({ ms: PROFILE.deadlineMs, status: 0, lagMs: Math.max(0, at - scheduled) });
      failed(at, 0, `not sent: ${pending.size} requests were still waiting`);
    } else {
      const task = (async () => {
        let answer: LoadAnswer;
        try {
          answer = await options.send();
        } catch (error) {
          // Network errors and timeouts are measured failures.
          answer = { status: 0, reason: errorReason(error) };
        }
        const ms = performance.now() - at;
        samples.push({ ms, status: answer.status, lagMs: Math.max(0, at - scheduled) });
        if (answer.status !== 200) failed(at, ms, answer.reason ?? `status ${answer.status}`);
      })();
      pending.add(task);
      void task.finally(() => pending.delete(task));
    }
    if (index === 0 && options.swap) {
      stopBegan = performance.now();
      stopped = options.swap();
      void stopped.catch(() => {}); // Awaited below; avoid a transient unhandled rejection while probing.
    }
  }
  await Promise.all(pending);
  await stopped;
  return summarize(samples);
};

export const runComparison = async () => {
  const began = performance.now();
  check(loadavg()[0]! < 32, "Load is at least 32; no load experiment started");
  const product = releaseUnits(ROOT).find((unit) => unit.name === productPackage);
  const tags = imageTags(product?.version, process.env.GITHUB_SHA);
  const run = `gateway-load-${randomBytes(4).toString("hex")}`;
  // Retain scratch; it contains only disposable test credentials and is never uploaded as an artifact.
  const scratch = join(ROOT, ".local", run);
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  const containers = new Set<string>();
  const networks = new Set<string>();
  const children = new Set<ReturnType<typeof Bun.spawn>>();
  const controller = new AbortController();
  // Starts once the images are there.
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const report: {
    profile: typeof PROFILE;
    tags: typeof tags;
    images: Record<string, string>;
    release: Round[];
    candidate: Round[];
    failedRequests: FailedRequest[];
    timing: { totalMs: number; rounds: { label: "release" | "candidate"; round: number; ms: number }[] };
    comparison?: ReturnType<typeof compare>;
    failure?: string;
  } = { profile: PROFILE, tags, images: {}, release: [], candidate: [], failedRequests: [], timing: { totalMs: 0, rounds: [] } };
  const save = () => {
    report.timing.totalMs = performance.now() - began;
    return writeFile(REPORT, `${JSON.stringify(report, null, 2)}\n`);
  };

  const docker = async (args: string[], timeoutMs = 60_000, cleanup = false): Promise<string> => {
    if (!cleanup) controller.signal.throwIfAborted();
    // Only the Docker client environment crosses into the harness, never application runtime settings.
    const child = Bun.spawn(["docker", ...args], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_CONFIG: process.env.DOCKER_CONFIG },
      stdout: "pipe",
      stderr: "pipe",
    });
    children.add(child);
    const abort = () => child.kill("SIGKILL");
    if (!cleanup) controller.signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    try {
      const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      if (!cleanup) controller.signal.throwIfAborted();
      check(code === 0, `docker ${args[0]} failed (${code}): ${err.slice(-4_000)}`);
      return (args[0] === "logs" ? out + err : out).trim();
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", abort);
      children.delete(child);
    }
  };
  const pullReleaseImage = async (image: string) => {
    // Same five attempts and backoff as pull-images.sh; every attempt has its own one-minute bound.
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        await docker(["pull", image], 60_000);
        return;
      } catch {
        controller.signal.throwIfAborted();
        check(attempt < 5, `Exact Cloud image ${image} unavailable after five bounded pull attempts; no other image substituted`);
        console.warn(`Cloud image pull attempt ${attempt} failed; waiting for the same immutable image`);
        await Bun.sleep(attempt * 5_000);
      }
    }
  };
  // Only the images of this commit may still be on their way. No other tag ever stands in for them.
  const pullCandidateImage = (image: string, until: number) =>
    waitForImage(image, {
      pull: () => docker(["pull", image], 60_000),
      build: () => mainBuild(process.env.GITHUB_SHA ?? "", process.env.GH_TOKEN),
      deadline: until,
      now: Date.now,
      sleep: Bun.sleep,
      log: console.log,
      signal: controller.signal,
    });
  const start = async (name: string, network: string, args: string[]) => {
    check(loadavg()[0]! < 32, "Load reached 32; no additional container started");
    containers.add(name); // Also own containers whose start partially fails.
    await docker(["run", "--detach", "--name", name, "--network", network, ...args]);
    return name;
  };
  const remove = async (name: string) => {
    await docker(["rm", "--force", "--volumes", name], 10_000, true);
    containers.delete(name);
  };
  const ready = async (name: string, path: string) => {
    for (let attempt = 0; attempt < 120; attempt++) {
      controller.signal.throwIfAborted();
      try {
        await docker(
          [
            "exec",
            name,
            "bun",
            "-e",
            `const r=await fetch('http://127.0.0.1:3000${path}',{signal:AbortSignal.timeout(1000)});await r.arrayBuffer();if(!r.ok)process.exit(1)`,
          ],
          3_000,
        );
        return;
      } catch {
        if (controller.signal.aborted) controller.signal.throwIfAborted();
        if ((await docker(["inspect", "--format", "{{.State.Running}}", name])) !== "true") break;
        await Bun.sleep(500);
      }
    }
    // Logs stay in private scratch; arbitrary service log content never enters the public measurement report.
    await writeFile(join(scratch, `${name}.log`), await docker(["logs", "--tail", "100", name]));
    throw new Error(`Container readiness failed: ${name}`);
  };

  const boot = async (label: "release" | "candidate") => {
    const prefix = `${run}-${label}`;
    const network = `${prefix}-net`;
    networks.add(network);
    await docker(["network", "create", "--subnet", `${SUBNET_PREFIXES[label]}.0/24`, network]);
    const env = {
      NODE_ENV: "production",
      APP_URL: `https://${HOST}`,
      APP_SECRET: randomBytes(32).toString("hex"),
      DATABASE_URL: "postgresql://test:test@pg:5432/gateway_load_test",
      REDIS_URL: "redis://cache:6379",
      NATS_SERVERS: "nats://bus:4222",
      SYNC_REPLICAS: "1",
      SYNC_NAMESPACE: prefix,
      CLOUD_IDENTITY_JWKS_ORIGIN: "http://app-core:3000",
      CLOUD_CORE_INTERNAL_ORIGIN: "http://app-core:3000",
      CLOUD_IDENTITY_KEY_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
      CLOUD_OAUTH_BROKER_SECRET: randomBytes(32).toString("hex"),
    };
    const envPath = join(scratch, `${label}.env`);
    await writeFile(
      envPath,
      Object.entries(env)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
      { mode: 0o600 },
    );
    await start(`${prefix}-pg`, network, [
      "--network-alias",
      "pg",
      "--tmpfs",
      "/var/lib/postgresql/data:rw,size=1g",
      "--env",
      "POSTGRES_USER=test",
      "--env",
      "POSTGRES_PASSWORD=test",
      "--env",
      "POSTGRES_DB=gateway_load_test",
      INFRA_IMAGES.postgres,
      "-c",
      "fsync=off",
      "-c",
      "synchronous_commit=off",
      "-c",
      "full_page_writes=off",
    ]);
    await start(`${prefix}-cache`, network, ["--network-alias", "cache", INFRA_IMAGES.valkey]);
    await start(`${prefix}-bus`, network, ["--network-alias", "bus", INFRA_IMAGES.nats, "-js"]);
    let serial = 0;
    const core = async () => {
      const number = serial++;
      const name = await start(`${prefix}-core-${number}`, network, [
        "--ip",
        `${SUBNET_PREFIXES[label]}.${10 + number}`,
        "--network-alias",
        "app-core",
        "--env-file",
        envPath,
        `ghcr.io/k2b-dev/cloud-core:${tags[label]}`,
      ]);
      await ready(name, "/_cloud/ready");
      return name;
    };
    let active = await core();
    const gateway = await start(`${prefix}-gateway`, network, [
      "--publish",
      "127.0.0.1::3000",
      "--env-file",
      envPath,
      `ghcr.io/k2b-dev/cloud-gateway:${tags[label]}`,
    ]);
    await ready(gateway, "/health");
    const published = await docker(["port", gateway, "3000/tcp"]);
    check(/^127\.0\.0\.1:\d+$/.test(published), "Gateway must publish only on loopback");
    const path = "/auth/login";
    const url = `http://${published}${path}`;
    const request = async (): Promise<LoadAnswer> => {
      const response = await fetch(url, {
        headers: { host: HOST },
        redirect: "manual",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(PROFILE.deadlineMs)]),
      });
      const body = await response.text();
      // A gateway health page, redirect or routing fallback must never count as a successful app request.
      if (response.status !== 200) return { status: response.status };
      return body.includes("<html") && response.headers.get("content-type")?.includes("text/html")
        ? { status: 200 }
        : { status: 0, reason: "status 200, but not the sign-in page" };
    };
    const warmup = async () => {
      const deadline = performance.now() + 60_000;
      let consecutive = 0;
      while (consecutive < 20 && performance.now() < deadline) {
        controller.signal.throwIfAborted();
        try {
          consecutive = (await request()).status === 200 ? consecutive + 1 : 0;
        } catch {
          consecutive = 0;
        }
        await Bun.sleep(PROFILE.intervalMs);
      }
      check(consecutive === 20, "Core login must route through gateway before measurement");
    };

    return {
      async round(number: number): Promise<Round> {
        const failures: FailedRequest[] = [];
        // The older replica goes only after its log is read.
        const containers = [{ title: "gateway", name: gateway }];
        const measure = (phase: Phase, swap?: () => Promise<void>) =>
          sendLoad({
            requests: PROFILE.requestsPerPhase[phase],
            path,
            send: request,
            swap,
            signal: controller.signal,
            onFailure: (failure) => {
              const failed = { label, round: number, phase, ...failure };
              failures.push(failed);
              recordFailure(report.failedRequests, failed, console.log);
            },
          });
        // A previous swap's cache recovery is not part of the next steady-state control.
        await warmup();
        const old = active;
        containers.push({ title: "older core", name: old });
        try {
          const single = await measure("single");
          const next = await core();
          containers.push({ title: "newer core", name: next });
          const dual = await measure("dual");
          const swap = await measure("swap", () => docker(["stop", "--time", "35", old], 45_000).then(() => {}));
          active = next;
          return { single, dual, swap };
        } finally {
          await printLogsAround(failures, containers, {
            logs: (name, since, until) => docker(["logs", "--timestamps", "--since", since, "--until", until, name]),
            sleep: Bun.sleep,
            now: Date.now,
            print: console.log,
          });
          if (active !== old) await remove(old);
        }
      },
    };
  };

  const stop = () => {
    controller.abort(new Error("Load comparison interrupted"));
    for (const child of children) child.kill("SIGKILL");
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  let failure: unknown;
  try {
    // Pull immutable tags once and retain the resolved image identities before starting either stack.
    // This commit comes first: on a release commit, the same run of "Main" publishes the release tags.
    const imagesDue = Date.now() + IMAGE_WAIT_MS;
    for (const label of ["candidate", "release"] as const)
      for (const app of ["core", "gateway"]) {
        const image = `ghcr.io/k2b-dev/cloud-${app}:${tags[label]}`;
        await (label === "candidate" ? pullCandidateImage(image, imagesDue) : pullReleaseImage(image));
        // `join` needs strings and fails on Docker versions whose template data are untyped lists; `json` takes both.
        report.images[`${label}.${app}`] = await docker(["image", "inspect", "--format", "{{.Id}} {{json .RepoDigests}}", image]);
      }
    deadline = setTimeout(
      () => controller.abort(new Error("Load comparison exceeded its run budget")),
      COMPARISON_TIMEOUT_MS - CLEANUP_BUDGET_MS,
    );
    await save();
    const release = await boot("release");
    const candidate = await boot("candidate");
    for (let index = 0; index < PROFILE.rounds; index++) {
      // Reverse order on alternate pairs to expose drift instead of always favoring the second stack.
      for (const label of index % 2 === 0 ? (["release", "candidate"] as const) : (["candidate", "release"] as const)) {
        const roundBegan = performance.now();
        const round = await (label === "release" ? release : candidate).round(index + 1);
        const ms = performance.now() - roundBegan;
        report.timing.rounds.push({ label, round: index + 1, ms });
        report[label].push(round);
        await save();
        console.log(JSON.stringify({ label, round: index + 1, ms, metrics: round }));
      }
    }
    report.comparison = compare(report.release, report.candidate, PROFILE.deadlineMs);
    console.log(JSON.stringify(report.comparison));
    check(report.comparison.failures.length === 0, report.comparison.failures.join("; "));
  } catch (error) {
    failure = error;
    // Diagnostics describe the failing stage, never arbitrary application response content.
    report.failure = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(deadline);
    controller.abort();
    for (const child of children) child.kill("SIGKILL");
    await Promise.all([...children].map((child) => child.exited));
    const cleanup: string[] = [];
    for (const name of [...containers].reverse()) {
      try {
        await remove(name);
      } catch {
        cleanup.push(`container ${name}`);
      }
    }
    for (const name of networks) {
      try {
        // A network that Docker refused to create is not left over.
        await docker(["network", "rm", "--force", name], 10_000, true);
      } catch {
        cleanup.push(`network ${name}`);
      }
    }
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    if (cleanup.length) {
      report.failure = `${report.failure ?? ""}; cleanup incomplete: ${cleanup.join(", ")}`;
      failure = new Error(report.failure);
    }
    await save();
  }
  if (failure) throw failure;
  check(report.release.length === PROFILE.rounds && report.candidate.length === PROFILE.rounds, "Incomplete comparison");
  for (const phase of PHASES)
    check(
      [...report.release, ...report.candidate].every((round) => round[phase].requests === PROFILE.requestsPerPhase[phase]),
      "Incomplete load",
    );
  return report;
};
