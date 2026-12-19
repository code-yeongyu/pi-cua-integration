# Configuration

Configuration lives in JSONC files. The extension reads both and merges project over global key-by-key at the top level.

## File locations

| File                  | Scope    | Format |
|-----------------------|----------|--------|
| `.pi/cua.jsonc`       | project  | JSONC  |
| `~/.pi/cua.json`      | global   | JSON   |

Both are optional. When neither exists the defaults apply (local mode, Linux XFCE container).

## Top-level schema

| Key         | Type                                          | Default     |
|-------------|-----------------------------------------------|-------------|
| `mode`      | `"local" \| "localhost" \| "cloud"`           | `"local"`   |
| `local`     | object                                        | `{}` (defaults) |
| `localhost` | object                                        | `{}` (defaults) |
| `cloud`     | object                                        | `{}` (defaults) |
| `python`    | object                                        | `{}` (defaults) |
| `telemetry` | object                                        | `{ enabled: false }` |

## `local`

| Key             | Type                                          | Default        |
|-----------------|-----------------------------------------------|----------------|
| `runtime`       | `"auto" \| "docker" \| "qemu" \| "lume" \| "tart"` | `"auto"`  |
| `image.os`      | `"linux" \| "macos" \| "windows" \| "android"` | `"linux"`     |
| `image.version` | string                                        | unset          |
| `image.kind`    | `"vm" \| "container"`                         | `"container"`  |
| `ephemeral`     | boolean                                       | `true`         |

## `localhost`

| Key                   | Type    | Default |
|-----------------------|---------|---------|
| `confirmDestructive`  | boolean | `true`  |
| `background`          | boolean | `false` |
| `observeOnStart`      | boolean | `false` |

With `background: false`, a click, hover or drag first brings the app whose window is under the pointer to the front, and an accessibility action or a `reorder` batch step the app of the latest tree, as a person's first click would. Set `background: true` while you keep using the Mac yourself: then nothing is brought to the front, and accessibility actions work on windows in the background without taking the focus.

`observeOnStart` is off by default: reading the start tree brings the named app to the front (unless `background` is set), so turn it on only on a desktop nobody is using, such as a test VM. With `observeOnStart` on a macOS host, each run starts with the tree `cua_ui_tree` would list: of the one app with a window that the prompt names as a word of its own (`BenchLab` in "BenchLab is already open"), else of the frontmost window. It is read through `cua_ui_tree`'s own path, so a named app comes to the front first unless `background` is set, and its ids and revision carry on to later calls. It follows the prompt as a custom message (`cua-ui-tree`, not displayed) when it is read within 400 ms, with at most 150 elements and about 3k tokens; otherwise the run starts without it and the model reads the tree itself. When the tree lists fewer than 12 elements, which leaves out unnamed icons and toolbars that show only on hover, a screenshot of the screen taken within 1 s follows it in the same message, and later pixel steps use its coordinates. As the extension loads, the daemon for the directory pi runs in starts and gets that first read ready (its connection, accessibility and a screenshot) while pi itself starts; session start waits for what is left, at most 3 s. Set `observeOnStart: false` to read the screen only when the model asks.

## `cloud`

| Key            | Type                                          | Default        |
|----------------|-----------------------------------------------|----------------|
| `apiKeyEnv`    | string                                        | `"CUA_API_KEY"` |
| `image.os`     | `"linux" \| "macos" \| "windows" \| "android"` | `"linux"`     |
| `image.version`| string                                        | unset          |
| `region`       | string                                        | unset          |

## `python`

| Key                   | Type    | Default     |
|-----------------------|---------|-------------|
| `executable`          | string  | `"python3"` |
| `startupTimeoutMs`    | integer | `30000`     |
| `requestTimeoutMs`    | integer | `60000`     |

`executable` is the interpreter the extension spawns for `python/daemon.py`; install the pinned cua stack into exactly this interpreter (`<executable> -m pip install -r <package dir>/python/requirements.txt`; the session warning and `/cua` print the command with the absolute path). Do not use `pip install --upgrade cua`: `cua-sandbox` dropped `Localhost` in 0.9.1, so the daemon reports the newer cua as incompatible. The stack requires Python `>=3.12,<3.14`:

- Python 3.14 is outside the supported range.
- On Python 3.11, pip resolves the historical `cua==0.1.0`, whose import surface does not match the daemon's `import cua`; the session then reports that the Cua package is not installed.
- On Windows, `python3` is often unavailable or resolves to the Microsoft Store alias (child exit code `9009`). Set an absolute path, for example `"executable": "C:/Path/To/Python313/python.exe"`, in `~/.pi/cua.json`.

## `telemetry`

| Key       | Type    | Default |
|-----------|---------|---------|
| `enabled` | boolean | `false` |

When `false`, the extension exports `CUA_TELEMETRY_ENABLED=false` to the Python daemon so Cua does not phone home.

## Merge semantics

For each top-level key, project overrides global by **replacing** the corresponding object (with sub-keys also merged shallowly). Unknown top-level keys are rejected with an error - the loader will throw at session start to avoid silent misconfiguration.

## Annotated example

```jsonc
{
  // Pick a mode. Local is default; explicit value shown here.
  "mode": "local",

  "local": {
    // 'auto' lets Cua decide based on image.os and image.kind.
    "runtime": "auto",
    "image": {
      "os": "linux",
      "version": "24.04",
      "kind": "container"
    },
    "ephemeral": true
  },

  "localhost": {
    "confirmDestructive": true,
    // true: the user keeps the front app; nothing is brought forward before input.
    "background": false,
    // Start each run with the tree of the app the prompt names (macOS host; brings that app to the front).
    "observeOnStart": false
  },

  "cloud": {
    "apiKeyEnv": "CUA_API_KEY",
    "region": "north-america",
    "image": { "os": "linux" }
  },

  "python": {
    "executable": "python3.12",
    "startupTimeoutMs": 30000,
    "requestTimeoutMs": 90000
  },

  "telemetry": { "enabled": false }
}
```

## JSON Schema

The schema lives at [schema/cua.schema.json](../schema/cua.schema.json) and is hand-maintained via `scripts/generate-schema.mjs`. Reference it from `.pi/cua.jsonc` for IDE validation:

```jsonc
{
  "$schema": "https://raw.githubusercontent.com/code-yeongyu/pi-cua-integration/main/schema/cua.schema.json",
  "mode": "local"
}
```
