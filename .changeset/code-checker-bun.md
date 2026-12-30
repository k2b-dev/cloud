---
"@k2b/cloud-product": patch
---

The separate Code checker image built from `checker.Dockerfile` now runs on Bun 1.4.4, like the other images, instead of Bun 1.4.2, which a public advisory lists for its brotli decoder. The image build also works again; it stopped with unresolved packages. If you build this image yourself, rebuild it. The checker has no network access, and there is nothing to configure.
