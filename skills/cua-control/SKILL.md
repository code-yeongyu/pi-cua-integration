---
name: cua-control
description: |
  How to drive the screen with the cua tools in few, short turns: read the
  macOS accessibility tree with cua_ui_tree, then send everything you can
  name as one cua_batch script (set e6 9; press e2; expect e3 = Ada;
  done Saved), which ends the run when its checks pass. Also the pixel
  primitives cua_click / cua_type / cua_key / cua_scroll / cua_move /
  cua_drag, key chord syntax, modifier keys, and screenshot-driven targeting.
---

# Cua control primitives

These tools target the active Cua sandbox (or the host in localhost mode).
Take a `cua_screenshot` when you have no current image of the screen; never
guess pixel positions blindly.

## Work in few, short turns

Every turn costs about two seconds, and every word you write adds to it.

- Send everything you can already name on one screen as one `cua_batch`
  script.
- Write no text between tool calls.
- Finish the task inside the batch that makes the final submit: end it with
  `wait screen; done DONE` (or `done <final reply>`) when you cannot know
  what confirms it, else with `expect` checks and `done`. When every step
  passes and the end looks finished, the run ends there with that answer as
  the reply. If you reply yourself instead, reply with only the final word
  the instructions ask for, such as DONE, and nothing else (one short line
  when they ask for none).

## On a macOS host, read the accessibility tree first

In localhost mode on macOS, `cua_ui_tree` lists the window's controls and
text, one line each. It costs far less than a screenshot and is exact about
names and values. A run usually starts with it already attached after the
task ("The screen as this task starts"): act on its ids, and call
`cua_ui_tree` only when it is missing or stale.

```text
Window "Settings" of BenchLab (pid 412), revision 3: 9 elements.
[e2] AXTextField "Name" ="Ada" @140,105 100x11 [set_value] focused
[e3] AXCheckBox "Remember me" =on @80,125 60x10 [press]
[e4] AXPopUpButton "Priority" ="Low" @85,146 70x12 [press,show_menu]
[e5] AXImage "Info" @204,124 8x8 help="Code: 4F7K"
[e6] AXButton "Apply" @170,166 40x12 [press]
```

- `[e6]` is the id for `cua_batch` and `cua_ax_act`. An element keeps its id
  from one tree to the next, also after a sheet hid it and when the app
  rebuilt it, so keep using your ids after answering a sheet or saving. A
  row keeps its id by its place: `expect e3 = Print slides` checks the first
  row after a reorder.
- `="Ada"` and `=on` are values. `help="..."` is the tooltip: read codes and
  hints there instead of hovering. Icons are listed by their description,
  and unlabelled window buttons by what they are (`"close button"`).
- `@170,166 40x12` is the centre and size in pixels of the latest
  screenshot, for a `click` when an element has no action.
- `app: "BenchLab"` reads that app's window and brings the app to the front
  first (unless `localhost.background` is set), so a window that was not
  active shows all it has; later actions use the same app. Pass the
  returned revision as `since` to get only the lines that changed: `+` new,
  `~` changed, `-` gone.
- A table or outline row reads `[e30] AXRow #2 "Q3 roadmap" @128,131 153x16
  [select] selected`: its place from the top, the text of its cells, and its
  centre. Text with a label of its own shows its text as a value:
  `AXStaticText "Status" ="Done"`.
- An open sheet or dialog is what the app has in focus, so the tree lists
  it (`Sheet of BenchLab`) instead of the window behind it.
- A custom-drawn view is one line with nothing under it, such as an
  `AXGroup` of icons: its parts and their tooltips are not in the tree.
  Take a screenshot and hover them (see `cua_move`).

## Act with one cua_batch script

Write the steps one per line or separated by `;`. The batch runs them in
order, stops at the first that fails or whose check misses, and answers
with one line per step and what changed in the tree:

```jsonc
cua_batch({ script: "set e2 Grace; pick e4 High; set e3 off; press e6; expect \"Saved\"; done Saved Grace's settings" })
```

| Step | What it does |
|---|---|
| `set e2 Grace` | Set a field's text, pick a pop-up or menu item by title (`pick e4 High` is the same), turn a checkbox `on` or `off`, give a slider a number; on a row, its editable cell |
| `press e6` | Press a button, checkbox, radio button or menu item |
| `select e30` | Select a table or outline row, as a click would |
| `focus e2`, `menu e5` | Give it the keyboard focus; open its context menu |
| `reorder e2 Print slides, Send invites` | Drag a list's rows into this order (below) |
| `wait "Saved"`, `wait e9 gone`, `wait e3 = Done`, `wait sheet 5s` | Wait for an element, for it to go, for a value (default 3s, at most 15s) |
| `wait screen` | Wait for the screen to change after the last action |
| `wait 1s`, `wait 500ms` | Wait at most that long for the screen to settle; name what you wait for instead when you can (`wait "Saved"`) |
| `expect e3 = Ada`, `expect "Error" gone` | Check what an element shows (a field's value; a row's, button's or text's name), or that nothing matches |
| `click 120,340`, `click 120,340 right x2 cmd` | Pixel steps in the latest screenshot; a click may add `right` or `middle`, `x2` or `x3`, and keys to hold |
| `move 50,50`, `drag 10,10 200,200`, `scroll 400,300 -5` | Hover, drag, scroll (`dy`, negative is down, or `dx,dy`) |
| `move 50,50 1.5s` | Hover and rest there that long before the next step, as a tooltip needs |
| `type hello world`, `key cmd+s`, `key Tab Return` | Type text; press one chord or several |

- Name an element by its id (`e12`), by its name in quotes
  (`"Don't Save"`, contained, any case), or by a role and a name
  (`button "OK"`; roles are lower case or start with `AX`). A role alone
  works for waits and checks: `wait sheet gone`.
- A value runs to the end of its step. Quote it (`"..."` or `'...'`) to keep
  a `;` or a line break in it, or to add `gone` or a timeout after it:
  `wait e3 = "Done" 5s`.
- Options are lines that are not steps: `app BenchLab` (the app to read),
  `shot` (a screenshot at the end), `ondialog Save` (below) and `done`.
- At most 32 steps. A script with a mistake is refused before anything
  runs, and the error names the step.
- A batch that uses the tree answers with the tree's changes; add `shot`
  only when you must see the screen. A batch of pixel steps answers with a
  screenshot.

`cua_ax_act({ id: "e6" })` presses one element (`value` sets it, `action`
picks another action); a one-step script is just as short.

## Finish the task with done

End the batch that makes the final submit with `done`. When you cannot
know what will confirm it, wait for the screen to change and end there:

```text
set e3 Lucas Moreau; set e5 lucas@example.com; pick e20 Operations; press e24
wait screen
done DONE
```

When you know what the screen should show, check it instead:
`press e24; expect "Status" = Submitted; done Submitted the form for Lucas Moreau`.

When every step passes and the end looks finished, the run ends with the
answer as the reply, without another turn: when the instructions ask for a
final word such as DONE, write `done DONE` and send nothing after it. The
end does not look finished, and the task goes on with the result saying why,
when a step fails, a dialog is left open, buttons came up that no step names
(a cookie banner over the form, a confirmation to press), or 35% or more of
the window changed after the last action (a new page). Give the value the
task asked for in the answer. `cua_click` and `cua_ax_act` take `done` too.

## Dialogs that come up during a batch

On a macOS host, a sheet or alert that comes up stops the batch before its
next step, unless that step names an element in it (`wait sheet`, a
`press "Don't Save"`). The result's first line names the `ondialog` line
that answers it, and the result lists the dialog with ids: answer it first
in your next batch and go on there. If the task mentions a prompt,
permission request, or unsaved-changes question (an access prompt, a
"save changes?" sheet on every switch), add the answer to the batch before
it appears:

```text
ondialog Don't Allow
```

or several names, `ondialog Save, OK`: the first one the dialog offers is
pressed each time such a dialog comes up, and the step it followed says
`Then answered ...`. A dialog already open when the batch starts is
answered first, unless the first step names an element in it. Names match
in any case, and straight quotes match the curly ones apps show.

## Reorder a list in one batch

To put a list's rows in an order on a macOS host, read the tree once and
send one batch. The `reorder` step drags the rows one at a time, reads the
list after every drop and fails, saying what the list shows, if it will not
take that order, so no screenshot is needed between drags:

```text
reorder e2 Print slides, Test projector, Update roster, Send invites, Order lunch
press button "Done"
expect "Status" = Done
done Reordered the list
```

- Give the list's id and the rows' names as the tree shows them; rows left
  out keep their order below the named ones. Quote a name with a comma.
- Like a press, it brings the list's app to the front first unless
  `localhost.background` is set, and a sheet a drop raises is a dialog like
  any other: `ondialog` answers it, else the batch stops there.
- When the tree shows no rows (a canvas or a web page), drag with pixels.

## Fall back to pixels

Use screenshots and pixel steps when the tree does not list the control
(custom-drawn views, canvases, games, many web pages), on sandboxes, and on
Linux or Windows hosts, where `cua_ui_tree` reports that accessibility is
unavailable. Pixel steps batch the same way:

```text
click 412,300; type ada; key Tab; type correct horse; key Return
```

To read a tooltip, hover and rest in one call: `move 453,138 1.5s; shot`
returns the screenshot taken after the pointer rested there, which shows it. A tooltip shows about a second
after the pointer rests, and only in the app in front. Check the tree first:
a tooltip it shows as `help="..."` needs no hover.

## Every action returns its screenshot

`cua_click`, `cua_type`, `cua_key`, `cua_scroll`, `cua_move` and `cua_drag`
wait until the screen settles after the action and return a screenshot in
the same result (`screenshot` defaults to `true`). Look at that image; do not
call `cua_screenshot` after an action. The result text says how many
milliseconds the screen took to settle, says `No visible change` when nothing
on screen changed, or says the screen was still changing after 600 ms (an
animation or a page still loading: call `cua_screenshot` when you need the
final state).

If one of several actions in a message fails, the rest of that message's
cua actions are skipped and their results say so, so nothing is typed into
the wrong window. Read the error, look at the screen, and continue from what
it shows. Prefer one `cua_batch` to several tool calls: it costs one call
and stops at the first failure the same way.

End a batch where you must see the result before choosing the next step:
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
shows what the hover revealed. On a macOS host the pointer tools bring the
app under the pointer to the front first.

## `cua_drag`

```jsonc
cua_drag({ from: { x: 200, y: 140 }, to: { x: 200, y: 420 } })
```

Presses the left button at `from`, moves to `to` in small steps, and releases
there. Use it to move sliders, windows or files, and select text. On a macOS
host, put a list's rows in order with the `reorder` step instead. When you
reorder by dragging, drop an item a little inside the top of the row it
should go above, or inside the bottom of the last row to put it at the end:
a drop on the middle of a row puts it above or onto that row, depending on
the app. Check the returned screenshot before the next drag.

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
