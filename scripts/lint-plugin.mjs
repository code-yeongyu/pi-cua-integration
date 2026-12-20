// TypeScript checks from the former recommended preset without a native Bun equivalent.
// Bun supplies the ESTree nodes and scope manager; no second parser or lint process.
function check(selector, message, invalid) {
	return {
		create(context) {
			return {
				[selector](node) {
					if (invalid(node, context.sourceCode)) context.report({ node, message });
				},
			};
		},
	};
}

function inStaticMember(node) {
	for (let parent = node.parent; parent; parent = parent.parent) {
		if (parent.type === "StaticBlock") return true;
		if (parent.type === "PropertyDefinition" || parent.type === "MethodDefinition") return parent.static;
		if (
			parent.type === "FunctionDeclaration" ||
			(parent.type === "FunctionExpression" && parent.parent.type !== "MethodDefinition")
		)
			return false;
	}
	return false;
}

function isFinalContinue(node) {
	let current = node;
	while (current.parent) {
		const parent = current.parent;
		if (parent.type === "BlockStatement") {
			if (parent.body.at(-1) !== current) return false;
		} else if (parent.type !== "IfStatement") {
			return (
				/^(For(In|Of)?|DoWhile|While)Statement$/.test(parent.type) &&
				(!node.label || node.label.name === parent.parent.label?.name)
			);
		}
		current = parent;
	}
	return false;
}

function caseMismatch(call, literal) {
	if (call.type !== "CallExpression" || call.callee.type !== "MemberExpression" || typeof literal.value !== "string")
		return false;
	const method = call.callee.property.name;
	const value = literal.value;
	if (method === "toLowerCase" || method === "toLocaleLowerCase") return value !== value.toLowerCase();
	if (method === "toUpperCase" || method === "toLocaleUpperCase") return value !== value.toUpperCase();
	return false;
}

function dynamicNamespace(node, source) {
	if (!node.computed || node.object.type !== "Identifier") return false;
	for (let scope = source.getScope(node); scope; scope = scope.upper) {
		const binding = scope.set.get(node.object.name);
		if (binding) return binding.defs.some((def) => def.node.type === "ImportNamespaceSpecifier");
	}
	return false;
}

function copiesAccumulator(node) {
	if (node.callee.object?.name !== "Object" || node.callee.property.name !== "assign") return false;
	for (let fn = node.parent; fn; fn = fn.parent) {
		if (!fn.type.includes("Function")) continue;
		const call = fn.parent;
		if (call.type !== "CallExpression" || call.arguments[0] !== fn) return false;
		const acc = fn.params[0];
		return (
			["reduce", "reduceRight"].includes(call.callee.property?.name) &&
			acc?.type === "Identifier" &&
			node.arguments.slice(1).some((arg) => arg.name === acc.name)
		);
	}
	return false;
}

// Restrict only language built-ins, not ordinary shadowing or browser/test globals.
const restrictedNames = new Set([
	"Array",
	"ArrayBuffer",
	"BigInt",
	"Boolean",
	"Date",
	"Error",
	"EvalError",
	"Function",
	"JSON",
	"Map",
	"Math",
	"Number",
	"Object",
	"Promise",
	"Proxy",
	"RangeError",
	"ReferenceError",
	"Reflect",
	"RegExp",
	"Set",
	"String",
	"Symbol",
	"SyntaxError",
	"TypeError",
	"URIError",
	"WeakMap",
	"WeakSet",
	"WeakRef",
	"globalThis",
	"Intl",
]);

function shadowsBuiltin(node, source) {
	if (!restrictedNames.has(node.name)) return false;
	const scope = source.getScope(node);
	const binding = scope.set.get(node.name) ?? scope.upper?.set.get(node.name);
	return binding?.identifiers.includes(node);
}

// Bun's no-empty-character-class handles [] but not [^]. Respect escapes and
// nested Unicode set expressions rather than matching the literal's source text.
function emptyNegatedClass({ regex }) {
	if (!regex) return false;
	let depth = 0;
	for (let i = 0; i < regex.pattern.length; i++) {
		const char = regex.pattern[i];
		if (char === "\\") {
			i++;
		} else if (char === "[" && (!depth || regex.flags.includes("v"))) {
			if (regex.pattern.startsWith("[^]", i)) return true;
			depth++;
		} else if (char === "]" && depth) {
			depth--;
		}
	}
	return false;
}

function voidReturn(node) {
	if (!node.argument) return false;
	for (let parent = node.parent; parent; parent = parent.parent) {
		if (parent.type.includes("Function")) return parent.returnType?.typeAnnotation.type === "TSVoidKeyword";
	}
	return false;
}

function flatMapIdentity({ callee, arguments: args }) {
	if (callee.type !== "MemberExpression" || callee.property.name !== "flatMap") return false;
	const callback = args[0];
	if (!callback?.params || callback.params[0]?.type !== "Identifier" || callback.async || callback.generator)
		return false;
	let result = callback.body;
	if (result.type === "BlockStatement" && result.body.length === 1 && result.body[0].type === "ReturnStatement")
		result = result.body[0].argument;
	return result?.type === "Identifier" && result.name === callback.params[0].name;
}

export default {
	meta: { name: "project" },
	rules: {
		"no-shadow-builtins": check("Identifier", "Do not shadow a language built-in.", shadowsBuiltin),
		"no-copy-accumulator": check(
			"CallExpression",
			"Do not copy the accumulator on each iteration.",
			copiesAccumulator,
		),
		"no-adjacent-regex-spaces": check(
			"Literal",
			"Use an explicit quantifier for consecutive spaces.",
			({ regex }) => regex && regex.pattern.includes("  "),
		),
		"no-super-without-base": check(
			"CallExpression[callee.type='Super']",
			"Only call super() in a derived class.",
			(node) => {
				for (let parent = node.parent; parent; parent = parent.parent) {
					if (parent.type === "ClassBody") return !parent.parent.superClass;
				}
				return true;
			},
		),
		"use-array-literals": check(
			"NewExpression, CallExpression",
			"Use an array literal instead of a typed Array constructor.",
			({ callee, typeArguments, arguments: args }) => callee.name === "Array" && typeArguments && args.length !== 1,
		),
		"no-empty-negated-class": check("Literal", "Use an explicit character class instead of [^].", emptyNegatedClass),
		"no-implicit-any-let": check(
			"VariableDeclarator",
			"Provide an initializer or a type annotation.",
			({ id, init, parent }) =>
				!init && !id.typeAnnotation && !["ForInStatement", "ForOfStatement"].includes(parent.parent.type),
		),
		"no-assign-in-expressions": check(
			"AssignmentExpression",
			"Move the assignment to a statement.",
			({ parent }) => !["ExpressionStatement", "ArrowFunctionExpression", "ForStatement"].includes(parent.type),
		),
		"no-flat-map-identity": check("CallExpression", "Use flat() for an identity callback.", flatMapIdentity),
		"no-this-in-static": check(
			"ThisExpression, Super",
			"Refer to the class by name in a static member.",
			inStaticMember,
		),
		"no-useless-continue": check("ContinueStatement", "Remove the redundant continue.", isFinalContinue),
		"no-useless-string-raw": check(
			"TaggedTemplateExpression",
			"Remove the unnecessary String.raw tag.",
			({ tag, quasi }) =>
				tag.object?.name === "String" &&
				tag.property.name === "raw" &&
				quasi.quasis.every((part) => !part.value.raw.includes("\\")),
		),
		"no-string-case-mismatch": check(
			"BinaryExpression",
			"Match the literal to the case conversion.",
			({ operator, left, right }) =>
				["===", "!==", "==", "!="].includes(operator) && (caseMismatch(left, right) || caseMismatch(right, left)),
		),
		"no-dynamic-namespace-import-access": check(
			"MemberExpression",
			"Access namespace imports by a static name.",
			dynamicNamespace,
		),
		"no-void-type-return": check("ReturnStatement", "Do not return a value from a void function.", voidReturn),
		"use-simple-number-keys": check(
			"Property, MethodDefinition, PropertyDefinition",
			"Use a plain decimal key.",
			({ key }) => typeof key.value === "bigint" || (typeof key.value === "number" && /_|^0[xob]/i.test(key.raw)),
		),
		"use-arrow-function": check(
			"FunctionExpression",
			"Use an arrow function for a non-method function expression.",
			(node, source) =>
				!node.generator &&
				!node.id &&
				node.parent.type !== "MethodDefinition" &&
				!node.parent.method &&
				!["get", "set"].includes(node.parent.kind) &&
				!source.getTokens(node).some((token) => ["this", "arguments", "super"].includes(token.value)),
		),
	},
};
