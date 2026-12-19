import { describe, expect, it } from "vitest";

import { runPythonSnippet } from "./python-snippet.js";

/**
 * The window server of a macOS 26 desktop the way CGWindowListCopyWindowInfo lists it, front to back: the menu bar,
 * Notification Center's and the Dock's transparent host windows the size of the 1920x1080 display, a banner of
 * Notification Center's own, then TextEdit over BenchLab.
 */
const DESKTOP = `
import importlib.util, json, os, sys, types
path = os.path.join(os.path.dirname(os.environ["PI_CUA_DAEMON_PATH"]), "screen_windows.py")
spec = importlib.util.spec_from_file_location("screen_windows", path)
screen_windows = importlib.util.module_from_spec(spec)
sys.modules["screen_windows"] = screen_windows
spec.loader.exec_module(screen_windows)

def info(pid, owner, layer, x, y, width, height, number):
	return {"kCGWindowOwnerPID": pid, "kCGWindowOwnerName": owner, "kCGWindowLayer": layer, "kCGWindowAlpha": 1.0,
		"kCGWindowNumber": number, "kCGWindowBounds": {"X": x, "Y": y, "Width": width, "Height": height}}

windows = [
	info(90, "Window Server", 24, 0, 0, 1920, 30, 1),
	info(91, "Notification Center", 21, 0, 0, 1920, 1080, 2),
	info(92, "Dock", 20, 0, 0, 1920, 1080, 3),
	info(91, "Notification Center", 21, 1540, 40, 360, 80, 4),
	info(41, "TextEdit", 0, 400, 300, 600, 400, 5),
	info(42, "BenchLab", 0, 100, 50, 1200, 900, 6),
]
bounds = types.SimpleNamespace(origin=types.SimpleNamespace(x=0.0, y=0.0), size=types.SimpleNamespace(width=1920.0, height=1080.0))
quartz = types.SimpleNamespace(
	kCGWindowListOptionOnScreenOnly=1, kCGWindowListOptionAll=0, kCGWindowListExcludeDesktopElements=16, kCGNullWindowID=0,
	CGWindowListCopyWindowInfo=lambda option, window: windows,
	CGGetActiveDisplayList=lambda most, ids, count: (0, [1], 1),
	CGDisplayBounds=lambda display: bounds,
)

def owners(x, y):
	return [each.owner for each in screen_windows.at(quartz, x, y)]
`;

describe("the windows at a point on the macOS host", () => {
	it("#given Notification Center's and the Dock's display-sized host windows above every app #when the windows at a point are listed #then those hosts are left out, while the menu bar, a banner and app windows still count", async () => {
		// given
		const source = `${DESKTOP}
print(json.dumps({"app": owners(600, 500), "only_benchlab": owners(150, 100), "menu_bar": owners(600, 10), "banner": owners(1600, 60)}))
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual({
			app: ["TextEdit", "BenchLab"],
			only_benchlab: ["BenchLab"],
			menu_bar: ["Window Server"],
			banner: ["Notification Center"],
		});
	});
});
