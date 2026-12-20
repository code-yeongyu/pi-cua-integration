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
| `background`          | boolean | `true`  |
| `observeOnStart`      | boolean | `false` |

With `background: true` (the default) the agent works while you keep using the Mac: on a macOS host no input brings an app to the front, and only a hover moves your pointer, for a moment. A click, drag or scroll goes through WindowServer's SkyLight to the window at its point: the window there of the app the request acts in (a batch's `app`, else the latest tree's), even behind another window or on another Space, else the topmost one. Typing goes in at the focused text field of the app input last went to, through accessibility, and keys go to that app once its window is proven to be its key window. A hover borrows your pointer for its call, since apps show hover effects and tooltips only where the real pointer is, and puts it back where you left it once its screenshot is taken, or at once if you move it meanwhile. Input that would land in the app in front (yours) or on something that is not an app window is refused, and so is a drag whose drop point, or a hover whose point, the screen does not show in its app's window, since both land where the screen shows them; nothing of it is sent. Set `background: false` for input that works the way a person's does: a click, hover or drag first brings the app whose window is under the pointer to the front, an accessibility action or a `reorder` batch step the app of the latest tree, and input moves the real pointer.

`observeOnStart` is off by default: with `background: false` reading the start tree brings the named app to the front, so turn it on then only on a desktop nobody is using, such as a test VM. With `observeOnStart` on a macOS host, each user-prompted run starts with the tree `cua_ui_tree` would list: of the one app with a window that the prompt names as a word of its own (`BenchLab` in "BenchLab is already open"), else of the frontmost window. It is read through `cua_ui_tree`'s own path, so a named app comes to the front first when `background` is false, and its ids and revision carry on to later calls. It follows the prompt as a custom message (`cua-ui-tree`, not displayed) when it is read within 400 ms, with at most 150 elements and about 3k tokens; otherwise the run starts without it and the model reads the tree itself. At session start the daemon gets that first read ready (its connection, accessibility and a screenshot), waiting at most 3 s. Set `observeOnStart: false` to read the screen only when the model asks.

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
    // true (default): you keep the front app, and the pointer moves only for a hover, for a moment; input goes to windows in the background.
    "background": true,
    // Start each user-prompted run with the tree of the app the prompt names (macOS host; with background false, brings it to the front).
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
