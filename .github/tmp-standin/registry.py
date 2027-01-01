# Temporary stand-in for the image registry: keeps everything in memory and can be told to fail once.
#   POST /_fail?method=PUT&path=/manifests/&status=503   fail the next matching request
#   POST /_drop                                         forget one cached layer
import hashlib, json, re, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

blobs, manifests, uploads, faults = {}, {}, {}, []

class Registry(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def reply(self, status, body=b"", headers={}):
        self.send_response(status)
        for name, value in {"Content-Length": str(len(body)), "Docker-Distribution-API-Version": "registry/2.0", **headers}.items():
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def error(self, status, code):
        self.reply(status, json.dumps({"errors": [{"code": code, "message": {"BLOB_UNKNOWN": "blob unknown to registry"}.get(code, code.lower())}]}).encode(),
                   {"Content-Type": "application/json"})

    def handle_request(self):
        url = urlparse(self.path)
        query = {k: v[0] for k, v in parse_qs(url.query).items()}
        size = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(size) if size else b""
        if self.headers.get("Transfer-Encoding") == "chunked":
            while (n := int(self.rfile.readline(), 16)):
                body += self.rfile.read(n)
                self.rfile.readline()
            self.rfile.readline()
        path = url.path
        if path == "/_clear":
            faults.clear()
            return self.reply(200)
        if path == "/_fail":
            faults.append(query)
            return self.reply(200)
        if path == "/_drop":
            for name, (data, _) in manifests.items():
                if name.endswith(":cache"):
                    cache = json.loads(data)
                    gone = [m["digest"] for m in cache.get("layers") or cache["manifests"] if "layer" in m["mediaType"]]
                    for digest in gone:
                        blobs.pop(digest, None)
                    return self.reply(200, " ".join(gone).encode())
            return self.reply(404)
        for fault in list(faults):
            if fault["method"] == self.command and fault["path"] in path:
                # fails every such request for `window` seconds, as a registry that is down does; tools retry by themselves
                since = fault.setdefault("since", time.time())
                if time.time() - since > int(fault.get("window", 0)):
                    faults.remove(fault)
                    if "window" in fault:
                        continue
                if "delay" in fault:
                    time.sleep(int(fault["delay"]))
                status = int(fault["status"])
                return self.error(status, {401: "UNAUTHORIZED", 404: "BLOB_UNKNOWN"}.get(status, "UNAVAILABLE"))
        if path == "/v2/":
            return self.reply(200)
        if m := re.fullmatch(r"/v2/(.+)/blobs/uploads/([^/]*)", path):
            name, upload = m.groups()
            upload = upload or uuid.uuid4().hex
            data = uploads.get(upload, b"") + body
            if "digest" in query:
                blobs[query["digest"]] = data
                return self.reply(201, headers={"Location": f"/v2/{name}/blobs/{query['digest']}", "Docker-Content-Digest": query["digest"]})
            uploads[upload] = data
            headers = {"Location": f"/v2/{name}/blobs/uploads/{upload}", "Range": f"0-{max(len(data) - 1, 0)}"}
            return self.reply(202, headers=headers)
        if m := re.fullmatch(r"/v2/(.+)/blobs/(sha256:.+)", path):
            data = blobs.get(m[2])
            if data is None:
                return self.error(404, "BLOB_UNKNOWN")
            headers = {"Docker-Content-Digest": m[2], "Content-Type": "application/octet-stream", "Accept-Ranges": "bytes"}
            if start := re.match(r"bytes=(\d+)-", self.headers.get("Range") or ""):
                at = int(start[1])
                headers["Content-Range"] = f"bytes {at}-{len(data) - 1}/{len(data)}"
                return self.reply(206, data[at:], headers)
            return self.reply(200, data, headers)
        if m := re.fullmatch(r"/v2/(.+)/manifests/(.+)", path):
            name, reference = m.groups()
            digest = "sha256:" + hashlib.sha256(body).hexdigest()
            if self.command == "PUT":
                entry = (body, self.headers.get("Content-Type"))
                manifests[f"{name}:{reference}"] = manifests[f"{name}@{digest}"] = entry
                return self.reply(201, headers={"Docker-Content-Digest": digest, "Location": path})
            entry = manifests.get(f"{name}@{reference}" if reference.startswith("sha256:") else f"{name}:{reference}")
            if entry is None:
                return self.error(404, "MANIFEST_UNKNOWN")
            data, kind = entry
            return self.reply(200, data, {"Content-Type": kind, "Docker-Content-Digest": "sha256:" + hashlib.sha256(data).hexdigest()})
        return self.error(404, "NOT_FOUND")

    do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = handle_request

ThreadingHTTPServer(("127.0.0.1", 5000), Registry).serve_forever()
