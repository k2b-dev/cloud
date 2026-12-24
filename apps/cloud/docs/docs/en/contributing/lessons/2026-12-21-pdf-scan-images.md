### Scanned pages appeared blank in the PDF preview

- **What happened:** Four valid scans opened as white pages. The viewer showed no error, even when the missing image was the only content on the page.
- **Root cause:** The package omitted the decoders for JPEG 2000 and fax images. It also applied the canvas limit to source images before resizing them. In both cases pdf.js could finish drawing a page after dropping its image.
- **Error class:** A renderer reports success after losing an embedded resource.
- **Guard:** `lightbox.browser.test.ts` counts seven dark bands in each of six synthetic scans rendered by the built package. It also checks local decoder requests, retry, and access to the original PDF past the image limit. `pdf-viewer.browser.test.ts` distinguishes a genuinely blank page from a later page that exceeds the limit.
