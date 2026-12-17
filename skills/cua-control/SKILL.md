---
name: cua-control
description: |
  How to drive the screen with the cua tools: read the macOS accessibility
  tree with cua_ui_tree, act on named controls with cua_ax_act, run known
  sequences with cua_batch (including reordering a list's rows in one call),
  and the pixel primitives cua_click / cua_type /
  cua_key / cua_scroll / cua_move / cua_drag. Grouping actions so each turn
  does more, key chord syntax, modifier keys, and screenshot-driven targeting.
---

# Cua control primitives

These tools target the active Cua sandbox (or the host in localhost mode).
Take a `cua_screenshot` when you have no current image of the screen; never
guess pixel positions blindly.

## On a macOS host, read the accessibility tree first

In localhost mode on macOS, `cua_ui_tree` lists the window's controls and
text, one line each. It costs far less than a screenshot and is exact about
names and values:

```text
Window "Settings" of BenchLab (pid 412), revision 3: 9 elements.
[e2] AXTextField "Name" ="Ada" @140,105 100x11 [set_value] focused
[e3] AXCheckBox "Remember me" =on @80,125 60x10 [press]
[e4] AXPopUpButton "Priority" ="Low" @85,146 70x12 [press,show_menu]
[e5] AXImage "Info" @204,124 8x8 help="Code: 4F7K"
[e6] AXButton "Apply" @170,166 40x12 [press]
```

- `[e6]` is the id for `cua_ax_act` and `cua_batch`. An element keeps its id
  from one tree to the next.
- `="Ada"` and `=on` are values. `help="..."` is the tooltip: read codes and
  hints there instead of hovering. Icons are listed by their description,
  and unlabelled window buttons by what they are (`"close button"`).
- `@170,166 40x12` is the centre and size in pixels of the latest
  screenshot, for `cua_click` or `cua_drag` when an element has no action.
- `app: "BenchLab"` reads a window that is not in front; later actions use
  the same app. Pass the returned revision as `since` to get only the lines
  that changed: `+` new, `~` changed, `-` gone.
- A table or outline row reads `[e30] AXRow #2 "Q3 roadmap" @128,131 153x16
  [select] selected`: its place from the top, the text of its cells, and its
  centre. Select a row with `cua_ax_act` instead of clicking it. Text with a
  label of its own shows its text as a value: `AXStaticText "Status" ="Done"`.
- An open sheet or dialog is what the app has in focus, so the tree lists
  it (`Sheet of BenchLab`) instead of the window behind it.
- A custom-drawn view is one line with nothing under it, such as an
  `AXGroup` of icons: its parts and their tooltips are not in the tree.
  Take a screenshot and hover them (see `cua_move`).

Act on named controls with `cua_ax_act` instead of clicking pixels:

```jsonc
cua_ax_act({ id: "e2", action: "set_value", value: "Grace" })  // replace the field's text
cua_ax_act({ id: "e4", action: "set_value", value: "High" })   // pick the pop-up item
cua_ax_act({ id: "e3", action: "set_value", value: "off" })    // turn the checkbox off
cua_ax_act({ id: "e6", action: "press" })
cua_ax_act({ id: "e30", action: "select" })                    // select a table row
```

On a row, `focus` and `set_value` act on the row's editable cell.

It never moves the pointer. Like a click, it first brings the app to the
front when another app is there (the result says so), unless
`localhost.background` is set; then it acts on the window in the background
without taking the focus. It answers with the tree's changes, or with all of
a sheet or dialog it opened, with ids for its buttons. Pass
`screenshot: true` when you need to see the screen. An element whose role or
name changed since the tree is refused: read the tree again. `set_value` on a
pop-up waits until its menu has closed and the pop-up shows the item.

## Run a known sequence with cua_batch

When you know the steps, send them in one `cua_batch`. It stops at the first
step that fails and answers with one line per step and the tree's changes:

```jsonc
cua_batch({ steps: [
  { do: "ax_act", id: "e2", action: "set_value", value: "Grace" },
  { do: "ax_act", id: "e4", action: "set_value", value: "High" },
  { do: "ax_act", id: "e6", action: "press" },
  { do: "wait_for", role: "AXSheet" },                   // the dialog Apply opens
  { do: "ax_act", name: "Don't Save", role: "button", action: "press" },
  { do: "wait_for", role: "AXSheet", gone: true },
  { do: "expect", name: "Saved" }
] })
```

- Steps: `click`, `move`, `drag`, `type`, `key`, `scroll` (pixels from the
  latest screenshot); `ax_act` by `id`, or by `name` and `role` for an
  element a step opens; `reorder` a list's rows (below); `wait_for` an
  element (`gone: true` for it to go, `screenChange: true` for the screen to
  change, `timeoutMs` default 3000); `expect` an element (`value` to check
  its value, `gone: true` for none).
- Wait for a dialog before acting in it, and check the outcome with `expect`.
- At most 32 steps. A batch of pixel steps only answers with a screenshot;
  one that uses the tree answers with the tree's changes, and
  `screenshot: true` adds the image.

### Dialogs that come up during a batch

On a macOS host, a sheet or alert that comes up stops the batch before its
next step, unless that step names an element in it (as the `wait_for` above
does). The result says what the dialog asks and lists it with ids, so the
next call answers it with `cua_ax_act`. When you expect one, such as an
access prompt or a "save changes?" sheet on every switch, answer it inside
the batch:

```jsonc
cua_batch({
  onDialog: { press: "Don't Allow" },   // or a list, e.g. ["Save", "OK"]: the first one the dialog offers
  steps: [ /* ... */ ]
})
```

The button is pressed each time such a dialog comes up, and the batch goes
on; the step it followed says `Then answered ...`. Names match in any case,
and straight quotes match the curly ones apps show, so `Don't Allow` names a
button drawn with a curly apostrophe.

## Reorder a list in one batch

To put a list's rows in an order on a macOS host, read the tree once and send
one batch. The `reorder` step drags the rows one at a time, reads the list
after every drop and fails, saying what the list shows, if it will not take
that order, so no screenshot is needed between drags:

```jsonc
cua_ui_tree({ app: "BenchLab" })
// [e2] AXTable "Task list" @200,198 280x148 focused
// [e3] AXRow #1 "Send invites" @198,136 261x24 [select]   ... and the other rows
cua_batch({ steps: [
  { do: "reorder", id: "e2", order: ["Print slides", "Test projector", "Update roster", "Send invites", "Order lunch"] },
  { do: "ax_act", name: "Done", role: "button", action: "press" },
  { do: "expect", name: "Status", value: "Done" }
] })
```

- Give the list's id and the rows' names as the tree shows them; rows left
  out keep their order below the named ones.
- Like an `ax_act`, it brings the list's app to the front first unless
  `localhost.background` is set, and a sheet a drop raises is a dialog like
  any other in a batch: `onDialog` answers it, else the batch stops there.
- The result lists the rows that moved and the status, so you can answer
  without another call.
- When the tree shows no rows (a canvas or a web page), drag with
  `cua_drag`, as below.

## Fall back to pixels

Use screenshots and pixel actions when the tree does not list the control
(custom-drawn views, canvases, games, many web pages), on sandboxes, and on
Linux or Windows hosts, where `cua_ui_tree` reports that accessibility is
unavailable.

## Every action returns its screenshot

`cua_click`, `cua_type`, `cua_key`, `cua_scroll`, `cua_move` and `cua_drag`
wait until the screen settles after the action and return a screenshot in
the same result (`screenshot` defaults to `true`). Look at that image; do not
call `cua_screenshot` after an action. The result text says how many
milliseconds the screen took to settle, says `No visible change` when nothing
on screen changed, or says the screen was still changing after 600 ms (an
animation or a page still loading: call `cua_screenshot` when you need the
final state).

## Group actions on the same screen

Every turn costs seconds. When the next actions do not depend on what the
screen shows in between, send them together in one message:

1. Call the tools in the order they must happen. They run one after
   another, never in parallel.
2. Pass `screenshot: false` on every action except the last; the last one
   returns the screenshot you look at next.
3. Write no text between the tool calls.

```jsonc
// Fill a login form and submit it in one turn instead of five
cua_click({ x: 412, y: 300, screenshot: false })   // username field
cua_type({ text: "ada", screenshot: false })
cua_key({ keys: "Tab", screenshot: false })
cua_type({ text: "correct horse", screenshot: false })
cua_key({ keys: "Return" })                        // returns the screenshot
```

If an action fails, the rest of that message's cua actions are skipped and
their results say so, so nothing is typed into the wrong window. Read the
error, look at the screen, and continue from what it shows.

End a group where you must see the result before choosing the next step:
after opening a menu or dialog you have not seen, after loading a new page,
after anything whose position you cannot predict.

## Prefer the keyboard

A shortcut is cheaper and more reliable than finding a control on screen:
`Tab` / `shift+Tab` between fields, `Return` to submit, `Escape` to close,
`cmd+l` for the address bar, `cmd+t` / `cmd+w` for tabs, `cmd+a` / `cmd+c` /
`cmd+v`, `cmd+space` for Spotlight on macOS. On Linux and Windows use `ctrl`
where macOS uses `cmd`.

## Coordinates

Coordinates are pixels in the latest screenshot (from `cua_screenshot` or
returned by an action), counted from its top-left corner. Screenshots are
scaled to fit the model (at most 1280 px on the long edge and 1.15
megapixels), and the daemon maps each pixel back to the target display,
including Retina/HiDPI and scaled display modes, so pass the pixel you see.
The default sandbox display is 1024x768 (XGA), which already fits and is not
scaled. A coordinate outside the latest screenshot is rejected.

## `cua_click`

```jsonc
cua_click({ x: 320, y: 180 })                          // left click
cua_click({ x: 320, y: 180, button: "right" })         // right click
cua_click({ x: 320, y: 180, clicks: 2 })               // double click
cua_click({ x: 320, y: 180, modifiers: ["shift"] })    // extend a selection
cua_click({ x: 320, y: 180, modifiers: ["cmd"] })      // add to a selection (macOS)
```

Supported buttons: `left`, `right`, `middle`. Modifiers are held for the
whole click: `shift`, `ctrl`, `alt`, `cmd` (Command on macOS, the
Super/Windows key elsewhere). On a macOS host the app whose window is under
the pointer comes to the front first, so the first click is not spent
activating a background window, and the button goes down only once the
pointer is at the point.

## `cua_move`

```jsonc
cua_move({ x: 640, y: 12 })                            // hover a toolbar
```

Moves the pointer without clicking, for anything that only appears on hover:
toolbar actions, tooltips, menus that open on hover. The returned screenshot
shows what the hover revealed.

A tooltip shows about a second after the pointer rests, and only in the app
in front; on a macOS host the pointer tools bring the app under the pointer
to the front first. To read one in a single call, hover and wait for it:

```jsonc
cua_batch({ steps: [
  { do: "move", x: 453, y: 138 },
  { do: "wait_for", screenChange: true, timeoutMs: 3000 }   // returns the screenshot with the tooltip
] })
```

Check the tree first: a tooltip it shows as `help="..."` needs no hover.

## `cua_drag`

```jsonc
cua_drag({ from: { x: 200, y: 140 }, to: { x: 200, y: 420 } })
```

Presses the left button at `from`, moves to `to` in small steps, and releases
there. Use it to move sliders, windows or files, and select text. On a macOS
host, put a list's rows in order with `cua_batch`'s `reorder` step instead.
When you reorder by dragging, drop an item a little inside the top of the row
it should go above, or inside the bottom of the last row to put it at the
end: a drop on the middle of a row puts it above or onto that row, depending
on the app. Check the returned screenshot before the next drag.

## `cua_type`

```jsonc
cua_type({ text: "hello world" })
```

Types one character at a time on the underlying surface. Newlines in the
text are typed as Return.

## `cua_key`

Press a single chord or a sequence of chords:

```jsonc
cua_key({ keys: "Return" })
cua_key({ keys: "ctrl+s" })
cua_key({ keys: "cmd+shift+t" })                       // modifiers held with t
cua_key({ keys: ["cmd+space", "Return"] })             // Spotlight + Enter
```

Common chord names: `Return`, `Escape`, `Tab`, `BackSpace`, `Delete`,
`Up`, `Down`, `Left`, `Right`, `Page_Up`, `Page_Down`, `Home`, `End`,
`F1` .. `F12`, `ctrl+a`, `ctrl+c`, `ctrl+v`, `cmd+s` (macOS), `super+l`
(Linux).

## `cua_scroll`

```jsonc
cua_scroll({ x: 400, y: 300, dy: -5 })                 // scroll down
cua_scroll({ x: 400, y: 300, dy: 5 })                  // scroll up
cua_scroll({ x: 400, y: 300, dx: 3 })                  // scroll right
```

Use `dx` / `dy` wheel deltas. Positive `dx` means right; negative `dy`
means down. `scrollX` / `scrollY` are still accepted aliases.
