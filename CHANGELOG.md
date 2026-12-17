# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `cua_batch` takes `script`: the steps as text, one per line or separated by `;`, such as `set e6 9; pick e8 Medium; press e2; wait e12 gone; expect e3 = Ada; click 120,340; type hello; key cmd+s; drag 10,10 200,200; reorder e1 Apple, Banana`, with `app`, `shot`, `ondialog` and `done` lines for the options. Each step means the same as its JSON object, which stays accepted as `steps`, but takes a model a fraction of the output tokens: over the 50 `cua_batch` and `cua_ax_act` calls of 21 CuaDriverBench trials (Opus 5.5, low thinking), their arguments drop from an estimated 5,961 tokens to 1,836-2,137 (chars/4: 2,375 to 902), and every one of them converts to a script that parses back to the same steps (`scripts/estimate-script-tokens.ts`). A value runs to the end of its step unless quoted; a script with a mistake is refused before anything runs, naming the step.
- `done` (a script line, `done <one-line answer>`, or the `done` parameter of `cua_batch` and `cua_ax_act`) ends the run after the call that finishes the task: when every step passed and no dialog is left open, the result reads as the final reply, its text first and led by the answer itself (`DONE` for `done DONE`), and carries pi's `terminate`, so the agent stops without asking the model again. That saves the closing model call, 2.4 s on average in those trials. Otherwise the result says `Not done` and why. A batch's result now reports a sheet or dialog left open after its last step (`dialog`).
- `expect` and `wait_for` steps take an element `id` from the latest tree: `expect e3 = Ada` checks the value that element shows now, and `wait e9 gone` waits until it has left the window.
- `cua_ax_act` and `ax_act` steps take `set` and `pick` for `set_value` and `menu` for `show_menu`, and `action` defaults to `press`, or to `set_value` when a value is given.
- While `cua_batch` is active, a `<cua_tools>` section goes after the system prompt, also after a custom `--system-prompt` (which drops the tools' prompt guidelines): send the steps you can name as one script with no text between cua calls, and finish a screen task in its last batch with `expect` checks and `done <final reply>`; when the instructions ask for a final word such as DONE, it goes in that `done` line and no reply follows (CuaDriverBench's system prompt asks for one, and the model answered it in a separate call even with the tool description saying so). On the macOS host it also says to answer dialogs the task announces with `ondialog`. Together with the script, this guidance (measured when it came as two prompt guidelines) drops the trials' output per model call from 124 tokens to about 80, and a trial's from 705 to about 375 with one call fewer: about 3.7 s per task at the measured 6.45 ms per output token.
- `localhost.observeOnStart` (default `true` in localhost mode): on a macOS host each run starts with the tree `cua_ui_tree` would list for the one app with a window that the prompt names as a word of its own, else for the frontmost window, attached after the prompt as a custom message (`cua-ui-tree`, not displayed) when it is read within 400 ms, within 150 elements and about 3k tokens. It is read through `cua_ui_tree`'s path and front-app rules, so its ids and revision carry on. In all nine BenchLab trials of the terse2 run the model's first call was `cua_ui_tree({app: "BenchLab"})`, with BenchLab not yet in front. The daemon's `ui_tree` takes `named_in` for that, and its `warm` method gets the host's first read ready (connection, accessibility, a screenshot), which session start awaits for at most 3 s.
- `scripts/estimate-script-tokens.ts` prices those changes on recorded pi sessions.
- `cua_ui_tree` (macOS host, localhost mode) lists the frontmost window, or a named app's window, from the accessibility tree: one line per control or text with a stable id, role, name, the value of fields, pop-ups and checkboxes, tooltip, state, and its centre and size in pixels of the latest screenshot, e.g. `[e12] AXButton "Apply" @412,300 80x22 [press]`. Elements are read in batched messages, breadth first, within 250 elements (`maxNodes` up to 2000), 60 children per container and 3 s, with a 1 s timeout per message; a revision passed as `since` lists only the lines that changed. On an M5 Pro a warm read takes 20 ms for an 88-element window (Aside) and 185 ms at the 250-element limit in a slow app (Music).
- `cua_ax_act` presses, focuses, opens the menu of, or sets an element by id through accessibility, without the pointer or keyboard and also in windows that are not in front. `set_value` goes by role: a text field is focused and takes the text, a pop-up or menu button picks the item with that title, a checkbox or radio button turns on or off, a slider takes a number. An element whose role or name changed since the tree is refused. It answers with the tree's changes once the tree holds still; `screenshot: true` adds a screenshot.
- `cua_batch` runs up to 32 steps in one call: input actions, `ax_act` by id or by name and role, `wait_for` an element to appear or go or the screen to change, and `expect` checks on elements and values. Every step is parsed before the first one runs; the batch stops at the first failure and answers with one line per step, the tree's changes and/or a settled screenshot. A failed step skips the rest of the message's actions, like any failed action.
- On sandboxes and on hosts without macOS accessibility, `cua_ui_tree`, `cua_ax_act` and accessibility batch steps fail with JSON-RPC code `-32004` (not supported on this target).
- `scripts/bench-ui-tree.py` times `cua_ui_tree` read-only.
- `cua_batch` takes a `reorder` step: given a table's, outline's or list's id and its rows' names top to bottom, the daemon drags the rows one at a time, planned from the order the list shows after every drop, waits until the order changes and holds still in the accessibility tree instead of taking screenshots, and fails saying what the list reads when it will not take that order. Like a click, it brings the list's app to the front first unless `localhost.background` is set, so the first press drags instead of only activating the app. A task like BenchLab's MB-09 (five rows into a stated order, then Done) takes one `cua_ui_tree` and one `cua_batch`.
- `cua_ui_tree` lists table and outline rows, `[e30] AXRow #2 "Banana" @640,412 280x24 [select]`: the row's place from the top, the first text of each of its cells, and its centre; cell text that only repeats its row gets no line. The walk heads for the keyboard focus first and reads the focused list's rows on screen before the rest of the window, so they show within the element limit, and it skips rows scrolled out of view: on an M5 Pro, Music's window at the 250-element limit now lists its track rows and reads in 46 ms instead of 170 ms (median of 11 warm reads). Text with a label of its own shows its text as a value, `AXStaticText "Status" ="Done"`.
- `cua_ax_act` and `ax_act` steps take `select`, which makes a table or outline row the selected one as a click would; `focus` and `set_value` on a row act on its editable cell.
- On the macOS host, a sheet or alert that comes up during `cua_batch` stops the batch before its next step, unless that step names an element in it: the next step reports `Not run: a sheet "<what it asks>" with the buttons ... came up after step N`, and the result lists the dialog whole, with ids. The batch looks 60 ms after every step that acts on the app (input other than a hover or scroll, `ax_act`, `reorder`), and on every poll of a `wait_for`.
- `cua_batch` takes `onDialog: { press: "Don't Allow" }` (or a list of names): each sheet or alert that comes up is answered with the first named button it offers, and the batch goes on; the step notes `Then answered ...`. It answers at most 8 dialogs per batch and stops when a dialog stays open.
- `localhost.background` (default `false`) leaves the front app to the user: no input brings an app to the front first.

- `cua_move` moves the pointer without clicking (hover), and `cua_drag` presses at `from`, moves to `to` in steps and releases there (for reordering lists, sliders, selecting text). `cua_click` takes `modifiers` (`shift`, `ctrl`, `alt`, `cmd`) held for the whole click.
- Every input tool (`cua_click`, `cua_move`, `cua_drag`, `cua_type`, `cua_key`, `cua_scroll`) returns a screenshot once the screen settles after the action (`screenshot`, default `true`), so the model sees the result without spending a turn on `cua_screenshot`. The daemon looks again from 60 ms after the action every 100 ms until the change holds still, at most 600 ms, ignoring faint animation and a few moving cells such as a caret or spinner; the result names the settle time and says `No visible change` only when nothing changed. A screenshot that fails after the action reports the action as done.

### Changed

- `cua_ui_tree` with `app` brings that app to the front first, through the same path as input (unless `localhost.background` is set), and when the read right after looks unfinished (fewer than 10 elements, or a named group or web area with nothing in it) reads the window once more 250 ms later. In CuaDriverBench IR-04 the first tree listed 6 elements, an empty "Northwind Weekly page" group among them, because BenchLab's window was not active; the model then spent a screenshot and a pixel batch, about 5 s, before the page filled in to 23 elements. The result says `Brought <app> to the front first.` `scripts/bench-ui-tree.py` reads in the background so it stays read-only.
- Batch results are shorter, since they are the next call's input: a passed step's line says what it did, a failed step's names the step and its reason, and the per-step milliseconds are gone.
- The tool descriptions teach the script first, and the `cua-control` skill leads with few, short turns, the script and `done`.
- `cua_drag` and drag steps hold 30 ms after the press, move in five steps 10 ms apart and hold 40 ms before the release (were 50 ms, ten steps 15 ms apart and 50 ms): about 120 ms instead of 250 ms. `reorder` retries a drag that changed nothing at the slower pace.
- On the macOS host in localhost mode, a click, hover or drag first brings the app whose window is under the pointer to the front, and `cua_ax_act`, `ax_act` and `reorder` steps the app of the latest tree, once per call and only when another app is in front (unless `localhost.background` is set). Before, a first click on a background window only activated it, an app that was not in front showed no tooltips on hover, and a pop-up's menu in such an app did not take its item. The result says `Brought <app> to the front first.`
- `cua_ui_tree` lists icons that have a description, not only those with a tooltip, names a button or field without a label by its subrole's description (`AXButton "close button"`), and heads a focused sheet or dialog `Sheet of <app>` or `Dialog "<title>" of <app>` instead of `Window ""`. Element names, and the row names of a `reorder` step, match straight quotes to the curly ones apps show, so `name: "Don't Save"` finds `Don’t Save`.
- Batch steps are parsed in `python/batch_steps.py`; `python/action_batch.py` runs them.
- The daemon's Python modules load as the `pi_cua` package so they can import one another. The screenshot pixel mapping, both ways, moved to `python/screen_geometry.py`, and single input tools and batch steps share one request parser that maps pixels and splits key chords before anything runs.
- The `cua-control` skill teaches reading the tree first on a macOS host, acting on named controls with `cua_ax_act`, running known sequences with `cua_batch`, and falling back to pixels.
- Tools that change the target run sequentially, so the actions of one message happen in the order written. Pi and Senpi keep running a message's remaining tool calls after one fails, so the extension now skips the rest of that message's target-changing tools after a failure; the next turn starts clean.
- The `cua-control` skill teaches grouping the actions on one screen into one message with `screenshot: false` on all but the last, relying on the returned screenshot instead of a separate `cua_screenshot`, and preferring keyboard shortcuts.

- A fresh install works: `python/requirements.txt` pins the cua stack (`cua==0.1.6`, `cua-sandbox>=0.8,<0.9`, plus the fast-capture packages), and every install hint (session warning, `/cua`, the daemon's errors, README and docs) is `<python> -m pip install -r <absolute path to that file>`. `pip install --upgrade cua` no longer works for this extension, since `cua-sandbox` dropped `Localhost` in 0.9.1. When cua imports but lacks `Sandbox`, `Image` or `Localhost`, the daemon's ready event sets `cuaIncompatible` and names the installed version, and the session warning says the cua is incompatible instead of not installed.
- README install instructions use `pi install git:github.com/code-yeongyu/pi-cua-integration` (and `senpi install git:...`); the package is not published to npm.
- The publish workflow skips the npm publish step with a notice when the `NODE_AUTH_TOKEN` secret is not configured, so release runs stay green.
- CI and the development docs use Bun 1.4.4 (was 1.4.2).
- Localhost screenshots are captured in process (ScreenCaptureKit, then mss, then cua) and sent as JPEG at model size (at most 1280 px long edge and 1.15 MP): about 35 ms instead of about 400 ms on an M5 Pro. Click and scroll coordinates are pixels in the latest screenshot and are mapped back to screen points on any display scale or origin.

### Fixed

- On the host, clicks, drags and scrolls land where they were sent. cua's input backend (pynput) moves the pointer and then builds the press at the position it reads back, which the window server updates a moment later, so a press away from the pointer could land where the pointer had been: in the bench every first drag of MB-09 pressed at the parked pointer and did nothing, the first Done click after the drags pressed on a list row, and in IR-01 a click on Submit pressed Back, where the previous click had left the pointer. Input now moves the pointer first and, on the host, waits until it reads there (at most 100 ms) before pressing; a drag also waits for its last step before releasing.
- `set_value` on a pop-up said the item was picked as soon as it was pressed, but AppKit takes the item only after the menu's closing flash, so a check right after it still saw the old value (CuaDriverBench IR-01: `expect` found the team pop-up at "Choose a team" about 250 ms before it showed "Research"). The pick now waits for the menu to close and checks that the pop-up shows the item; a menu that stays open is cancelled and the step fails.
- A daemon that cannot start now says how to fix it: a `python.executable` that is not found (`ENOENT`), or that hits the Windows Store app alias (exit `9009`), names the setting and the supported Python 3.12 / 3.13. When `cua` cannot be imported, the warning tells an unsupported interpreter apart from `cua` missing in a supported one and gives that interpreter's own `-m pip install --upgrade cua` command. The daemon reports its Python version in the ready event for this. ([#30](https://github.com/code-yeongyu/pi-cua-integration/issues/30), reported by @stevenahhh)

## [0.2.0] - 2026-09-24

### Changed

- **Breaking**: the peer dependency moved from the deprecated `@mariozechner/pi-coding-agent` to `@earendil-works/pi-coding-agent` (`*`); the `src/pi/` boundary now imports from `@earendil-works/pi-coding-agent`.
- **Breaking**: `engines.node` is now `>=22.19.0` (was `>=20.0.0`), matching the pi runtime. Node 20 is no longer tested.
- **Breaking**: removed the `PI_CUA_ENABLED` opt-in environment variable. The extension now activates whenever Pi loads it; the user's safety boundary is the config-driven `mode` (default `local` = sandboxed). Existing configs continue to work; remove `export PI_CUA_ENABLED=...` lines from your shell init.
- Development and CI moved to Bun 1.4.2 (`bun install --frozen-lockfile`, `bun run check`, `bun run test`, `bun run test:integration`). CI runs on ubuntu-latest and macos-latest with Node 22 and 24, plus an `npm-consumer` job (`npm ci && npm test`) so `package-lock.json` stays valid for npm consumers. The integration tests are now a required CI step instead of `continue-on-error`. The publish workflow verifies with Bun and still publishes with `npm publish --provenance`.
- Dependencies (all devDependencies are now exact pins):
  - `@biomejs/biome` 2.5.5 -> 2.5.14 (config migrated to the 2.5.14 schema, `recommended` -> `preset`)
  - `vitest` ^4.1.8 -> 5.0.1 (major)
  - `@types/node` ^25.9.3 -> 26.6.2 (major)
  - `@typescript/native-preview` ^7.0.0-dev.20260609.1 -> 7.0.0-dev.20260707.2
  - `typescript` ^7.0.2 -> 7.0.2
  - added `@earendil-works/pi-coding-agent` 0.87.1 so tests type-check against the current upstream runtime
  - added `typebox` 1.3.27 (imported directly by the tool schemas; pinned to the version the pi runtime ships instead of relying on hoisting)
  - GitHub Actions: `actions/checkout` v7, `actions/setup-node` v7, `actions/setup-python` v7, `oven-sh/setup-bun` v2
- Docs: README and `docs/CONFIG.md` document the supported Python range (`>=3.12,<3.14`), installing `cua` into the configured interpreter, and Windows `python.executable` setup (#30).

### Fixed

- Daemon no longer crashes on Windows when stdin is a pipe (Proactor/IOCP `WinError 6`): stdin is read in a worker thread and fed to the event loop (#47, thanks @sebastienbaudry; fixes #31). Blank input lines no longer end the request loop, with an integration regression test.
- `start_sandbox` now applies the requested image `kind`/`version` with the dataclass `Image` API of current Cua SDKs, falling back to the legacy builder methods on older SDKs (#48, thanks @sebastienbaudry). Note: the configured default `image.kind` (`"container"`) now actually reaches the SDK.
- Config loader tests build fixture paths with the same `resolve()` call as production, and `.gitattributes` forces LF checkouts, so the suite and Biome pass on Windows clones (#51, thanks @sebastienbaudry).

### Removed

- **Breaking**: `cua_run_task` tool, its dedicated `cua-agent-task` skill, the Python daemon's `handle_run_task` handler, and the `cua_agent.ComputerAgent` import. The main pi agent loop already drives `cua_screenshot` + `cua_click` / `cua_type` / `cua_key` / `cua_scroll` directly; wrapping a separate ComputerAgent sub-agent only burnt context tokens and obscured trajectories. Callers that still want autonomous delegation can invoke `cua do task "..."` from bash — documented in the standalone `cua-skill` (https://github.com/code-yeongyu/cua-skill).
- **Breaking**: `cua_shell` tool and its `cua-shell` skill. On `localhost` mode it was 100% redundant with Pi's built-in `bash` tool, and on `local`/`cloud` modes the same host-shell semantics are accessible by sending shell commands via the sandbox's `target.shell.run` path inside the daemon. The Python daemon still exposes `handle_shell` for that case; only the public extension tool surface was retracted.
- Final tool count: 8 (`cua_sandbox_start/stop/list` + `cua_screenshot/click/type/key/scroll`). The `cua-shell` and `cua-agent-task` skill markdowns are also dropped from `resources_discover`.
- `src/enablement.ts` and its `test/unit/enablement.test.ts` companion. Reflected in `AGENTS.md`, `README.md`, `docs/SECURITY.md`, `docs/SKILLS.md`, `docs/TOOLS.md`, and the `cua-overview` / `cua-cloud-sandbox` skills.

## [0.1.0] - 2026-05-13

### Added

- Initial release. Cua (trycua/cua) integration extension for the pi coding agent.
- Three operating modes, with local as the default:
  - `local` (default) — local Cua sandboxes via Docker (XFCE/KASM), QEMU, or Lume; no API key required.
  - `localhost` — direct host control via Cua's `Localhost` API; no sandbox, host machine controlled directly.
  - `cloud` — Cua cloud sandboxes via `CUA_API_KEY`.
- Skill bundle discovered via `resources_discover`: `cua-overview`, `cua-local-sandbox`, `cua-localhost`, `cua-cloud-sandbox`, `cua-control`, `cua-shell`, `cua-agent-task` markdown skills. (`cua-shell` and `cua-agent-task` later retracted — see Unreleased.)
- Ten tools registered on session start:
  - `cua_sandbox_start`, `cua_sandbox_stop`, `cua_sandbox_list`
  - `cua_screenshot`, `cua_click`, `cua_type`, `cua_key`, `cua_scroll`
  - `cua_shell`, `cua_run_task`
  - (`cua_shell` and `cua_run_task` later retracted — see Unreleased.)
- Persistent Python daemon (`python/daemon.py`) communicates with the extension over JSON-RPC on stdin/stdout. One daemon per Pi session.
- JSONC configuration loader for `.pi/cua.jsonc` and `~/.pi/cua.json` with project/global merge.
- TypeBox runtime schema plus generated JSON Schema (`schema/cua.schema.json`).
- `/cua` slash command with status, mode switch, and active sandbox listing.
- Five-doc reference under `docs/`: `MODES.md`, `TOOLS.md`, `SKILLS.md`, `CONFIG.md`, `SECURITY.md`.
- Vitest unit and integration tests; module-imports smoke test to catch runtime load errors.
- GitHub Actions CI on ubuntu-latest and macos-latest with Node 20 and 22.
