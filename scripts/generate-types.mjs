import { existsSync, readFileSync, writeFileSync } from "node:fs";

const contract = new URL("../contract/desk.openapi.json", import.meta.url);
const output = new URL("../agent/lib/desk-types.ts", import.meta.url);
const { components: { schemas } } = JSON.parse(readFileSync(contract, "utf8"));

function fail(at, reason) {
  throw new Error(`Unsupported desk schema at ${at}: ${reason}`);
}

function allowKeys(schema, at, keys) {
  const unsupported = Object.keys(schema).filter((key) => key !== "description" && !keys.includes(key));
  if (unsupported.length) fail(at, `unsupported keyword(s): ${unsupported.join(", ")}`);
}

function render(schema, at, depth = 0) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    fail(at, "expected a schema object");
  }

  if (Object.hasOwn(schema, "$ref")) {
    allowKeys(schema, at, ["$ref"]);
    const name = typeof schema.$ref === "string" &&
      /^#\/components\/schemas\/([A-Za-z_][A-Za-z0-9_]*)$/.exec(schema.$ref)?.[1];
    if (!name || !Object.hasOwn(schemas, name)) fail(at, `unresolved schema reference ${schema.$ref}`);
    return name;
  }

  if (Object.hasOwn(schema, "anyOf")) {
    allowKeys(schema, at, ["anyOf"]);
    if (!Array.isArray(schema.anyOf) || !schema.anyOf.length) fail(at, "expected anyOf alternatives");
    return schema.anyOf.map((part, index) => render(part, `${at}.anyOf[${index}]`, depth)).join(" | ");
  }

  const { type } = schema;
  if (Array.isArray(type)) {
    const concrete = type.filter((option) => option !== "null");
    if (type.length !== 2 || concrete.length !== 1 || typeof concrete[0] !== "string") {
      fail(at, "expected a type paired with null");
    }
    if (Object.hasOwn(schema, "enum")) fail(at, "nullable enums are unsupported");
    return `${render({ ...schema, type: concrete[0] }, at, depth)} | null`;
  }

  switch (type) {
    case "object":
      return renderObject(schema, at, depth);
    case "array":
      allowKeys(schema, at, ["type", "items"]);
      return `Array<${render(schema.items, `${at}.items`, depth)}>`;
    case "string":
    case "number":
    case "integer":
    case "boolean": {
      const scalar = type === "integer" ? "number" : type;
      // TypeScript represents these value constraints with their scalar type.
      const constraints = type === "string" ? ["format", "minLength"] : scalar === "number" ? ["minimum"] : [];
      allowKeys(schema, at, ["type", "enum", ...constraints]);
      if (!Object.hasOwn(schema, "enum")) return scalar;
      if (!Array.isArray(schema.enum) || !schema.enum.length ||
          !schema.enum.every((value) => typeof value === scalar && (type !== "integer" || Number.isInteger(value)))) {
        fail(at, `expected non-empty ${type} enum values`);
      }
      return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
    }
    case "null":
      allowKeys(schema, at, ["type"]);
      return "null";
    default:
      fail(at, `unsupported type ${JSON.stringify(type)}`);
  }
}

function renderObject(schema, at, depth) {
  allowKeys(schema, at, ["type", "properties", "required", "additionalProperties", "oneOf"]);
  const { properties = {}, required = [], additionalProperties = true, oneOf } = schema;
  if (!properties || typeof properties !== "object" || Array.isArray(properties) ||
      !Array.isArray(required) || !required.every((key) => typeof key === "string" && Object.hasOwn(properties, key)) ||
      typeof additionalProperties !== "boolean") {
    fail(at, "expected declared properties, required property names, and boolean additionalProperties");
  }

  const members = Object.entries(properties).map(([key, value]) => [key, render(value, `${at}.${key}`, depth + 1)]);
  if (!members.length && oneOf === undefined) {
    return additionalProperties ? "Record<string, unknown>" : "Record<string, never>";
  }

  const indent = "  ".repeat(depth);
  function shape(chosen, alternatives) {
    const fields = members.map(([key, value]) => {
      const mandatory = required.includes(key) || key === chosen;
      const fieldType = !mandatory && alternatives.includes(key) ? "never" : value;
      return `${indent}  ${JSON.stringify(key)}${mandatory ? "" : "?"}: ${fieldType};`;
    });
    const open = additionalProperties ? `\n${indent}  [key: string]: unknown;` : "";
    return `{\n${fields.join("\n")}${open}\n${indent}}`;
  }

  if (oneOf === undefined) return shape(undefined, []);
  if (!Array.isArray(oneOf) || !oneOf.length) fail(at, "expected oneOf alternatives");
  const alternatives = oneOf.map((part, index) => {
    const branch = `${at}.oneOf[${index}]`;
    if (!part || typeof part !== "object" || Array.isArray(part)) fail(branch, "expected a schema object");
    allowKeys(part, branch, ["required"]);
    const [key] = Array.isArray(part?.required) ? part.required : [];
    if (part.required?.length !== 1 || typeof key !== "string" ||
        !Object.hasOwn(properties, key) || required.includes(key)) {
      fail(branch, "expected one distinct optional property made required");
    }
    return key;
  });
  if (new Set(alternatives).size !== alternatives.length) fail(at, "expected distinct oneOf alternatives");
  return alternatives.map((key) => shape(key, alternatives)).join(" | ");
}

const generated = Object.entries(schemas).map(([name, schema]) => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail(name, "expected a TypeScript type name");
  return `export type ${name} = ${render(schema, name)};`;
}).join("\n\n");

const expected = `// Generated from contract/desk.openapi.json by pnpm run generate.

${generated}

export type ProblemCode = Problem["code"];
export type Priority = CardSummary["priority"];
export type CardState = Card["state"];
export type AllowedAction = Card["allowed"][number];
`;

if (!existsSync(output) || readFileSync(output, "utf8") !== expected) {
  if (process.argv.includes("--check")) {
    console.error("agent/lib/desk-types.ts is stale. Run pnpm run generate.");
    process.exitCode = 1;
  } else {
    writeFileSync(output, expected);
  }
}
