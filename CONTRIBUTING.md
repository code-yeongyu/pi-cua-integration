# Contributing to pi-cua-integration

Keep changes small, targeted, and tested.

Before opening a PR:

```bash
bun install
bun run check
bun run test
bun run test:integration
npm pack --dry-run
```

Development and CI use Bun 1.5.0. When you change dependencies, refresh both lockfiles: `bun install` (updates `bun.lock`) and `npm install --package-lock-only --ignore-scripts` (updates `package-lock.json`, which npm consumers rely on).

`bun run check` runs Bun's built-in lint and format checks, the lint regression fixtures and `tsc --noEmit`. Use `bun run lint:fix` for automatic fixes. Add cases to `scripts/lint-fixtures.mjs` when changing `bunfig.toml` or the local lint plugin.

Keep `typebox` aligned with the exact version declared by `@earendil-works/pi-coding-agent`: Pi resolves extension imports to its own copy. The agent-loop tests also import `pi-agent-core` and `pi-ai` directly.

If behavior changes, update `README.md`, `CHANGELOG.md`, and tests.

Tests follow `#given X #when Y #then Z` naming with `// given / // when / // then` body comments.

Do not use `any`, `@ts-ignore`, or `@ts-expect-error`. Validate and narrow unknown data at boundaries.

All Pi SDK imports go through `src/pi/` boundary barrel — never import `@earendil-works/pi-coding-agent` (or `@code-yeongyu/senpi`) directly from feature modules.

The Python daemon (`python/daemon.py`) is the runtime contract with Cua. Any change to the daemon protocol must update `src/cua/protocol.ts`, the TypeScript types, and integration tests.
