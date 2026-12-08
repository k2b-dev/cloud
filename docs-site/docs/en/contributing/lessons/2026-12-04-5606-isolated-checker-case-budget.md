### Independent checker cases shared one test timeout

- **What happened:** The stdlib import regression test reached Bun's default five-second timeout. Bun killed its active checker child, which then reported `code_analysis_failed` between tests.
- **Root cause:** One test awaited seven independent isolated compiler invocations. Their combined duration exceeded the per-test deadline; the earlier stdlib staging and bundling checks had succeeded.
- **Error class:** Independent subprocess checks accumulated under one test deadline.
- **Guard:** Each forbidden stdlib subpath is a separate `test.each` case, and the dynamic import has its own test. The complete Code suite runs with the ordinary CI timeout; no timeout was raised.
