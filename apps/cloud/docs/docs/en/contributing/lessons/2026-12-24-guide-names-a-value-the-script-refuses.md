### The release check refused the documented release tag

- **What happened:** `release:preflight` stopped at `CLOUD_IMAGE_TAG=v0.97.0`, the form that the operations guide tells operators to use. With a `sha-` tag it failed later, because it compared the images of Postgres and NATS with the Cloud release.
- **Root cause:** The script accepted only `sha-` tags, `.env.prod.example` showed one, and the guides had moved to release tags. The tests covered the parts of the script, but not the value that the guides give.
- **Error class:** A command and its guide describe the same input separately and drift apart.
- **Guard:** The preflight test reads every `CLOUD_IMAGE_TAG` from the guides and from `.env.prod.example` and requires the command to accept it. The Compose test refuses a deprecated variable with a value of the template's own and a named documentation page that does not exist.
