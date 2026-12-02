import { expect, mock, test } from "bun:test";
import { readReleasePrJson } from "./release-pr-body-api";

const endpoint = "repos/fixture/cloud/pulls/1";
const response = JSON.stringify({ title: "fix(test): keep the check", body: "Closes #1" });
const cliFailure = (stderr: string) => new Error("gh api failed", { cause: Object.assign(new Error("exit 1"), { stderr }) });
const clock = () => {
  let time = 0;
  return {
    now: () => time,
    elapse: (ms: number) => {
      time += ms;
    },
    wait: mock(async (ms: number) => {
      time += ms;
    }),
  };
};

test.each(["unexpected end of JSON input", ...[408, 429, 500, 502, 503, 504].map((status) => `gh: unavailable (HTTP ${status})`)])(
  "recovers from a transient CLI read: %s",
  async (stderr) => {
    const time = clock();
    const read = mock().mockRejectedValueOnce(cliFailure(stderr)).mockResolvedValue(response);
    expect(await readReleasePrJson(endpoint, read, time)).toEqual(JSON.parse(response));
    expect(read.mock.calls).toEqual([[30_000], [29_000]]);
    expect(time.wait.mock.calls).toEqual([[1_000]]);
  },
);

test.each(["", '{"title":', "not JSON"])("retries an invalid response %j, without real waiting", async (body) => {
  const time = clock();
  const read = mock().mockResolvedValueOnce(body).mockResolvedValue(response);
  expect(await readReleasePrJson(endpoint, read, time)).toEqual(JSON.parse(response));
  expect(read).toHaveBeenCalledTimes(2);
});

test.each([400, 401, 403, 404, 422, 501])("HTTP %i fails immediately even with a decode error in stderr", async (status) => {
  const time = clock();
  const failure = cliFailure(`gh: error (HTTP ${status})\nunexpected end of JSON input`);
  const read = mock().mockRejectedValue(failure);
  await expect(readReleasePrJson(endpoint, read, time)).rejects.toBe(failure);
  expect(read).toHaveBeenCalledTimes(1);
  expect(time.wait).not.toHaveBeenCalled();
});

test("an unknown command error fails immediately", async () => {
  const time = clock();
  const failure = cliFailure("gh: not logged in");
  const read = mock().mockRejectedValue(failure);
  await expect(readReleasePrJson(endpoint, read, time)).rejects.toBe(failure);
  expect(time.wait).not.toHaveBeenCalled();
});

test("persistent failures stop after three reads and name the unavailable API", async () => {
  const time = clock();
  const failure = cliFailure("gh: Bad Gateway (HTTP 502)");
  const read = mock().mockRejectedValue(failure);
  await expect(readReleasePrJson(endpoint, read, time)).rejects.toMatchObject({
    message: `GitHub API unavailable: ${endpoint} after 3 read(s) within 30000 ms`,
    cause: failure,
  });
  expect(read.mock.calls).toEqual([[30_000], [29_000], [27_000]]);
  expect(time.wait.mock.calls).toEqual([[1_000], [2_000]]);
});

test("a slow failed read uses the original deadline instead of adding another command budget", async () => {
  const time = clock();
  const failure = cliFailure("gh: Bad Gateway (HTTP 502)");
  const read = mock(async () => {
    time.elapse(29_500);
    throw failure;
  });
  await expect(readReleasePrJson(endpoint, read, time)).rejects.toMatchObject({ cause: failure });
  expect(read).toHaveBeenCalledTimes(1);
  expect(time.wait).not.toHaveBeenCalled();
});

test("a delayed wakeup never starts a read after the deadline", async () => {
  const time = clock();
  const read = mock().mockRejectedValue(cliFailure("gh: Bad Gateway (HTTP 502)"));
  const wait = mock(async () => time.elapse(31_000));
  await expect(readReleasePrJson(endpoint, read, { now: time.now, wait })).rejects.toThrow("GitHub API unavailable");
  expect(read).toHaveBeenCalledTimes(1);
});

test("valid JSON is returned once for validation; body violations are not retried", async () => {
  const time = clock();
  const invalidPr = { title: 42, body: "gh: misleading (HTTP 502)" };
  const read = mock(async () => JSON.stringify(invalidPr));
  expect(await readReleasePrJson(endpoint, read, time)).toEqual(invalidPr);
  expect(read).toHaveBeenCalledTimes(1);
  expect(time.wait).not.toHaveBeenCalled();
});
