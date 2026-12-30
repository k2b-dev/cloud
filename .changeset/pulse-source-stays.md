---
"@k2b/cloud-product": patch
"@k2b/cloud": patch
---

Pulse no longer redraws the open source and the source list every five seconds. The dialog **Connect** and a new API key stay open. A press on a source in the list, or on the menu and buttons of the open source, counts when the page reads its data again, also when the value under the pointer changes in that moment. The open menu, the focus and selected text in values of the open source that did not change stay. In the administration, a press on a running base counts too, with one exception: a press on its state is still lost when its operation starts or ends in that very moment. API key rows of `@k2b/cloud/access/v2` stay in place when an app reads its keys again.
