# Runtime Observability Guide

Observability surfaces: console commands (`version`, debug overlays), `EditorLogger`, `ResourceScope`, telemetry hooks.

- Use `__Engine` debug proxy only in editor context.
- Systems must use `SystemContext`, never globals.
- Crash reports reach the server via the client crash reporter.
