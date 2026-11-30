import { expect, test } from "bun:test";
import { decimalExample } from "../../examples/decimal";

const expected = { lineNet: 100, recovered: 100, formatted: "1,00", scaled: "9999" };

test("decimal example in Bun", () => {
  expect(decimalExample()).toEqual(expected);
});

test("decimal browser bundle runs in a worker without DOM or optional finance peers", async () => {
  const build = await Bun.build({
    entrypoints: [new URL("../../examples/decimal.ts", import.meta.url).pathname],
    target: "browser",
    plugins: [
      {
        name: "no-optional-finance-peers",
        setup(build) {
          build.onResolve({ filter: /^(zod|ibantools|saxes|libxml2-wasm)(\/|$)/ }, () => {
            throw new Error("Root decimal imports must not resolve optional finance peers");
          });
        },
      },
    ],
  });
  expect(build.success).toBe(true);
  const code = await build.outputs[0]!.text();
  const url = URL.createObjectURL(
    new Blob([code, "\npostMessage({ result: decimalExample(), dom: typeof document }); close();"], { type: "text/javascript" }),
  );
  let worker: Worker | undefined;
  try {
    const response = await new Promise<unknown>((resolve, reject) => {
      worker = new Worker(url, { type: "module" });
      worker.onmessage = (event) => resolve(event.data);
      worker.onerror = (event) => reject(new Error(event.message));
    });
    expect(response).toEqual({ result: expected, dom: "undefined" });
  } finally {
    worker?.terminate();
    URL.revokeObjectURL(url);
  }
});
