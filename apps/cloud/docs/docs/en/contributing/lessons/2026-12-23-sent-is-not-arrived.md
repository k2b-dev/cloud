### A font test took "sent" for "arrived"

- **What happened:** In WebKit a bold word stood in the fallback font, 10.7 px off its width in Onest, and the test failed on a pull request that changes no fonts.
- **Root cause:** The test server released the stylesheet as soon as it had sent the preloaded faces. Under load the first frame could come before the browser had read them, and `font-display: optional` then keeps the fallback.
- **Error class:** A test orders browser events by what its server has sent.
- **Guard:** The page reports each face that has arrived through its resource timing, and the server holds the stylesheet until all of them are in the browser.
