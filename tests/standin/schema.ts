import assert from "node:assert/strict";
import openapi from "../../contract/desk.openapi.json" with { type: "json" };

type Schema = {
  $ref?: string;
  type?: string | string[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
  items?: Schema;
  minimum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
};
type Operation = {
  responses: Record<string, { content: { "application/json": { schema: Schema } } }>;
};

const paths: Record<string, Record<string, Operation>> = openapi.paths;
const schemas: Record<string, Schema> = openapi.components.schemas;

function matches(value: unknown, schema: Schema): boolean {
  if (schema.$ref) return matches(value, schemas[schema.$ref.split("/").at(-1)!]);
  if (schema.anyOf && !schema.anyOf.some((option) => matches(value, option))) return false;
  if (schema.oneOf && schema.oneOf.filter((option) => matches(value, option)).length !== 1) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;

  let type: string = typeof value;
  if (value === null) type = "null";
  if (Array.isArray(value)) type = "array";
  if (Number.isInteger(value)) type = "integer";
  if (schema.type && ![schema.type].flat().includes(type)) return false;

  if (typeof value === "string") {
    const length = [...value].length;
    if (schema.minLength !== undefined && length < schema.minLength) return false;
    if (schema.maxLength !== undefined && length > schema.maxLength) return false;
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return false;
    if (schema.format === "date-time" &&
        (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
          !Number.isFinite(Date.parse(value)))) return false;
    if (schema.format === "uri" && !URL.canParse(value)) return false;
  }
  if (typeof value === "number" && schema.minimum !== undefined && value < schema.minimum) return false;
  if (Array.isArray(value) && schema.items && !value.every((item) => matches(item, schema.items!))) return false;
  if (type === "object") {
    const object = value as Record<string, unknown>;
    if (schema.required?.some((key) => !Object.hasOwn(object, key))) return false;
    if (schema.properties) {
      return Object.entries(object).every(([key, entry]) =>
        Object.hasOwn(schema.properties!, key)
          ? matches(entry, schema.properties![key])
          : schema.additionalProperties === true);
    }
  }
  return true;
}

export function assertResponse(method: string, path: string, status: number, body: unknown) {
  const route = path.split("?")[0].replace(/^(\/v1\/cards\/)[^/]+/, "$1{cardId}");
  const operation = paths[route][method.toLowerCase()];
  const response = operation.responses[status];
  // The contract omits the status for malformed check requests.
  const schema = response?.content["application/json"].schema ??
    (route.endsWith("/checks") && status === 422 ? schemas.Problem : undefined);
  assert.ok(schema, `No response schema for ${method} ${route} ${status}`);
  assert.ok(matches(body, schema), `Response did not match ${method} ${route} ${status}: ${JSON.stringify(body)}`);
}
