import { afterAll, describe, expect, test } from "bun:test";
import { distinctBytes } from "../../../../scripts/fixtures/paced-object-store";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { objectStoreArea } from "../_internal/object-store-area";
import { objectStoreBackend } from "../_internal/object-store-config";
import { copyObjectInStore } from "../_internal/object-store-write";
import { bindProcessApplicationId, clearProcessApplicationId, getProcessApplicationId } from "../_internal/process-identity";
import { abortUpload, completeUpload, createUpload, headObject, uploadPart } from "../_internal/s3-multipart";
import { servePublicStorage } from "../server/public-storage";
import { type ObjectStoreFile, ObjectWriteError, storage } from "./object-store";
import { set } from "./settings";
import { useTestSettings } from "./settings/settings.test-fixture";

const suite = suiteFor("s3", "database", "valkey");
suite("platform object store against S3", () => {
  const previousId = getProcessApplicationId();
  useTestSettings({
    "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
    "storage.region": process.env.CLOUD_TEST_S3_REGION,
    "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
    "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
    "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
    "storage.max_object_bytes": 32 * 1024 ** 2,
    "app.url": "https://cloud.example.test",
  });
  describe("package objects", () => {
    const suffix = crypto.randomUUID().replaceAll("-", "");
    const appA = `store-a-${suffix}`;
    const appB = `store-b-${suffix}`;
    const files: ObjectStoreFile[] = [];
    const inApp = (id: string, packageName = id) => {
      clearProcessApplicationId();
      bindProcessApplicationId(id, [], packageName);
    };
    const tracked = (key: string, visibility: "private" | "public" = "private") => {
      const file = (visibility === "public" ? storage.public : storage).file(key);
      files.push(file);
      return file;
    };
    afterAll(async () => {
      try {
        await Promise.all(files.map((file) => file.delete()));
      } finally {
        clearProcessApplicationId();
        if (previousId) bindProcessApplicationId(previousId);
      }
    });

    test("apps in one package share private documents, copying, listing and public images", async () => {
      const group = `shared-${suffix}`;
      inApp(appA, group);
      const document = tracked("shared.pdf");
      await document.write("shared", { type: "application/pdf" });
      const image = tracked("shared.png", "public");
      await image.write(new Blob(["image"], { type: "image/png" }));
      inApp(appB, group);
      expect(await storage.file("shared.pdf").text()).toBe("shared");
      expect((await storage.list()).contents?.map((item) => item.key)).toEqual(["shared.pdf"]);
      expect(await storage.public.file("shared.png").exists()).toBe(true);
      expect(await storage.public.file("shared.png").url).toContain(`/public/storage/${group}/shared.png`);
      const copied = tracked("shared-copy.pdf");
      await storage.file("shared.pdf").copy(copied.key);
      expect(await copied.text()).toBe("shared");
      await storage.file("shared.pdf").delete();
      expect(await document.exists()).toBe(false);
    });

    test("S3 serves exactly the requested ranges, including the last byte", async () => {
      inApp(`range-${suffix}`);
      const file = tracked("parts/reset.bin");
      await file.write(new Uint8Array([0, 7, 42, 127, 255]));
      const read = (start: number, endExclusive: number) =>
        new Response(file.stream({ range: { start, endExclusive }, maxBytes: endExclusive - start })).bytes();
      expect(await read(0, 1)).toEqual(new Uint8Array([0]));
      expect(await read(1, 4)).toEqual(new Uint8Array([7, 42, 127]));
      expect(await read(4, 5)).toEqual(new Uint8Array([255]));
      await expect(read(4, 6)).rejects.toThrow();
      await expect(read(5, 6)).rejects.toThrow();
    });

    test("a download brings exactly the interval, and never bytes of two versions", async () => {
      inApp(`download-${suffix}`);
      const file = tracked("large.bin");
      const [content, other] = [distinctBytes(9 * 1024 ** 2 + 3), distinctBytes(18 * 1024 ** 2).slice(9 * 1024 ** 2 - 3)];
      await file.write(content);
      const end = content.length;
      for (const [start, endExclusive] of [
        [0, end],
        [1_000_001, 7_654_321],
        [end - 1, end],
      ] as const) {
        const bytes = await new Response(file.download({ range: { start, endExclusive } })).bytes();
        expect(Buffer.from(bytes).equals(content.subarray(start, endExclusive))).toBe(true);
      }
      await expect(new Response(file.download({ range: { start: 0, endExclusive: end + 1 } })).bytes()).rejects.toThrow();
      const parts: Uint8Array[] = [];
      let replaced = false;
      const reading = (async () => {
        for await (const part of file.download({ range: { start: 0, endExclusive: end } })) {
          parts.push(part);
          if (!replaced) await file.write(other);
          replaced = true;
        }
      })();
      // S3 checks the ETag itself. A store that did not would be caught by the ETag of its answer.
      await expect(reading).rejects.toMatchObject({ status: 412 });
      const got = Buffer.concat(parts);
      expect(got.length).toBeLessThan(end);
      expect(got.equals(content.subarray(0, got.length))).toBe(true);
    });

    test("stat and delete answer the same with a signal as without one", async () => {
      inApp(`signal-${suffix}`);
      const { signal } = new AbortController();
      const [typed, untyped, missing] = [tracked("typed.txt"), tracked("untyped"), tracked("missing")];
      await typed.write("typed", { type: "text/plain" });
      await untyped.write("");
      for (const file of [typed, untyped]) {
        const [without, withSignal] = [await file.stat(), await file.stat({ signal })];
        // Bun answers with a native object, whose values do not count as its own fields.
        expect(withSignal).toEqual({ size: without.size, etag: without.etag, type: without.type, lastModified: without.lastModified });
        await file.delete({ signal });
        expect(await file.exists()).toBe(false);
      }
      // Deleting what is gone is not an error, asking for it is.
      await missing.delete();
      await missing.delete({ signal });
      for (const options of [undefined, { signal }]) await expect(missing.stat(options)).rejects.toMatchObject({ code: "NoSuchKey" });
    });

    test("isolates two apps, both visibility parts, metadata, copying, listing, and signed requests", async () => {
      inApp(appB);
      const victim = tracked("secret.txt");
      await victim.write("app B private document", { type: "text/plain" });
      inApp(appA);
      const own = tracked("secret.txt");
      const publicImage = tracked("images/café.png", "public");
      expect(await own.exists()).toBe(false);
      expect(await own.write("app A private document", { type: "text/plain" })).toBe(22);
      await publicImage.write(new Uint8Array([1, 2, 3]), { type: "image/png" });
      expect(await own.text()).toBe("app A private document");
      expect(await own.bytes()).toEqual(new TextEncoder().encode("app A private document"));
      expect(await new Response(own.stream()).text()).toBe("app A private document");
      expect(await own.size).toBe(22);
      expect((await own.stat()).size).toBe(22);
      expect((await own.stat()).type).toStartWith("text/plain");
      const copied = tracked("copies/document.txt");
      expect(await own.copy(copied.key)).toBe(22);
      expect(await copied.text()).toBe(await own.text());
      const privateKeys = (await storage.list()).contents?.map((item) => item.key).sort();
      expect(privateKeys).toEqual(["copies/document.txt", "secret.txt"]);
      expect((await storage.list({ prefix: "copies/" })).contents?.map((item) => item.key)).toEqual(["copies/document.txt"]);
      expect((await storage.public.list()).contents?.map((item) => item.key)).toEqual(["images/café.png"]);
      expect(await storage.file(publicImage.key).exists()).toBe(false);
      const first = await storage.list({ maxKeys: 1 });
      expect(first.isTruncated).toBe(true);
      expect(first.nextContinuationToken).toBeDefined();
      const second = await storage.list({ maxKeys: 1, continuationToken: first.nextContinuationToken });
      expect(second.contents?.length).toBe(1);
      expect(second.contents?.[0]?.key).not.toBe(first.contents?.[0]?.key);
      expect((await storage.list({ startAfter: "copies/document.txt" })).contents?.map((item) => item.key)).toEqual(["secret.txt"]);

      const signed = await own.presign();
      const url = new URL(signed);
      expect(decodeURIComponent(url.pathname)).toEndWith(`/private/${appA}/secret.txt`);
      expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
      const response = await fetch(signed);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("app A private document");
      const head = await fetch(await own.presign({ method: "HEAD" }), { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).toBe("22");
      const tampered = new URL(signed);
      tampered.pathname = tampered.pathname.replace(`/private/${appA}/`, `/private/${appB}/`);
      const denied = await fetch(tampered);
      expect(denied.ok).toBe(false);
      await denied.body?.cancel();

      for (const key of ["../../" + appB + "/private/secret.txt", "../../../secret.txt", "%2e%2e/%2fsecret", "x/../secret.txt"]) {
        expect(() => storage.file(key)).toThrow();
        await expect(storage.list({ prefix: key })).rejects.toThrow();
        await expect(own.copy(key)).rejects.toThrow();
      }
      // WHATWG fetch normalizes this path, then S3 rejects the invalidated signature.
      const normalization = signed.replace(`/private/${appA}/`, `/private/${appA}/../${appB}/`);
      const normalized = new Request(normalization);
      expect(new URL(normalized.url).pathname).toEndWith(`/private/${appB}/secret.txt`);
      const normalizationResponse = await fetch(normalized);
      expect(normalizationResponse.ok).toBe(false);
      await normalizationResponse.body?.cancel();

      const nested = tracked(`packages/${appB}/private/secret.txt`);
      await nested.write("still inside app A");
      expect(await victim.text()).toBe("app B private document");
      inApp(appB);
      expect((await storage.list()).contents?.map((item) => item.key)).toEqual(["secret.txt"]);
      const foreignToken = await storage.list({ continuationToken: first.nextContinuationToken });
      expect(foreignToken.contents?.every((item) => item.key === "secret.txt") ?? true).toBe(true);
      expect((await storage.public.list()).contents ?? []).toEqual([]);
      expect(await storage.file("copies/document.txt").exists()).toBe(false);
      await own.delete();
      expect(await own.exists()).toBe(false);
      expect(await victim.text()).toBe("app B private document");
      const deletion = await fetch(await copied.presign({ method: "DELETE" }), { method: "DELETE" });
      expect(deletion.ok).toBe(true);
      await deletion.body?.cancel();
      expect(await copied.exists()).toBe(false);
    });

    test("anonymous delivery serves public files and never private files or encoded traversal", async () => {
      inApp(appA);
      const image = tracked("web/picture.png", "public");
      await image.write("image", { type: "image/png" });
      const response = await servePublicStorage(new Request(await image.url));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("etag")).toBeTruthy();
      expect(await response.text()).toBe("image");
      const head = await servePublicStorage(new Request(await image.url, { method: "HEAD" }));
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");
      const active = tracked("web/page.svg", "public");
      await active.write("<svg/>", { type: "image/svg+xml" });
      const download = await servePublicStorage(new Request(await active.url));
      expect(download.headers.get("content-disposition")).toBe("attachment");
      expect(download.headers.get("content-security-policy")).toContain("sandbox");
      expect(download.headers.get("x-content-type-options")).toBe("nosniff");
      await download.body?.cancel();
      const privateFile = tracked("private-only.txt");
      await privateFile.write("private");
      const hidden = await servePublicStorage(new Request(`https://cloud.example.test/public/storage/${appA}/private-only.txt`));
      expect(hidden.status).toBe(404);
      for (const key of ["%252e%252e/private-only.txt", "x%2f..%2fprivate-only.txt", "x/%2e%2e/private-only.txt"]) {
        const denied = await servePublicStorage(new Request(`https://cloud.example.test/public/storage/${appA}/${key}`));
        expect(denied.status).toBe(404);
      }
    });

    test("enforces the configured byte limit before replacing an existing S3 object", async () => {
      inApp(appA);
      await set("storage.max_object_bytes", 5);
      try {
        const file = tracked("limited.txt");
        await file.write("first");
        await expect(file.write("second")).rejects.toMatchObject({ code: "storage_write_too_large", outcome: "not_written" });
        await expect(file.write(new Response("too much"))).rejects.toMatchObject({ code: "storage_write_too_large" });
        expect(await file.text()).toBe("first");
        expect(await file.size).toBe(5);
      } finally {
        await set("storage.max_object_bytes", 32 * 1024 ** 2);
      }
    });

    const MiB = 1024 ** 2;
    const source = (total: number, onPull?: (pulled: number) => void) => {
      let pulled = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulled >= total) return controller.close();
          const chunk = Uint8Array.from({ length: Math.min(256 * 1024, total - pulled) }, (_, index) => (pulled + index) % 251);
          pulled += chunk.byteLength;
          onPull?.(pulled);
          controller.enqueue(chunk);
        },
      });
    };
    const digest = async (stream: ReadableStream<Uint8Array>) => {
      const hash = new Bun.CryptoHasher("sha256");
      for await (const chunk of stream) hash.update(chunk);
      return hash.digest("hex");
    };

    test("streams a large object through multipart; the operator budget is the ceiling a call cannot raise", async () => {
      inApp(appA);
      const file = tracked("streamed/large.bin");
      const total = 4 * 8 * MiB + 3 * MiB;
      // 35 MiB is above the 32 MiB setting: asking for more per call does not help.
      await expect(file.write(source(total), { maxBytes: 64 * MiB })).rejects.toMatchObject({
        outcome: "not_written",
        code: "storage_write_too_large",
      });
      expect(await file.exists()).toBe(false);
      await set("storage.max_object_bytes", 64 * MiB);
      try {
        expect(await file.write(source(total), { type: "application/octet-stream" })).toBe(total);
        expect(await file.size).toBe(total);
        await expect(new Response(file.stream({ maxBytes: 32 * MiB })).bytes()).rejects.toThrow("byte limit");
        expect(await digest(file.stream())).toBe(await digest(source(total)));
        const copied = tracked("streamed/large-copy.bin");
        await expect(file.copy(copied.key, { maxBytes: 32 * MiB })).rejects.toMatchObject({ code: "storage_write_too_large" });
        expect(await file.copy(copied.key)).toBe(total);
        expect(await digest(copied.stream())).toBe(await digest(source(total)));
      } finally {
        await set("storage.max_object_bytes", 32 * MiB);
      }
    });

    test("an abort during a multipart write ends the upload and leaves no object", async () => {
      inApp(appA);
      const file = tracked("streamed/aborted.bin");
      const caller = new AbortController();
      const write = file.write(
        source(40 * MiB, (pulled) => {
          if (pulled >= 12 * MiB) caller.abort(new Error("request closed"));
        }),
        { signal: caller.signal },
      );
      await expect(write).rejects.toMatchObject({ name: "ObjectWriteError", outcome: "not_written", code: "storage_write_aborted" });
      expect(await file.exists()).toBe(false);
    });

    test("an upload left by a crash never becomes an object, and its confirmed end refuses later parts", async () => {
      inApp(appA);
      const { config } = await objectStoreBackend();
      const path = `${objectStoreArea("private")}streamed/crashed.bin`;
      const file = tracked("streamed/crashed.bin");
      const signal = AbortSignal.timeout(60_000);
      const uploadId = await createUpload(config, path, undefined, signal);
      await uploadPart(config, path, uploadId, 1, new Uint8Array(5 * MiB), signal);
      expect(await file.exists()).toBe(false);
      expect(await abortUpload(config, path, uploadId)).toBe("aborted");
      await expect(uploadPart(config, path, uploadId, 2, new Uint8Array(1), signal)).rejects.toMatchObject({ status: 404 });
      await expect(completeUpload(config, path, uploadId, [{ partNumber: 1, etag: '"x"' }], signal)).rejects.toThrow();
      expect(await abortUpload(config, path, uploadId)).toBe("absent");
      expect(await file.exists()).toBe(false);
    });

    test("a resumable upload sends parts across calls and appears only on completion", async () => {
      inApp(appA);
      const file = tracked("resumable/upload.bin");
      const first = new Uint8Array(5 * MiB).fill(7);
      const last = new TextEncoder().encode("tail");
      const uploadId = await file.upload.start({ type: "application/octet-stream" });
      const etags = [await file.upload.part(uploadId, 1, first)];
      // A repeated part replaces the earlier bytes of that number.
      etags.push(await file.upload.part(uploadId, 2, new Uint8Array(3)));
      etags[1] = await file.upload.part(uploadId, 2, last);
      expect(await file.exists()).toBe(false);
      await expect(file.upload.part(uploadId, 0, last)).rejects.toThrow(RangeError);
      await expect(file.upload.part(uploadId, 2, new Uint8Array(64 * MiB + 1))).rejects.toThrow(RangeError);
      const parts = etags.map((etag, index) => ({ partNumber: index + 1, etag }));
      await expect(file.upload.complete(uploadId, [...parts].reverse())).rejects.toThrow(RangeError);
      expect(await file.upload.complete(uploadId, parts, { maxBytes: 64 * MiB })).toBe(first.byteLength + last.byteLength);
      const bytes = await new Response(file.stream({ maxBytes: 64 * MiB })).bytes();
      expect(bytes.byteLength).toBe(first.byteLength + last.byteLength);
      expect(new TextDecoder().decode(bytes.subarray(first.byteLength))).toBe("tail");

      const tooLarge = tracked("resumable/too-large.bin");
      const large = await tooLarge.upload.start();
      const parts2 = [{ partNumber: 1, etag: await tooLarge.upload.part(large, 1, first) }];
      await expect(tooLarge.upload.complete(large, parts2, { maxBytes: MiB })).rejects.toMatchObject({
        name: "ObjectWriteError",
        code: "storage_write_too_large",
        outcome: "not_written",
      });
      expect(await tooLarge.exists()).toBe(false);

      // A known total is refused while the parts are still loose, so the same upload can end within a higher budget.
      const known = tracked("resumable/known-total.bin");
      const loose = await known.upload.start();
      const parts3 = [{ partNumber: 1, etag: await known.upload.part(loose, 1, first) }];
      await expect(known.upload.complete(loose, parts3, { maxBytes: MiB, size: first.byteLength })).rejects.toMatchObject({
        code: "storage_write_too_large",
        outcome: "not_written",
      });
      expect(await known.upload.complete(loose, parts3, { maxBytes: 64 * MiB, size: first.byteLength })).toBe(first.byteLength);

      const abandoned = tracked("resumable/abandoned.bin");
      const ended = await abandoned.upload.start();
      await abandoned.upload.part(ended, 1, last);
      expect(await abandoned.upload.abort(ended)).toBe("aborted");
      await expect(abandoned.upload.part(ended, 2, last)).rejects.toMatchObject({ name: "ObjectWriteError", outcome: "not_written" });
      expect(await abandoned.upload.abort(ended)).toBe("absent");
      expect(await abandoned.exists()).toBe(false);
    });

    test("copies above the single-request size part by part inside the store", async () => {
      inApp(appA);
      const { config } = await objectStoreBackend();
      const original = tracked("streamed/copy-source.bin");
      const total = 11 * MiB;
      await original.write(source(total), { type: "application/pdf" });
      const target = tracked("streamed/copy-parts.bin");
      const area = objectStoreArea("private");
      const measured = await headObject(config, area + original.key, AbortSignal.timeout(60_000));
      // Plain checks: an asymmetric matcher in toMatchObject replaced the received etag in Bun 1.4.
      expect(measured?.size).toBe(total);
      expect(typeof measured?.etag).toBe("string");
      // A version other than the measured one is never copied, in one request or in parts.
      const stale = { ...measured!, etag: '"00000000000000000000000000000000"' };
      const refused = tracked("streamed/copy-stale.bin");
      for (const partBytes of [undefined, 5 * MiB]) {
        const error = await copyObjectInStore(config, area + original.key, area + refused.key, stale, { partBytes }).catch(
          (reason: unknown) => reason,
        );
        expect(error).toBeInstanceOf(ObjectWriteError);
        expect((error as ObjectWriteError).outcome).toBe("not_written");
        expect(((error as ObjectWriteError).cause as { status?: number }).status).toBe(412);
      }
      expect(await refused.exists()).toBe(false);
      expect(await copyObjectInStore(config, area + original.key, area + target.key, measured!, { partBytes: 5 * MiB })).toBe(total);
      expect((await target.stat()).type).toStartWith("application/pdf");
      expect(await digest(target.stream())).toBe(await digest(source(total)));
    });
  });
});
