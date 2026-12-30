# Third-party notices

## SheetJS Community Edition (`xlsx`) 0.20.3

- Copyright (C) 2012-present SheetJS LLC
- License: Apache License 2.0 (<https://www.apache.org/licenses/LICENSE-2.0>)
- Source of the vendored artifact: <https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz>
- Vendored at `vendor/xlsx-0.20.3.tgz` and referenced as `file:vendor/xlsx-0.20.3.tgz`.
  The full license text is shipped in the tarball (`package/LICENSE`) and replicated verbatim in `licenses/SheetJS-Apache-2.0.txt`.
- The package is used unmodified. It is bundled into the application only when the
  spreadsheet import feature is built into a distributed artifact; any such artifact must
  keep this notice and the Apache-2.0 license text available to recipients.

Recorded digests of the vendored tarball (2,409,319 bytes):

| Algorithm | Digest |
| --- | --- |
| SHA-256 | `8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8` |
| SHA-512 | `a0b0eade3c3b01c2ea2961f60210a9553665f267fa5f661178ff8d7a1d12254cd5fc1759623b61f78b46e6da22301d4f3eb62dc4e09f6a850292fb6e1fedc024` |
| npm integrity | `sha512-oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==` |

Two independent downloads produced identical digests. This only shows the download was
consistent; SheetJS does not publish reference digests, so it is **not** an independent
authenticity verification. The digests are a tamper-evidence baseline from the first
verified download (trust on first use).

## saxes 6.0.0 (experimental OOXML stream reader)

- License: ISC (declared in the package metadata; the published tarball ships no LICENSE
  file; see the ISC section below for the upstream attribution).
- npm integrity: `sha512-xAg7SOnEhrm5zI3puOOKyy1OMcMlIJZYNJY7xLBwSze0UjhPLnWfj2GF2EpT0jmzaJKIWKHLsaSSajf35bcYnA==`
- Provenance limits: registry signature only, no SLSA attestation; last release in 2022.
  The integrity value above matches the registry and the lockfile; it is not an
  independent authenticity verification.
- Known risks: char-by-char JavaScript parser (CPU bound); namespaces are not resolved
  (prefixes are stripped). Mitigations: strict mode, DOCTYPE rejected, inputs bounded by
  byte budgets, execution confined to a Web Worker.
- Bundled into the import Worker in the PoC and production single-file builds. The production UI exposes these notices and the Apache-2.0 license in its local-session panel.

## xmlchars 2.2.0 (transitive dependency of saxes)

- License: MIT. Copyright Louis-Dominique Dubeau and contributors to xmlchars.
- npm integrity: `sha512-JZnDKK8B0RCDw84FNdDAIpZK+JuJw+s7Lz8nksI7SIuU3UXJJslUthsi+uWBUYOwPFwW7W7PRLRfUKpxjtjFCw==`
- Same provenance limits as saxes.

MIT license text (copied from `node_modules/xmlchars/LICENSE`):

```text
Copyright Louis-Dominique Dubeau and contributors to xmlchars

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## ISC license (saxes)

Attribution per the upstream `LICENSE` of saxes 6.0.0 (verified by the repository owner against
the versioned upstream source). The npm package itself ships no license file. The second
notice relates to the original `sax` project from which saxes was forked.

```text
Copyright (c) Contributors

Copyright (c) Isaac Z. Schlueter and Contributors

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

The upstream license also mentions historical `String.fromCodePoint` code that it states is no
longer used; that code is not part of the licensed material shipped here.

Any artifact that bundles saxes must ship all notices in this file.
