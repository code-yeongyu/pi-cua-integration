import { describe, expect, it } from "vitest";

import { FORM } from "./ax-fakes.js";
import { runPythonSnippet } from "./python-snippet.js";

/**
 * FORM in BenchLab behind another app (pid 7), its window (7001) at (100, 50) on screen and on top there, its tree
 * read, and the user's pointer at (900, 700). Pixel (60, 40) is the point (121, 81); pixel (70, 50) is (141, 101), at
 * (41, 51) inside the window. Each look at the screen is logged with where the pointer is then.
 */
const HOVER = `${FORM}
background = {"target_kind": "localhost"}
ax.front = 7
ax.under = daemon.ax_api.ScreenWindow(42, "BenchLab", 0, (100.0, 50.0, 1200.0, 900.0), 7001)
field.attributes["AXWindow"] = window
test_daemon = host_daemon(ax)
run(test_daemon.handle_ui_tree({**background, "app": "BenchLab"}))
pointer = test_daemon.pointer
loans = daemon.host_background.pointer_loan
HOVER_STEP = {"do": "move", "x": 60, "y": 40}
CLICK_STEP = {"do": "click", "x": 70, "y": 50}

def later(seconds, change):
	pointer.schedule.append((pointer.now() + seconds, change))

def user_moves_pointer():
	pointer.at = (300.0, 300.0)

def logged(looker):
	def make(key, target, kind):
		look = looker(key, target, kind)

		async def noted():
			events.append(["look", [round(value) for value in pointer.at]])
			return await look()

		return noted

	return make

test_daemon._looker = logged(test_daemon._looker)

def sent():
	return [event for event in events if event[0] != "look"]

def looked_from():
	return sorted({tuple(event[1]) for event in events if event[0] == "look"})
`;

const PRIMED = ["sky prime", 42, 7001, false];
const RESTING = ["pointer", [121, 81]];
const BACK_HOME = ["pointer", [900, 700]];

describe("a hover on the macOS host in the background", () => {
	it("#given BenchLab's window on top at the point #when cua_move hovers there #then its process is told it is focused, the pointer rests there through the settled screenshot, and then it goes back to where the user left it", async () => {
		// given
		const source = `${HOVER}
moved = run(test_daemon.handle_move({**background, "x": 60, "y": 40, "screenshot": True}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({"first": events[:3], "lent": sorted({tuple(e[1]) for e in events[3:-1]}), "between": sorted({e[0] for e in events[3:-1]}), "last": events[-1], "answer": sorted(moved)}))
`);
		// then
		expect(result).toEqual({
			first: [["look", [900, 700]], PRIMED, RESTING],
			lent: [[121, 81]],
			between: ["look"],
			last: BACK_HOME,
			answer: ["ok", "screenshot"],
		});
	});

	it("#given the window server places each posted move a few reads late #when two hovers come in a row #then the second starts from where the user left the pointer, not from the first hover's point", async () => {
		// given
		const source = `${HOVER}
pointer.lag = 3
for _ in range(2):
	run(test_daemon.handle_move({**background, "x": 60, "y": 40, "screenshot": False}))
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps({"sent": sent(), "at": list(pointer.at)}))\n`);
		// then
		expect(result).toEqual({
			sent: [PRIMED, RESTING, BACK_HOME, PRIMED, RESTING, BACK_HOME],
			at: [900, 700],
		});
	});

	it("#given BenchLab shows a tooltip window 1.5 s into the rest #when cua_move hovers #then the rest ends once it shows instead of running its full length", async () => {
		// given
		const source = `${HOVER}
started = pointer.now()
later(1.5, lambda: pointer.shown.setdefault(42, set()).add(9100))
run(test_daemon.handle_move({**background, "x": 60, "y": 40, "screenshot": False}))
`;
		// when
		const result = await runPythonSnippet(`${source}
rested = pointer.now() - started
print(json.dumps({"until_tooltip": rested >= 1.5, "full_rest": rested >= loans.REST_S, "events": events}))
`);
		// then
		expect(result).toEqual({ until_tooltip: true, full_rest: false, events: [PRIMED, RESTING, BACK_HOME] });
	});

	it.each([
		{
			case: "another app's window covers the point",
			setup: 'ax.above = [daemon.ax_api.ScreenWindow(99, "Discord", 0, (110.0, 70.0, 400.0, 400.0), 9001)]',
			says: "The point is under Discord's window",
		},
		{ case: "a mouse button is down", setup: "pointer.down = True", says: "A mouse button is down" },
	])(
		"#given $case #when a hover is asked for #then it is refused before the pointer moves or anything is sent",
		async ({ setup, says }) => {
			// given
			const source = `${HOVER}
${setup}
moved = run(test_daemon.handle_move({**background, "x": 60, "y": 40, "screenshot": False}))
`;
			// when
			const result = await runPythonSnippet(
				`${source}print(json.dumps([moved.get("raised"), moved.get("message"), events]))\n`,
			);
			// then
			expect(result).toEqual(["BackgroundRefusal", expect.stringContaining(says), []]);
		},
	);

	it("#given a batch that hovers and then clicks what the hover shows #when it runs #then the click goes while the pointer rests at the hover point, and the pointer goes back after the batch's screenshot", async () => {
		// given
		const source = `${HOVER}
batch = run(test_daemon.handle_batch({**background, "steps": [HOVER_STEP, CLICK_STEP]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({"sent": sent(), "looked_from": looked_from(), "steps": [step["ok"] for step in batch["steps"]], "screenshot": "screenshot" in batch}))
`);
		// then
		expect(result).toEqual({
			sent: [PRIMED, RESTING, ["sky click", 7001, [41, 51], "left", 1, 0], BACK_HOME],
			looked_from: [[121, 81]],
			steps: [true, true],
			screenshot: true,
		});
	});

	it.each([
		{ case: "the user moves the pointer", change: "user_moves_pointer", says: "The user moved the pointer" },
		{
			case: "another app comes to the front",
			change: "lambda: setattr(ax, 'front', 99)",
			says: "Another app came to the front",
		},
	])(
		"#given $case 0.5 s into the rest #when a batch hovers and then clicks #then the pointer goes back at once, the hover step fails saying why, and the click is not sent",
		async ({ change, says }) => {
			// given
			const source = `${HOVER}
later(0.5, ${change})
batch = run(test_daemon.handle_batch({**background, "screenshot": False, "steps": [HOVER_STEP, CLICK_STEP]}))
`;
			// when
			const result = await runPythonSnippet(`${source}
print(json.dumps({"steps": [[step["ok"], step.get("error", "")] for step in batch["steps"]], "sent": sent()}))
`);
			// then
			expect(result).toEqual({
				steps: [[false, expect.stringContaining(says)]],
				sent: [PRIMED, RESTING, BACK_HOME],
			});
		},
	);

	it("#given the user moves the pointer after the hover rested #when the batch's next click comes #then the click is refused unsent, the pointer has gone back, and why replaces the batch's screenshot", async () => {
		// given
		const source = `${HOVER}
moves_on_look = test_daemon._looker

def user_moves_then_look(key, target, kind):
	look = moves_on_look(key, target, kind)

	async def moved_first():
		user_moves_pointer()
		return await look()

	return moved_first

test_daemon._looker = user_moves_then_look
batch = run(test_daemon.handle_batch({**background, "steps": [HOVER_STEP, CLICK_STEP]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({"steps": [[step["ok"], step.get("error", "")] for step in batch["steps"]], "sent": sent(), "screenshot": "screenshot" in batch, "why": batch.get("screenshot_error", "")}))
`);
		// then
		const moved = expect.stringContaining("The user moved the pointer");
		expect(result).toEqual({
			steps: [
				[true, ""],
				[false, moved],
			],
			sent: [PRIMED, RESTING, BACK_HOME],
			screenshot: false,
			why: moved,
		});
	});

	it("#given the user moves the pointer while cua_move's screenshot settles #when the move answers #then the pointer has gone back and why replaces the screenshot", async () => {
		// given
		const source = `${HOVER}
later(loans.REST_S + 0.3, user_moves_pointer)
moved = run(test_daemon.handle_move({**background, "x": 60, "y": 40, "screenshot": True}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({"answer": sorted(moved), "why": moved.get("screenshot_error", ""), "sent": sent()}))
`);
		// then
		expect(result).toEqual({
			answer: ["ok", "screenshot_error"],
			why: expect.stringContaining("The user moved the pointer"),
			sent: [PRIMED, RESTING, BACK_HOME],
		});
	});

	it("#given a hover that has held the pointer longer than a hover may #when the next input checks the loan #then the pointer goes back and the input is refused, saying how long a hover keeps it", async () => {
		// given
		const source = `${HOVER}
loan = loans.PointerLoan(pointer, watch=False)
loan.lend(42, (121.0, 81.0))
pointer.sleep(loans.LEND_CAP_S)
try:
	loan.check()
	refused = None
except daemon.host_input.BackgroundRefusal as error:
	refused = str(error)
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps({"refused": refused, "events": events}))\n`);
		// then
		expect(result).toEqual({
			refused: expect.stringContaining("A hover keeps the pointer at most 10 s"),
			events: [RESTING, BACK_HOME],
		});
	});
});
