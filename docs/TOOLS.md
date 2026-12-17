# Tools

All thirteen tools become available after a successful session start. Schemas are TypeBox shapes consumed by `pi.registerTool`.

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

Tools that change the target (the input tools, `cua_ax_act`, `cua_batch` and `cua_sandbox_start` / `cua_sandbox_stop`) run sequentially, so the actions of one message happen in the order they were written. `cua_screenshot`, `cua_ui_tree` and `cua_sandbox_list` may run in parallel.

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

## Accessibility and batch tools

`cua_ui_tree` and `cua_ax_act` read and act on the macOS host's windows through accessibility (localhost mode, Accessibility permission). On sandboxes and other hosts they fail with JSON-RPC code `-32004`, "not supported on this target". `cua_batch` runs pixel steps on any target and accessibility steps on the macOS host.

### `cua_ui_tree`

```jsonc
cua_ui_tree({
  app?: string,       // read this app's window instead of the frontmost one; later actions use it too
  query?: string,     // only elements whose role, name, value or tooltip contain this (any case)
  since?: number,     // a revision from an earlier result: list only what changed since
  maxNodes?: number,  // elements to read, 1-2000, default 250
  sandbox?: string
})
```

Reads the focused window of the frontmost app (or of `app`, without bringing it to the front) and any open menus of that app, breadth first in batched messages, within 250 elements, 60 children per container, 40 levels and 3 s. Each control or text gets one line:

```text
Window "Settings" of BenchLab (pid 412), revision 3: 9 elements.
[e2] AXTextField "Name" ="Ada" @140,105 100x11 [set_value] focused
[e4] AXPopUpButton "Priority" ="Low" @85,146 70x12 [press,show_menu]
[e5] AXImage "Info" @204,124 8x8 help="Code: 4F7K"
[e6] AXButton "Apply" @170,166 40x12 [press] disabled
```

- `[e6]`: the element's id; it stays the same from one tree to the next while the element is listed, and is never reused.
- Role and name (title, description, linked label, text, placeholder, or developer identifier), then the value of fields, pop-ups (`="Low"`), checkboxes and radio buttons (`=on`, `=off`, `=mixed`) and sliders. Secure text fields never show their value.
- `@x,y wxh`: the element's centre and size in pixels of the latest screenshot (one is taken first when there is none), usable with `cua_click`; `offscreen` when the screenshot does not show it.
- `[press,set_value,show_menu]`: the actions `cua_ax_act` is likely to apply; `help="..."`: the tooltip; `focused`, `selected`, `disabled`: state.

Controls, text, named groups and toolbars, lists, sheets, popovers and menus get lines; unnamed containers do not. Each result carries a revision that stays the same while nothing changes. With `since`, only the lines that changed come back: `+` new, `~` changed, `-` gone.

### `cua_ax_act`

```jsonc
cua_ax_act({
  id: string,                                      // from the latest cua_ui_tree, e.g. "e12"
  action: "press" | "set_value" | "focus" | "show_menu",
  value?: string,                                  // for set_value
  screenshot?: boolean,                            // default false
  sandbox?: string
})
```

The element must still have the role and name it was listed with; otherwise the call fails and nothing is done. `set_value` works by role: a text field is focused and takes the text; a pop-up or menu button opens its menu and presses the item with that title (exact, else the one title containing it; the menu is cancelled when none matches); a checkbox or radio button is pressed only when it is not in that state (`on` / `off`); a slider or stepper takes a number. No action moves the pointer or types, so they work on windows in the background.

The result says what was done, then the tree's changes since the latest tree once it holds still (read 60 ms after the action and every 100 ms, at most 600 ms). `screenshot: true` adds a settled screenshot. A call is a one-step `cua_batch`.

### `cua_batch`

```jsonc
cua_batch({
  steps: [                                         // 1 to 32, run in order
    { do: "click", x, y, button?, clicks?, modifiers? },
    { do: "move", x, y },
    { do: "drag", from: { x, y }, to: { x, y } },
    { do: "type", text },
    { do: "key", keys },
    { do: "scroll", x, y, dx?, dy? },
    { do: "ax_act", id? | name? + role?, action, value? },
    { do: "wait_for", name?, role?, value?, gone?, timeoutMs? },  // an element appears (or goes)
    { do: "wait_for", screenChange: true, timeoutMs? },          // the screen changes after the last action
    { do: "expect", name?, role?, value?, gone? }
  ],
  app?: string,         // the app accessibility steps read; default: the latest cua_ui_tree's
  screenshot?: boolean,
  sandbox?: string
})
```

Every step is parsed before the first one runs, so a coordinate outside the latest screenshot, a malformed key chord or more than 32 steps change nothing. The batch stops at the first step that fails, whose wait runs out (`timeoutMs`, default 3000, at most 15000) or whose `expect` misses, and answers with one line per step that ran. Element steps name elements as `cua_ui_tree` lists them: `name` is contained in the name (any case), `role` with or without `AX`, `value` exactly as shown; `ax_act` by name must match one element (an exact name wins).

The end is observed once: with `screenshot` (default true when no step uses the accessibility tree) a screenshot settled after the last action; on the macOS host, when a step uses the tree or a tree was read before, the tree's changes since the latest tree. A failed step does not throw: the result reports it, and the rest of the message's actions are skipped as after any failed action.

## Delegation

ComputerAgent / `cua_run_task` is no longer registered. The main pi agent loop drives `cua_screenshot` and the input tools directly; if you need autonomous multi-step delegation, the global `cua-skill` documents the bash-level `cua do task "..."` invocation against the cua CLI.

## Error handling

Tools raise (`throw`) on:

- Missing or unknown sandbox name
- Localhost-mode usage of sandbox lifecycle tools
- Daemon process exit
- Cua import failures (when invoking tools that need Cua)
- A target action after an earlier one in the same message failed: the rest of that message's target-changing tools are not run, so a failed click cannot leave a following `cua_type` typing into another window. The next turn starts clean.
- `cua_ui_tree` or `cua_ax_act` on a sandbox or a host without macOS accessibility (code `-32004`), and a `cua_ax_act` whose element changed since the tree.

Pi surfaces tool errors to the agent as `isError: true` tool results, so the model can recover.

A screenshot that fails after an action does not fail the action: the result says the action ran and why no screenshot came back.
