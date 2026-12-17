---
name: cua-control
description: |
  Mouse, keyboard, scroll, hover and drag primitives for cua_click / cua_type
  / cua_key / cua_scroll / cua_move / cua_drag. How to group actions so each
  turn does more, key chord syntax, modifier keys, and screenshot-driven
  targeting.
---

# Cua control primitives

These tools target the active Cua sandbox (or the host in localhost mode).
Take a `cua_screenshot` when you have no current image of the screen; never
guess pixel positions blindly.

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
Super/Windows key elsewhere).

## `cua_move`

```jsonc
cua_move({ x: 640, y: 12 })                            // hover a toolbar
```

Moves the pointer without clicking, for anything that only appears on hover:
toolbar actions, tooltips, menus that open on hover. The returned screenshot
shows what the hover revealed.

## `cua_drag`

```jsonc
cua_drag({ from: { x: 200, y: 140 }, to: { x: 200, y: 420 } })
```

Presses the left button at `from`, moves to `to` in small steps, and releases
there. Use it to reorder list items, move sliders, windows or files, and
select text. To reorder a list, drop each item on the position it should
take and check the returned screenshot before the next drag.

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
