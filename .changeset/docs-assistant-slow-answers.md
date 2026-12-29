---
"@k2b/cloud-product": patch
---

The assistant of the documentation website no longer loses an answer that is slow to start or pauses. The web server kept Bun's limit of 10 seconds without data, and the assistant gave up after 15 seconds without a first byte, after a pause of 30 seconds, or after 45 seconds in total. It now waits 60 seconds for a model call and allows 120 seconds for an answer. A question may also take up to 5 turns of the model instead of 3, so fewer common questions end at the work limit, and a long answer is no longer cut off after 600 tokens. It answers up to 6 questions at the same time instead of 2, so readers whose connection is gone do not lock out others.
