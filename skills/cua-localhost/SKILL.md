---
name: cua-localhost
description: |
  Drive the user's host machine directly through Cua, with no sandbox. Maps
  to Cua's Localhost API. Higher risk - the agent can click, type, and run
  shell commands on the real desktop. Use only when the user explicitly opts
  in and read the safety section first. Triggers - "control my computer",
  "click here", "use my real Chrome", "no sandbox", "내 컴퓨터 자동화".
---

# Localhost (unsandboxed)

When `mode: "localhost"` is set in `.pi/cua.jsonc`, Cua connects to your
host machine directly. There is no sandbox: every click, keystroke, scroll,
and shell command happens on the real OS.

## Activation

```jsonc
// .pi/cua.jsonc
{
  "mode": "localhost",
  "localhost": {
    "confirmDestructive": true,
    "background": true,  // false: input may bring its app to the front and move the pointer
    "observeOnStart": false // true: each run starts with the tree of the app the prompt names
  }
}
```

## Tools that work in this mode

`cua_screenshot`, `cua_click`, `cua_move`, `cua_drag`, `cua_type`,
`cua_key`, `cua_scroll`, `cua_batch`, and on macOS `cua_ui_tree` and
`cua_ax_act` - all without a `sandbox` argument. The accessibility tools read
and act on any app's window through macOS accessibility, also windows that
are not in front, without moving the pointer; they need the Accessibility
permission below and pyobjc's ApplicationServices, which cua's macOS input
stack (pynput) already installs.

By default (`"background": true`) the agent works while you keep using the
Mac: nothing is brought to the front, and your pointer moves only for a
hover, for a moment. A
click, drag or scroll goes through WindowServer's SkyLight to the window at
its point (the latest tree's app's window there, even behind another window
or on another Space), typing goes in at the focused text field of the app
input last went to, and keys go to that app once its window is proven key.
A hover borrows your pointer, since apps show hover effects only for the
real pointer, and puts it back where you left it once its screenshot is
taken, or at once if you move it; input aimed at the app in front, which is
yours, is refused.
With `"background": false` a click, hover or drag first brings the app
whose window is under the pointer to the front, and an accessibility action
or a list reorder the app of the latest tree, once per call and only when
another app is there; the result says `Brought <app> to the front first.`
A click, drag or scroll then also waits until the pointer has reached its
point before the button goes down. The actions of
one message run in order and stop at the first failure, so a click that
missed cannot send the text typed after it to another window on your
desktop. For host shell execution use Pi's built-in
`bash` tool. ComputerAgent-style autonomous delegation is no longer
shipped here - the main pi agent loop drives the cua surface directly,
and bash-level `cua do task ...` invocations are documented in the
global `cua-skill` for callers that explicitly want sub-agent
delegation.

`cua_sandbox_start`, `cua_sandbox_stop`, `cua_sandbox_list` are disabled.

## Screenshots

`cua_screenshot` captures the main display (the one with the menu bar on
macOS) and returns a JPEG sized for the model. Windows on other displays
are not visible to the agent; move them to the main display first.
Capture is fastest with `pyobjc-framework-ScreenCaptureKit` (macOS 14+),
then `mss`; both come with `python/requirements.txt`. Without either,
cua's own, slower screenshot is used.

## Required permissions

### macOS
- **Accessibility** - System Settings > Privacy & Security > Accessibility
  > add your terminal / Pi binary
- **Screen Recording** - same panel, Screen Recording
- **Automation** - approve when prompted, or add manually for the apps you
  want to drive

### Linux
- X11 desktop (Wayland is NOT supported by Cua's localhost mode)
- `cua-auto` controls input through pynput; screenshots come from `mss` when it is installed, else from cua-auto's own screen backend

### Windows
- Localhost mode is best-effort on Windows; prefer local QEMU VM instead.

## Safety guardrails

1. **Confirm destructive shell.** With `confirmDestructive: true` (default)
   the extension prompts before running shell commands containing patterns
   like `rm -rf`, `dd`, or `curl ... | sh`.
2. **Never type secrets.** Do not paste API keys or passwords; the model can
   see what you type.
3. **Prefer sandbox mode** for anything that opens unknown URLs or runs
   untrusted code.
4. **Stop immediately** if a screenshot shows unexpected content - the agent
   may have been redirected.

## When to choose localhost

- Driving your real browser/IDE because the workflow needs your real
  cookies/sessions.
- Cross-window automation that does not fit in a sandbox.
- Lightweight scripting where spinning up a VM is overkill.

For anything else, prefer `local` sandbox mode.
