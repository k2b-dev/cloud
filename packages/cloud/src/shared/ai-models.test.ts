import { expect, test } from "bun:test";
import { AiProviderInputSchema } from "./ai-models";

test("the address of a provider takes what a request can reach over http, and refuses anything else without failing", () => {
  const takes = (baseUrl: unknown) =>
    AiProviderInputSchema.safeParse({ id: "demo", type: "vllm", label: "Demo", dataBoundary: "private", baseUrl }).success;
  // stored providers are read with this check, so an address with a slash too few stays readable
  for (const address of [
    "https://ki.example.org/v1",
    "HTTP://127.0.0.1:8000",
    " https://ki.example.org ",
    "https:/ki.example.org",
    "http:ki.example.org",
  ])
    expect({ address, takes: takes(address) }).toEqual({ address, takes: true });
  for (const address of ["ki.example.org", "", "https://", "ftp://ki.example.org", "javascript:alert(1)", "localhost:8000"])
    expect({ address, takes: takes(address) }).toEqual({ address, takes: false });
});
