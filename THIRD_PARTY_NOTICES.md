# Third-Party Notices

Cloud includes third-party dependencies. Each dependency remains governed
by its own license.

This file highlights notable third-party license obligations and metadata that
must not be confused with the Cloud project license. It is not a complete bill of
materials.

## Runtime and Distributed Assets

- The Core image contains the DB-IP IP to City Lite and IP to ASN Lite
  databases, © DB-IP.com, licensed under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  Attribution: [IP Geolocation by DB-IP](https://db-ip.com).
  Converted from gzip only; otherwise unmodified.

- IBM Plex, Onest and Geist Mono fonts are provided under the SIL Open Font
  License 1.1.
- The photo editor (`packages/luma`) delivers six fonts for text on a photo. Their
  files come unchanged from the packages of [Fontsource](https://fontsource.org):
  - Onest, `@fontsource/onest` 5.3.1, SIL Open Font License 1.1.
    Copyright 2021 The Onest Project Authors (https://github.com/simpals/onest)
  - Lora, `@fontsource/lora` 5.3.0, SIL Open Font License 1.1.
    Copyright 2011 The Lora Project Authors
    (https://github.com/cyrealtype/Lora-Cyrillic), with Reserved Font Name "Lora"
  - Geist Mono, `@fontsource/geist-mono` 5.3.0, SIL Open Font License 1.1.
    Copyright 2024 The Geist Project Authors
    (https://github.com/vercel/geist-font.git)
  - Caveat, `@fontsource/caveat` 5.3.0, SIL Open Font License 1.1.
    Copyright 2014 The Caveat Project Authors
    (https://github.com/googlefonts/caveat)
  - Permanent Marker, `@fontsource/permanent-marker` 5.3.0, Apache-2.0.
    Copyright (c) 2010 by Font Diner, Inc. All rights reserved.
  - Anton, `@fontsource/anton` 5.3.0, SIL Open Font License 1.1.
    Copyright 2020 The Anton Project Authors
    (https://github.com/googlefonts/AntonFont.git)

  Licenses: [OFL-1.1](https://openfontlicense.org),
  [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0).
- Tabler Icons are used for UI iconography. The package metadata for
  `@tabler/icons-webfont` may omit the `license` field in some published
  versions; the upstream project describes the icon set as MIT-licensed.
- DOMPurify is dual-licensed under MPL-2.0 or Apache-2.0. Cloud relies on the
  Apache-2.0 option.
- `sharp` is Apache-2.0. Its prebuilt `libvips` packages, such as
  `@img/sharp-libvips-*`, are LGPL-3.0-or-later and are included transitively
  through file processing dependencies.

- Tools ships `libheif-js` 1.23.5 under LGPL-3.0, including `libheif`
  (LGPL-3.0) and `libde265` (LGPL-3.0). It reaches browsers only as a lazily
  loaded Tools chunk for HEIC/HEIF conversion. LGPL-3.0 is compatible with
  Cloud's AGPL-3.0 distribution; these libraries retain their LGPL terms.
- The tools website (`apps/tools`) delivers the same `libheif-js` 1.23.5, with
  `libheif` and `libde265`, under LGPL-3.0. It reaches a browser only when
  somebody opens a HEIC/HEIF photo that the browser cannot read itself.
  Sources: [libheif-js](https://github.com/catdad-experiments/libheif-js),
  [libheif](https://github.com/strukturag/libheif),
  [libde265](https://github.com/strukturag/libde265).
  License: [LGPL-3.0](https://www.gnu.org/licenses/lgpl-3.0.html).

- The tools website (`apps/tools`) delivers `@cantoo/pdf-lib` 2.11.1 to change
  PDF files. It is MIT-licensed, with parts from pdf.js under Apache-2.0, and
  brings `culori` (MIT), `fflate` (MIT), `node-html-better-parser` (MIT),
  `html-entities` (MIT), and `tslib` (0BSD).
  Source: [cantoo-scribe/pdf-lib](https://github.com/cantoo-scribe/pdf-lib).
- The tools website delivers `pdfjs-dist` 6.5.438 (Apache-2.0, Mozilla
  Foundation) to draw PDF pages, including `core-js` polyfills (MIT, © Denis
  Pushkarev and CoreJS Company) and the decoders for JBIG2 (from PDFium,
  BSD-3-Clause, with a wrapper under Apache-2.0) and JPEG 2000 (OpenJPEG,
  BSD-2-Clause). Source: [mozilla/pdf.js](https://github.com/mozilla/pdf.js).
  Both libraries reach a browser only when somebody opens a PDF file. The full
  license texts follow this list in the site's `licenses.txt`.

## Dependency Licenses

For a full dependency inventory, inspect the lockfile and installed dependency
metadata for the exact build being distributed.
