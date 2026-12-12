import { expect, test } from "bun:test";
import { s3Encode, s3Query, s3Request, signS3 } from "./s3-request";

// The published examples of AWS Signature Version 4 for S3 (\"Examples: Signature Calculations\").
const example = {
  host: "examplebucket.s3.amazonaws.com",
  region: "us-east-1",
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
};
const empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const signature = (authorization: string) => /Signature=([0-9a-f]+)$/.exec(authorization)?.[1];

test("signs the AWS GET object example with a range header", () => {
  const authorization = signS3({
    ...example,
    method: "GET",
    path: "/test.txt",
    query: "",
    headers: { range: "bytes=0-9", "x-amz-content-sha256": empty, "x-amz-date": "20130524T000000Z" },
  });
  expect(authorization).toContain("SignedHeaders=host;range;x-amz-content-sha256;x-amz-date");
  expect(signature(authorization)).toBe("f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
});

test("signs the AWS PUT object example with an encoded key", () => {
  const authorization = signS3({
    ...example,
    method: "PUT",
    path: `/${s3Encode("test$file.text")}`,
    query: "",
    headers: {
      date: "Fri, 24 May 2013 00:00:00 GMT",
      "x-amz-content-sha256": "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
      "x-amz-date": "20130524T000000Z",
      "x-amz-storage-class": "REDUCED_REDUNDANCY",
    },
  });
  expect(signature(authorization)).toBe("98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
});

test("signs the AWS bucket examples, including the listing query", () => {
  const headers = { "x-amz-content-sha256": empty, "x-amz-date": "20130524T000000Z" };
  expect(s3Query({ prefix: "J", "max-keys": "2" })).toBe("max-keys=2&prefix=J");
  expect(signature(signS3({ ...example, method: "GET", path: "/", query: s3Query({ prefix: "J", "max-keys": "2" }), headers }))).toBe(
    "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
  );
  expect(signature(signS3({ ...example, method: "GET", path: "/", query: s3Query({ lifecycle: "" }), headers }))).toBe(
    "fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543",
  );
});

test("sends each header value exactly as it signs it, with inner whitespace collapsed", async () => {
  const headers = { "x-amz-content-sha256": empty, "x-amz-date": "20130524T000000Z" };
  const plain = signS3({
    ...example,
    method: "PUT",
    path: "/a",
    query: "",
    headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
  });
  expect(
    signS3({ ...example, method: "PUT", path: "/a", query: "", headers: { ...headers, "content-type": " text/plain;  charset=utf-8 " } }),
  ).toBe(plain);
  let received: string | null = null;
  using server = Bun.serve({
    port: 0,
    fetch(request) {
      received = request.headers.get("content-type");
      return new Response(null);
    },
  });
  const connection = {
    endpoint: server.url.origin,
    bucket: "cloud-test",
    region: "us-east-1",
    access_key_id: "key",
    secret_access_key: "secret",
  };
  await s3Request(connection, {
    method: "PUT",
    key: "a",
    body: new TextEncoder().encode("x"),
    headers: { "content-type": "text/plain;  charset=utf-8" },
    signal: AbortSignal.timeout(5_000),
  });
  expect(received as string | null).toBe("text/plain; charset=utf-8");
});
