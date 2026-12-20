import { describe, expect, it } from "vitest";

import { AX_FAKES } from "./ax-fakes.js";
import { runPythonSnippet } from "./python-snippet.js";

const APPS = `${AX_FAKES}
class Host:
	def apps(self):
		return {"LibreOffice": 11, "Copperfield Mail": 12, "Daymark Calendar": 13, "Finder": 14}

def pid(name):
	try:
		return daemon.ax_api.MacAccessibility.pid(Host(), name)
	except daemon.ax_api.AppNotFoundError:
		return None
`;

describe("the app a name means on the macOS host", () => {
	it("#given apps with windows #when a name is looked up #then an exact name, a part of one name, or a longer name that holds one app's name each mean that app, and a name no app fits means none", async () => {
		// given
		const source = `${APPS}
print(json.dumps([pid("daymark calendar"), pid("Mail"), pid("LibreOffice Calc"), pid("Calendar Mail"), pid("Numbers")]))
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual([13, 12, 11, null, null]);
	});
});
