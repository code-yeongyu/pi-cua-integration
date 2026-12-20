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

A press goes where the pointer is: a click, scroll or drag first moves the pointer to its point, and on the host in front (`localhost.background` false) waits (at most 100 ms) until the pointer reads there before pressing. cua's input backend presses where it reads the pointer, and that reading trails a move it has just made, so without the wait a press away from the pointer could land where the pointer had been.

Tools that change the target (the input tools, `cua_ax_act`, `cua_batch` and `cua_sandbox_start` / `cua_sandbox_stop`) run sequentially, so the actions of one message happen in the order they were written. `cua_screenshot`, `cua_ui_tree` and `cua_sandbox_list` may run in parallel.

On a macOS host in localhost mode, input stays in the background by default (`localhost.background`): no app comes to the front, and the real pointer moves only for a hover, and back (see `cua_move`). `cua_click`, `cua_drag`, `cua_scroll` and the same `cua_batch` steps, and a `reorder`'s drags, go through WindowServer's SkyLight to the window at their point: the window there of the batch's `app` or the latest tree's app, even behind another window or on another Space, else the topmost one. `cua_type` and `type` steps put the text in at the focused text field of the app input last went to, through accessibility, else send it as key events; `cua_key` and `key` steps go to that app, and key events go out only once its window is proven to be its key window (its focused window and the window of its focused element), made so if need be by the focus and make-key records SkyLight takes, never by activating it. Refused with nothing sent, and the error says why: a hover (`cua_move`, `move` steps) whose point another window covers, or while a mouse button is down; input that would land in the app in front, which is the user's, or on something that is not an app window; a drag whose drop point does not show its app's window on screen, since the window server drops where the screen shows it (a drag moves in 12 steps 16 ms apart); keys whose window cannot be proven key. With `localhost.background` false, a click, hover or drag first brings the app whose window is under the pointer to the front, and `cua_ax_act`, `ax_act` and `reorder` steps the app of the latest `cua_ui_tree`: once per call, only when another app is in front, and only for app windows (menus, the menu bar, the Dock and panels take input as they are). The result says `Brought <app> to the front first.` A press still waits for the pointer, as above, after its app came to the front.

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

Moves the pointer without clicking, for hover effects (toolbars, tooltips, menus that open on hover). A tooltip shows about 1.5 s after the pointer rests; `cua_batch` with a `move` step and then `{ do: "wait_for", screenChange: true, timeoutMs: 3000 }` returns the screenshot that shows it.

On a macOS host in the background (`localhost.background`) a hover borrows the user's pointer for its call, since apps show hover effects and tooltips only where the real pointer is. It first posts the focus and make-key records to the window's process, as key priming does: an app that is not in front shows no tooltip otherwise, and the app in front stays in front. Then it moves the pointer there with an HID mouse-moved event, which neither clicks nor activates anything, and rests until the app shows a new window, such as a tooltip, or for 2 s. The screenshot is taken while the pointer rests; then the pointer goes back to where the user left it, and what the hover showed goes away again. To click something a hover shows, hover and click in one `cua_batch` (`move 120,40; click 300,90`): its steps run while the pointer rests, and it gives the pointer back after its screenshot. The pointer goes back at once, and later input in the call is refused, when the user moves it, another app comes to the front, or a hover has held it for 10 s; the screenshot then gives way to why. A hover is refused, with the pointer left alone, while a mouse button is down or when another window covers its point.

### `cua_drag`

```jsonc
cua_drag({
  from: { x: number, y: number },
  to: { x: number, y: number },
  screenshot?: boolean,
  sandbox?: string
})
```

Presses the left button at `from` once the pointer is there, holds 30 ms, moves to `to` in five steps 10 ms apart, waits until the pointer reads `to`, holds 40 ms so the drop target sees where it rests, and releases there. Targets without separate press, move and release fall back to cua's one-call `mouse.drag`. On the macOS host, `cua_batch`'s `reorder` step puts a list's rows in order in one call.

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

With `localhost.observeOnStart` on, a run on macOS starts with this tree already attached after the prompt, read for the app the prompt names (`localhost.observeOnStart`, see [CONFIG.md](CONFIG.md#localhost)); the model calls `cua_ui_tree` when that tree is missing or stale. While `cua_batch` is active, a `<cua_tools>` section also goes after the system prompt, a custom `--system-prompt` included: one `cua_batch` script per screen, no text between calls, finish in the last batch with `expect` checks and `done <final reply>` (a final word the instructions ask for, such as `DONE`, goes there), and on the macOS host an `ondialog <answer>` line in the batch before a prompt, permission request or unsaved-changes question the task mentions.

```jsonc
cua_ui_tree({
  app?: string,       // read this app's window (brought to the front first with localhost.background false); later actions use it too
  query?: string,     // only elements whose role, name, value or tooltip contain this (any case)
  since?: number,     // a revision from an earlier result: list only what changed since
  maxNodes?: number,  // elements to read, 1-2000, default 250
  sandbox?: string
})
```

Reads the focused window of the frontmost app, or of `app`, and any open menus of that app, breadth first in batched messages, within 250 elements, 60 children per container, 40 levels and 3 s. With `localhost.background` false, a named app that is not in front is brought to the front first, the way input brings it (the result starts `Brought <app> to the front first.`): an app whose window is not active may show less of it, as WebKit fills in a web view only once its window is active. When the read right after that looks unfinished (fewer than 10 elements, or a named group or web area with nothing in it), the window is read once more 250 ms later. The walk heads for the keyboard focus first: in the table, outline or list that holds it, the rows on screen are read before the rest of the window, and rows scrolled out of view are not read. Each control or text gets one line:

```text
Window "Settings" of BenchLab (pid 412), revision 3: 9 elements.
[e2] AXTextField "Name" ="Ada" @140,105 100x11 [set_value] focused
[e4] AXPopUpButton "Priority" ="Low" @85,146 70x12 [press,show_menu]
[e5] AXImage "Info" @204,124 8x8 help="Code: 4F7K"
[e6] AXButton "Apply" @170,166 40x12 [press] disabled
```

- `[e6]`: the element's id. It stays the same from one tree to the next: while the element is listed, after a sheet hid it for a while, and when its app rebuilt it in place, as a save or a list put in a new order can (same app and window, same role, and the same developer identifier, else the same title or description of its own and place under the window; a row or a text has none of its own, so the first row stays `e3`). Only an element seen for the first time gets a new id.
- Role and name (title, description, linked label, text, placeholder, or developer identifier), then the value of fields, pop-ups (`="Low"`), checkboxes and radio buttons (`=on`, `=off`, `=mixed`) and sliders. Secure text fields never show their value.
- `@x,y wxh`: the element's centre and size in pixels of the latest screenshot (one is taken first when there is none), usable with `cua_click`; `offscreen` when the screenshot does not show it.
- `[press,set_value,show_menu,select]`: the actions `cua_ax_act` is likely to apply; `help="..."`: the tooltip; `focused`, `selected`, `disabled`: state.
- A table or outline row reads `[e30] AXRow #2 "Banana" @640,412 280x24 [select] selected`: its place from the top (`#1` first), the first text of each of its cells joined by ` | `, its centre and size. Cell text that only repeats the row gets no line of its own.
- Text with a label of its own shows its text as its value: `[e8] AXStaticText "Status" ="Done"`.

Controls, text, named groups and toolbars, icons with a description or tooltip, lists, sheets, popovers and menus get lines; unnamed containers and bare icons do not. A button or field without a label is named by its subrole's description (`AXButton "close button"`). When the app's focused window is a sheet or dialog, that is what the tree lists, headed `Sheet of <app>` or `Dialog "<title>" of <app>`. Each result carries a revision that stays the same while nothing changes. With `since`, only the lines that changed come back: `+` new, `~` changed, `-` gone.

### `cua_ax_act`

```jsonc
cua_ax_act({
  id: string,                                      // from the latest cua_ui_tree, e.g. "e12"
  action?: "press" | "set" | "pick" | "set_value" | "focus" | "menu" | "show_menu" | "select",
  value?: string,                                  // the value to set
  screenshot?: boolean,                            // default false
  done?: boolean | string,                         // this action finishes the task (see cua_batch)
  sandbox?: string
})
```

`action` defaults to `press`, or to `set_value` when `value` is given; `set` and `pick` are `set_value`, `menu` is `show_menu`.

The element must still have the role and name it was listed with; otherwise the call fails and nothing is done. An id the latest tree does not list (a window's element while a sheet was in front), or whose element can no longer be read, names the element of the focused window now that it was listed as, or the one the app rebuilt in its place; when there is none, the call fails. `set_value` works by role: a text field is focused and takes the text; a pop-up or menu button opens its menu and presses the item with that title (exact, else the one title containing it; the menu is cancelled when none matches); a checkbox or radio button is pressed only when it is not in that state (`on` / `off`); a slider or stepper takes a number. A pop-up's pick waits, at most 1 s, until its menu has closed and fails when the pop-up does not show the item, cancelling a menu that stayed open: AppKit takes the item only after the menu's closing flash. `select` makes a table or outline row the selected one, as a click would (the list's `AXSelectedRows`, else the row's `AXSelected`); when the app keeps its selection, often to show a dialog first, the result says so. On a row, `focus` and `set_value` act on the row's first editable cell. No action moves the pointer or types. Unless `localhost.background` is set, the app is brought to the front first; with it, the actions work on windows in the background without taking the focus.

The result says what was done, then the tree's changes since the latest tree once it holds still (read 60 ms after the action and every 100 ms, at most 600 ms). `screenshot: true` adds a settled screenshot. A call is a one-step `cua_batch`.

### `cua_batch`

```jsonc
cua_batch({
  script: "set e6 9; pick e8 Medium; press e2; expect e3 = Ada; done Saved",   // the steps as text, or:
  steps: [                                         // 1 to 64 JSON steps, run in order
    { do: "click", x, y, button?, clicks?, modifiers? },
    { do: "move", x, y },
    { do: "drag", from: { x, y }, to: { x, y } },
    { do: "type", text },
    { do: "key", keys },
    { do: "scroll", x, y, dx?, dy? },
    { do: "ax_act", id? | name? + role?, action?, value? },
    { do: "reorder", id? | name? + role?, order: ["row name", ...] },   // drag a list's rows into this order
    { do: "wait_for", id? | name? + role?, value?, gone?, timeoutMs? },  // an element appears (or goes)
    { do: "wait_for", screenChange: true, timeoutMs? },          // the screen changes after the last action
    { do: "expect", id? | name? + role?, value?, gone? }
  ],
  app?: string,         // the app accessibility steps read; default: the latest cua_ui_tree's
  screenshot?: boolean,
  onDialog?: { press: string | string[] },  // macOS host: the button that answers a sheet or alert
  done?: boolean | string,                  // this batch finishes the task: true or the one-line answer
  sandbox?: string
})
```

Give the steps as `script` or as `steps`, not both. A script has one step per line or per `;`, each the same step as its JSON form:

| Script | JSON step |
|---|---|
| `press e2`, `set e6 9` (`pick e6 9`), `focus e4`, `menu e5`, `select e30` | `ax_act` with `action` `press`, `set_value`, `focus`, `show_menu`, `select` |
| `reorder e2 Print slides, Send invites` | `reorder` with `order` |
| `wait "Saved"`, `wait e9 gone`, `wait e3 = Done 5s` (a quoted value before a timeout), `wait screen 2s` | `wait_for`; `5s` or `2500ms` is `timeoutMs` |
| `expect e3 = Ada`, `expect "Error" gone` | `expect` |
| `click 120,340 right x2 cmd+shift`, `move 50,50`, `drag 10,10 200,200`, `scroll 400,300 -5` or `scroll 400,300 3,0` | `click`, `move`, `drag`, `scroll` (`dy`, or `dx,dy`) |
| `type hello world`, `key cmd+s`, `key Tab Return` | `type`, `key` (one chord, or several) |
| `app BenchLab`, `shot`, `ondialog Save, "Don't Save"`, `done Saved the form` | the options `app`, `screenshot: true`, `onDialog`, `done`; not steps, except an `app` line after a step, which makes the steps after it act in that app (in front, it comes to the front) |

An element is an id (`e12`), a name in quotes (`"Don't Save"`), or a role and a name (`button "OK"`, the role in lower case or starting with `AX`); waits and checks also take a role alone (`wait sheet`). A value runs to the end of its step unless it is quoted (`"..."` or `'...'`, with `\n`, `\t`, `\"` and `\\` escapes), which also keeps a `;` or a line break in it. An option is given once, in the script or as a parameter. A script with a mistake is refused before anything runs, naming the step: an unknown step, a name without quotes, a missing value or point, a timeout over 15 s, a name whose quote is not closed, more than 64 steps. A quote that nothing closes before a space, a comma, a paren or the step's end is text, so `type '11:00` types the apostrophe.

Every step is parsed before the first one runs, so a coordinate outside the latest screenshot, a malformed key chord or more than 64 steps change nothing. A check or wait by id looks in the window as it is now for the element that id names, or the one rebuilt in its place: `expect e3 = Ada` passes when that element shows `Ada`, its value or, for a row, button or text, which hold none, its name (`expect e3 = Print slides` checks the first row after a reorder); `wait e9 gone` passes once the element itself has left the window. An id no tree listed fails the step, and a wait for an id that is not in the window keeps looking until its timeout.

`reorder` puts the rows of a table, outline or list (named by its id, or by a row in it) in the order of `order`, which names rows as `cua_ui_tree` shows them; rows not named keep their order below the named ones. With `localhost.background` false it brings the list's app to the front unless it is there; in the background its drags go through SkyLight to the list's window. It drags one row at a time, planned from the order the list shows at that moment: the rows of a longest run already in order stay, and the first other row goes right below the row it should follow, released an eighth of a row inside the top of the row below that gap (inside the bottom of the last row for the end). After each drop it reads the list every 40 ms until the order changes (at most 1 s) and two reads agree (at most 0.5 s more). A drag that changes nothing is tried once more at a slower pace before the step fails; it also fails after twice as many drags as named rows, or when a row it needs is scrolled out of view. The step's detail says how many drags it took and what the list reads. The call may last 4 s longer per named row. The batch stops at the first step that fails, whose wait runs out (`timeoutMs`, default 3000, at most 15000) or whose `expect` misses, and answers with one line per step that ran. Element steps name elements as `cua_ui_tree` lists them: `name` is contained in the name (any case), `role` with or without `AX`, `value` exactly as shown (the name of a row, button or text); `ax_act` by name must match one element (an exact name wins).

On the macOS host, after each step that acts on the app (every input but `move` and `scroll`, every `ax_act` and `reorder`) the batch gives the app 60 ms to show a dialog, then looks at its focused window, and it looks again on every poll of a `wait_for`. A sheet or dialog that was not open before is planned for when the next step names an element in it (`ax_act` or `reorder` by name, `wait_for` or `expect` of an element). Otherwise `onDialog` presses the first of its names that the dialog offers as a button (exact name, else the one name containing it; any case, straight quotes matching curly ones), waits up to 2 s for the dialog to close and goes on, noting `answered ...` on the step; it answers at most 8 dialogs per batch. Without a rule or a matching button, the batch stops: the next step reports `Not run: a sheet "<what it asks>" with the buttons ... came up after step N; answer it first in the next batch.`, and a `wait_for` that was polling reports the dialog as its failure. The result's first line then names the `ondialog` line that answers such a dialog in the batch before it appears: only `ondialog Don't Allow` for a macOS permission request ("Don't Allow" with "Allow" or "OK"), which still stops a batch that names no answer, so access is never granted unasked; one line per button for any other dialog. `onDialog` also answers a dialog already open when the batch starts, before its first step (noted `First answered ...`), unless that step names an element in it; a dialog open at the start that it does not answer does not stop the batch.

The end is observed once: with `screenshot` (default true when no step uses the accessibility tree) a screenshot settled after the last action; on the macOS host, when a step uses the tree, a tree was read before, or a dialog stopped the batch, the tree's changes since the latest tree, or all of the sheet or dialog in focus at the end, with ids. A failed step does not throw: the result reports it, and the rest of the message's actions are skipped as after any failed action. Each step that ran gets one line: what a passed step did (or the step itself when it says nothing), and the failed step with its reason.

With `done`, a batch (or a `cua_ax_act`) that finishes the task ends the run: when every step passed and no dialog is left open after the last one, the result reads as the final reply, its text first and led by the answer itself (`DONE` for `done DONE`, `Done.` for `done: true`), and carries pi's `terminate`, so the agent stops after this tool call without asking the model again; the result stands as the final reply. When a step fails or a dialog is left open, the result says `Not done` and why, and the run goes on.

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
- A `cua_batch` script that does not parse, a call with both `script` and `steps` or neither, and an option given both in the script and as a parameter: nothing runs.

Pi surfaces tool errors to the agent as `isError: true` tool results, so the model can recover.

A screenshot that fails after an action does not fail the action: the result says the action ran and why no screenshot came back.
