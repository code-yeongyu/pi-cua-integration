import type { Point } from "../cua/client.js";
import { CuaScriptError } from "../cua/errors.js";

/** A quote opens a quoted value only at the start or after one of these, so the one in Don't is text. */
const OPENERS = " \t\r\n;=,(";
/**
 * A quote closes it only before one of these or the end, so `type '11:00; key Tab; type '12:00` types a leading
 * apostrophe twice rather than reading one value across steps; a quote with no such close is text.
 */
const CLOSERS = " \t\r\n;,)";
const ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", '"': '"', "'": "'", "\\": "\\" };
const POINT = /^\(?\s*(-?\d+)(?:\s*,\s*|\s+)(-?\d+)\s*\)?(?=\s|$)/;
const DURATION = /^(\d+(?:\.\d+)?)(ms|s)(?=\s|$)/i;

/** Where the quote opened at `open` closes, or -1 when nothing closes it (then the quote is text). */
function closingQuote(text: string, open: number): number {
	const quote = text[open];
	for (let at = open + 1; at < text.length; at++) {
		const char = text[at];
		if (char === "\\") {
			at++;
		} else if (char === quote && CLOSERS.includes(text[at + 1] ?? " ")) {
			return at;
		}
	}
	return -1;
}

/** One step's text, and whether a ";" (not a line break) ended the text before it. */
export interface Piece {
	readonly text: string;
	readonly afterSemicolon: boolean;
}

/** A script's steps: split at line breaks and at ";" outside quotes, trimmed, blank ones dropped. */
export function splitSteps(source: string): Piece[] {
	const parts: Piece[] = [];
	let start = 0;
	let afterSemicolon = false;
	for (let at = 0; at < source.length; at++) {
		const char = source[at] ?? "";
		if ((char === '"' || char === "'") && OPENERS.includes(source[at - 1] ?? " ")) {
			const close = closingQuote(source, at);
			at = close < 0 ? at : close;
		} else if (char === ";" || char === "\n") {
			parts.push({ text: source.slice(start, at).trim(), afterSemicolon });
			afterSemicolon = char === ";";
			start = at + 1;
		}
	}
	parts.push({ text: source.slice(start).trim(), afterSemicolon });
	return parts.filter((part) => part.text !== "");
}

/** Reads one step left to right; every error names the step and says that nothing ran. */
export class Scanner {
	readonly #text: string;
	readonly #where: string;
	#at = 0;

	constructor(text: string, where: string) {
		this.#text = text;
		this.#where = where;
	}

	error(message: string): CuaScriptError {
		return new CuaScriptError(`${this.#where}: ${message} Nothing was run.`);
	}

	atEnd(): boolean {
		this.#skip();
		return this.#at >= this.#text.length;
	}

	/** The parsed result once nothing is left of the step. */
	end<T>(parsed: T): T {
		if (!this.atEnd()) {
			throw this.error(`${JSON.stringify(this.#text.slice(this.#at))} is unexpected at its end.`);
		}
		return parsed;
	}

	/** A run of characters up to white space or one of the stops. */
	token(stops = ""): string {
		this.#skip();
		const start = this.#at;
		while (this.#at < this.#text.length && !/\s/.test(this.#char()) && !stops.includes(this.#char())) {
			this.#at++;
		}
		return this.#text.slice(start, this.#at);
	}

	/** Whether this word, in any case, comes next; it is read when it does. */
	keyword(word: string): boolean {
		this.#skip();
		const end = this.#at + word.length;
		if (this.#text.slice(this.#at, end).toLowerCase() !== word || /\S/.test(this.#text[end] ?? " ")) {
			return false;
		}
		this.#at = end;
		return true;
	}

	take(char: string): boolean {
		this.#skip();
		if (this.#char() !== char) {
			return false;
		}
		this.#at++;
		return true;
	}

	/** A "double" or 'single' quoted string, if one comes next; \n, \t, \r, \", \' and \\ are escapes. */
	quoted(): string | undefined {
		this.#skip();
		const quote = this.#char();
		const close = quote === '"' || quote === "'" ? closingQuote(this.#text, this.#at) : -1;
		if (close < 0) {
			return undefined;
		}
		let value = "";
		for (let at = this.#at + 1; at < close; at++) {
			const char = this.#text[at] ?? "";
			const next = this.#text[at + 1] ?? "";
			const escaped = char === "\\" && Object.hasOwn(ESCAPES, next) ? ESCAPES[next] : undefined;
			value += escaped ?? char;
			at += escaped === undefined ? 0 : 1;
		}
		this.#at = close + 1;
		return value;
	}

	/** A value: a quoted string, or else the rest of the step. */
	value(missing: string): string {
		const quoted = this.quoted();
		if (quoted !== undefined) {
			return quoted;
		}
		const rest = this.#text.slice(this.#at).trim();
		if (rest === "") {
			throw this.error(missing);
		}
		this.#at = this.#text.length;
		return rest;
	}

	/** Names up to the end of the step, separated by commas, each quoted or bare. */
	list(missing: string, most: number): string[] {
		const items: string[] = [];
		while (!this.atEnd()) {
			const item = this.quoted() ?? this.#until(",");
			if (item === "") {
				throw this.error("a name in its list is empty.");
			}
			items.push(item);
			if (!this.atEnd() && !this.take(",")) {
				throw this.error(`a comma should follow ${JSON.stringify(item)}.`);
			}
		}
		if (items.length === 0 || items.length > most) {
			throw this.error(items.length === 0 ? missing : `it names ${items.length}; at most ${most}.`);
		}
		return items;
	}

	point(verb: string): Point {
		const point = this.maybePoint();
		if (point === undefined) {
			throw this.error(`${verb} needs a point x,y in pixels of the latest screenshot, such as 120,340.`);
		}
		return point;
	}

	maybePoint(): Point | undefined {
		this.#skip();
		const match = POINT.exec(this.#text.slice(this.#at));
		if (match === null) {
			return undefined;
		}
		this.#at += match[0].length;
		return { x: Number(match[1]), y: Number(match[2]) };
	}

	/** A time such as 1.5s or 500ms, in whole milliseconds, if one comes next; it is read when it does. */
	maybeDuration(): number | undefined {
		this.#skip();
		const match = DURATION.exec(this.#text.slice(this.#at));
		if (match === null) {
			return undefined;
		}
		this.#at += match[0].length;
		return Math.round(Number(match[1]) * (match[2]?.toLowerCase() === "s" ? 1000 : 1));
	}

	#until(stop: string): string {
		const start = this.#at;
		while (this.#at < this.#text.length && this.#char() !== stop) {
			this.#at++;
		}
		return this.#text.slice(start, this.#at).trim();
	}

	#skip(): void {
		while (/\s/.test(this.#char())) {
			this.#at++;
		}
	}

	#char(): string {
		return this.#text[this.#at] ?? "";
	}
}
