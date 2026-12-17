# Tools

All ten tools become available after a successful session start. Schemas are TypeBox shapes consumed by `pi.registerTool`.

## Lifecycle tools

### `cua_sandbox_start`

```jsonc
cua_sandbox_start({
  name?: string,         // optional, Cua generates one if omitted
  os?: "linux" | "macos" | "windows" | "android",
  version?: string,
  kind?: "vm" | "container",
  runtime?: "auto" | "docker" | "qemu" | "lume" | "tart"
})
```

Disabled in `localhost` mode. The returned name is also the manager's default sandbox; subsequent control calls without `sandbox` target it.

### `cua_sandbox_stop`

```jsonc
cua_sandbox_stop({ name: string })
```

### `cua_sandbox_list`

```jsonc
cua_sandbox_list({})
```

Returns a text summary of active sandboxes tracked by this session.

## Control tools

All control tools accept an optional `sandbox` field. Omit it to use the default sandbox (local/cloud) or the host (localhost mode).

The input tools (`cua_click`, `cua_move`, `cua_drag`, `cua_type`, `cua_key`, `cua_scroll`) also accept `screenshot` (default `true`). With it, the daemon looks at the screen right before the action and again from 60 ms after it, every 100 ms, until the change holds still (at most 600 ms), and returns that screenshot as an image block in the same result. The text block names the settle time, says `No visible change` when nothing on screen changed, or says the screen was still changing at the cap. Pass `screenshot: false` on every action of a group except the last.

Tools that change the target (the input tools plus `cua_sandbox_start` / `cua_sandbox_stop`) run sequentially, so the actions of one message happen in the order they were written. `cua_screenshot` and `cua_sandbox_list` may run in parallel.

### `cua_screenshot`

```jsonc
cua_screenshot({ sandbox?: string })
```

Returns an image content block (JPEG on localhost, scaled to at most 1280 px on the long edge and 1.15 MP) plus a text block reporting dimensions. Click and scroll coordinates are pixels in this image; the daemon maps them back to screen points.

### `cua_click`

```jsonc
cua_click({
  x: number,
  y: number,
  button?: "left" | "right" | "middle",
  clicks?: number,
  modifiers?: ("shift" | "ctrl" | "alt" | "cmd")[],  // held for the whole click
  screenshot?: boolean,
  sandbox?: string
})
```

`cmd` is Command on macOS and the Super/Windows key elsewhere.

### `cua_move`

```jsonc
cua_move({ x: number, y: number, screenshot?: boolean, sandbox?: string })
```

Moves the pointer without clicking, for hover effects (toolbars, tooltips, menus that open on hover).

### `cua_drag`

```jsonc
cua_drag({
  from: { x: number, y: number },
  to: { x: number, y: number },
  screenshot?: boolean,
  sandbox?: string
})
```

Presses the left button at `from`, moves to `to` in ten steps with short pauses so apps see a real drag, and releases there. Targets without separate press, move and release fall back to cua's one-call `mouse.drag`.

### `cua_type`

```jsonc
cua_type({ text: string, screenshot?: boolean, sandbox?: string })
```

### `cua_key`

```jsonc
cua_key({
  keys: string | string[],   // single chord or sequence, e.g. "cmd+shift+t"
  screenshot?: boolean,
  sandbox?: string
})
```

### `cua_scroll`

```jsonc
cua_scroll({
  x: number,
  y: number,
  dx?: number,
  dy?: number,
  scrollX?: number,
  scrollY?: number,
  screenshot?: boolean,
  sandbox?: string
})
```

`dx` / `dy` are preferred wheel deltas. `scrollX` / `scrollY` remain accepted aliases. Positive `dx` scrolls right; negative `dy` scrolls down.

## Delegation

ComputerAgent / `cua_run_task` is no longer registered. The main pi agent loop drives `cua_screenshot` and the input tools directly; if you need autonomous multi-step delegation, the global `cua-skill` documents the bash-level `cua do task "..."` invocation against the cua CLI.

## Error handling

Tools raise (`throw`) on:

- Missing or unknown sandbox name
- Localhost-mode usage of sandbox lifecycle tools
- Daemon process exit
- Cua import failures (when invoking tools that need Cua)
- A target action after an earlier one in the same message failed: the rest of that message's target-changing tools are not run, so a failed click cannot leave a following `cua_type` typing into another window. The next turn starts clean.

Pi surfaces tool errors to the agent as `isError: true` tool results, so the model can recover.

A screenshot that fails after an action does not fail the action: the result says the action ran and why no screenshot came back.
