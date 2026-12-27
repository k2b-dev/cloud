---
"@k2b/cloud": patch
"@k2b/cloud-product": minor
---

Scripts read large Grids tables with fewer calls. `records.list` returns up to 200 records per call instead of 50; the default stays 20. To read a whole table, pass `page.nextCursor` of one page as `cursor` of the next until `page.hasMore` is false: records that are added, changed, or deleted meanwhile make no other record repeat or go missing. A page that would be too large ends early and says where to go on, and `tooLarge` names a record that is too large on its own. `offset` works as before with up to 50 records per call. Record lists and table views with reference fields also load faster. For applications, `assertCapabilityManifestEvolution` accepts a higher `maximum` of an input number.
