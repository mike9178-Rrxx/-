# SDD ledger — plan: docs/superpowers/plans/2026-11-05-gundam-paint-lab-optimization-plan.md

Pre-flight: Task 1 produces project snapshots, restore sequencing, autosave scheduling, and history persistence. Task 5 consumes those interfaces for byte accounting and stale-task cancellation. Keep persistence serialization independent of runtime DOM, and route all restore/pipeline operations through the existing pipeline generation guard.

Task 0: complete (no Git repository; baseline logs under docs/superpowers/baseline-2026-11-05; bundled Playwright runtime used)

Task 1: complete (files js/project-persistence.js, index.html, css/style.css, js/app.js, tests/regression.cjs, tests/ui-smoke.cjs, README.md; tests: node tests/regression.cjs → exit 0 with ProjectPersistence unit + HTTP/file/fallback PASS; node tests/ui-smoke.cjs → exit 0 with project save/open/corrupt protection/auto recovery/no IndexedDB PASS)
Task 1: Ruling: autosave recovery notice reads the stored draft without normalizing on startup — normalization remains in the explicit restore path so a stale draft cannot hide the recovery prompt; cost if wrong is a malformed draft may be shown and then rejected on restore.
Task 1: Ruling: project source and recolor data URLs are decoded before ingest — this preserves the current document when a damaged layer would otherwise fail after a new image had been installed; cost if wrong is duplicate image decode work during open.

Task 5: complete (files js/app.js, tests/regression.cjs, tests/ui-smoke.cjs, README.md; tests: node tests/regression.cjs → exit 0 with 10-cycle stress in HTTP/file/fallback; node tests/ui-smoke.cjs → exit 0 with memory budget and IndexedDB fallback PASS)
Task 5: Ruling: use a conservative 80 bytes per processed pixel and a 512MB runtime budget — this accounts for the current pixel arrays, eight canvas backing stores, and a bounded project snapshot while retaining the 2000px long-edge path; cost if wrong is a valid large image may be rejected earlier than its actual peak usage.
Task 5: Ruling: cancelPendingPipeline resolves stale Worker jobs as cancelled and terminates the worker — this avoids unresolved awaits while generation checks prevent stale writes; cost if wrong is a cancelled request must be recomputed by a later pipeline.

Final review: self-review plus fresh read-only reviewer completed. Critical and Important findings fixed with new malformed-history, base64 preflight, autosave fallback, memory gate, and generation guards; final regression and UI smoke logs are final-regression-2026-11-06.txt and final-ui-smoke-2026-11-06.txt. No Git repository is present, so file lists and test logs are the integration checkpoint.
Final: fixed atomic restore and malformed history — preflight validates encoded arrays/history before ingest, restore decodes all asynchronous layers before committing, and generation changes abort without partial writes; UI smoke corrupt-history case and full suite PASS.
Final: fixed autosave/manual save race — revision-aware queued writes wait for transaction completion and only clear dirty state when the saved revision is still current; UI smoke fallback/reload path and full suite PASS.
Final: fixed budget and payload guards — 512MB runtime budget, 80 bytes per processed pixel, 64MB per decoded base64 array, aggregate project payload checks, and snapshot headroom checks are enforced before allocation; regression memory gate and 10-cycle stress PASS.
Final: fixed concurrent project open — projectOpenGen suppresses stale source/layer decode completions and image/sample loads invalidate pending project opens; corrupted project tests keep the current document unchanged.
Final verification: `node tests/regression.cjs` exit 0 with HTTP/file/fallback PASS; `node tests/ui-smoke.cjs` exit 0 with project, autosave, malformed-history, memory, and no-IndexedDB PASS.
