### Healthy owner reads can exhaust a shared provider deadline

- **What happened:** A managed Code overview returned a partial page even though every owner provider answered successfully.
- **Root cause:** Each application shared a 400 ms provider budget across sequential waves of individual owner reads. With two concurrent reads per application, 17 owners needed nine waves; healthy reads could exceed that budget.
- **Error class:** A bounded fan-out whose accumulated wave latency exceeds its shared deadline.
- **Guard:** The Code overview integration fixture pins one canonical root call per application and candidate batch, admits all 50 owners under a controlled clock, and checks stalled-provider cancellation separately. A real-deadline comparison records the effect of healthy provider latency without depending on shared-runner throughput. Providers without the optional batch contract retain their individual-reader limits.
