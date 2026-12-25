import { Api } from "./perf-baseline/seed";

/** The running development stack of this checkout. Its scripts write made-up data, so they only talk to this machine. */
export const devOrigin = (): string => `http://localhost:${process.env.CLOUD_DEV_PORT ?? 3000}`;

/** Signs in as the local administrator and accepts the terms, which a new stack asks for once. */
export const devSession = async (): Promise<Api> => {
  const api = new Api(devOrigin(), AbortSignal.timeout(300_000));
  await api.login("dev-admin").catch((error: Error) => {
    console.error(`Cannot sign in at ${api.origin}: ${error.message}\nIs the stack ready? See \`bun run dev:status\`.`);
    process.exit(1);
  });
  return api;
};
