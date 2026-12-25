### A test saw an empty PDF page that was not empty

- **What happened:** In WebKit, the test of a large JPEG scan twice counted 0 bars instead of 7. The preview had packed the page correctly. The test of the scan in Files failed the same way.
- **Root cause:** The test drew the `<img>` of the page to a canvas of its own. While WebKit decodes a picture on another thread to paint it on the page, `drawImage` of the same element draws nothing. It reports no error, and `decode()` has already resolved.
- **Error class:** A test measures through a second drawing and blames the product when that drawing is empty.
- **Guard:** `lightbox.browser.test.ts` and `FileLightbox.browser.test.ts` count in a bitmap made from the packed picture. One test of the viewer and the scan tests of Files stop `drawImage` for every picture on the page and still expect the ink. [Browser testing](/en/docs/contributing/testing-browsers) names the rule.
