import { describe, expect, test } from "bun:test";
import { type Build, IMAGE_WAIT_MS, mainBuild, waitForImage } from "./gateway-load-images";

const image = "ghcr.io/example/cloud-core:sha-0123456789ab";
const building: Build = { status: "pending", reason: "Main is still building it" };
const built: Build = { status: "succeeded", reason: "Main succeeded" };
const broken: Build = { status: "failed", reason: "Main ended with failure" };
const silent: Build = { status: "unknown", reason: "GitHub does not say" };

/** A clock that only `sleep` moves, a registry that hands the image out from `publishedAt` on, and Main's state by time. */
const world = (publishedAt: number, main: (at: number) => Build, registryError: (at: number) => string = () => "manifest unknown") => {
  let at = 0;
  const pulls: number[] = [];
  const logs: string[] = [];
  const run = () =>
    waitForImage(image, {
      pull: async () => {
        pulls.push(at);
        if (at < publishedAt) throw new Error(`docker pull failed (1): ${registryError(at)}\n`);
      },
      build: async () => main(at),
      deadline: IMAGE_WAIT_MS,
      now: () => at,
      sleep: async (ms) => {
        at += ms;
      },
      log: (line) => logs.push(line),
    });
  return { run, pulls, logs, time: () => at };
};

describe("waiting for the images of a commit", () => {
  test("an image that exists is pulled once, without asking or waiting", async () => {
    const { run, pulls, logs, time } = world(0, () => {
      throw new Error("nothing to ask");
    });
    await run();
    expect([pulls.length, logs.length, time()]).toEqual([1, 0, 0]);
  });

  test("an image that arrives after some minutes is pulled then, and the log says what it waits for", async () => {
    const { run, logs, time } = world(8 * 60_000, () => building);
    await run();
    expect(time()).toBe(8 * 60_000);
    expect(logs[0]).toBe(
      `Waiting for ${image} (25 min left): Main is still building it; last pull: docker pull failed (1): manifest unknown`,
    );
  });

  test("a registry error and a GitHub that does not answer in between do not end the wait", async () => {
    const { run, logs, time } = world(
      6 * 60_000,
      (at) => (at >= 60_000 && at < 3 * 60_000 ? silent : building),
      (at) => (at >= 60_000 && at < 2 * 60_000 ? "500 Internal Server Error" : "manifest unknown"),
    );
    await run();
    expect(time()).toBe(6 * 60_000);
    expect(logs.some((line) => line.includes("GitHub does not say; last pull: docker pull failed (1): 500"))).toBe(true);
  });

  test("an image that never arrives fails after 25 minutes and names the image and the reason", async () => {
    const { run, time } = world(Infinity, () => building);
    await expect(run()).rejects.toThrow(
      `Cloud image ${image} did not arrive in time, because Main is still building it; no other image substituted`,
    );
    expect(time()).toBe(IMAGE_WAIT_MS);
  });

  test("a failed Main ends the wait at once", async () => {
    const { run, time } = world(Infinity, (at) => (at >= 2 * 60_000 ? broken : building));
    await expect(run()).rejects.toThrow(`Cloud image ${image} did not arrive, because Main ended with failure`);
    expect(time()).toBe(2 * 60_000);
  });

  test("an image published just before Main failed elsewhere is still taken", async () => {
    let pulls = 0;
    await waitForImage(image, {
      pull: async () => {
        if (++pulls < 2) throw new Error("manifest unknown");
      },
      build: async () => broken,
      deadline: IMAGE_WAIT_MS,
      now: () => 0,
      sleep: async () => {},
      log: () => {},
    });
    expect(pulls).toBe(2);
  });

  test("a succeeded Main leaves five pulls for the registry, then fails", async () => {
    const late = world(60_000, () => built);
    await late.run();
    const never = world(Infinity, () => built);
    await expect(never.run()).rejects.toThrow("did not arrive, because Main succeeded");
    expect(never.pulls).toEqual([0, 20_000, 40_000, 60_000, 80_000]);
  });
});

describe("the state of Main", () => {
  const ask = (runs: { status: string; conclusion: string | null }[]) =>
    mainBuild("abc", undefined, async () => Response.json({ workflow_runs: runs.map((run) => ({ ...run, html_url: "url" })) }));

  test("comes from the runs of exactly this commit, with the token of the job", async () => {
    let asked: [string, unknown] | undefined;
    await mainBuild("abc", "token", async (url, init) => {
      asked = [url, init.headers];
      return Response.json({ workflow_runs: [] });
    });
    expect(asked?.[0]).toEndWith("/actions/workflows/main.yml/runs?head_sha=abc");
    expect(asked?.[1]).toMatchObject({ authorization: "Bearer token" });
  });

  test("is pending while any run goes on, and ended otherwise", async () => {
    const done = (conclusion: string) => ({ status: "completed", conclusion });
    expect((await ask([done("failure"), { status: "queued", conclusion: null }])).status).toBe("pending");
    expect((await ask([done("cancelled"), done("success")])).status).toBe("succeeded");
    expect((await ask([done("cancelled")])).reason).toBe("the workflow Main ended with cancelled for this commit (url)");
    expect((await ask([])).status).toBe("unknown");
  });

  test("is unknown when GitHub answers red or not at all", async () => {
    const red = await mainBuild("abc", undefined, async () => new Response("rate limit", { status: 403 }));
    const gone = await mainBuild("abc", undefined, async () => {
      throw new Error("connection reset");
    });
    expect([red.status, gone.status]).toEqual(["unknown", "unknown"]);
    expect(red.reason).toContain("HTTP 403");
    expect(gone.reason).toContain("connection reset");
  });
});
