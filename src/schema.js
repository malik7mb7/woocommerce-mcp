// A small JSON Schema checker for the subset the tool schemas use:
// type (object, array, null, string, integer, number, boolean, or a list of these), properties, required, additionalProperties: false,
// enum, minimum, maximum, minLength, maxLength, pattern, default.

function typeOk(type, value) {
  if (Array.isArray(type)) return type.some((t) => typeOk(t, value));
  switch (type) {
    case "array": return Array.isArray(value);
    case "null": return value === null;
    case "object": return value !== null && typeof value === "object" && !Array.isArray(value);
    case "string": return typeof value === "string";
    case "integer": return Number.isSafeInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "boolean": return typeof value === "boolean";
    default: return false;
  }
}

function checkValue(schema, value, path, problems) {
  if (schema.type && !typeOk(schema.type, value)) {
    const name = (t) => (t === "integer" ? "a whole number" : t === "null" ? "null" : t === "array" ? "an array" : `a ${t}`);
    problems.push(`${path} must be ${[].concat(schema.type).map(name).join(" or ")}`);
    return;
  }
  if (schema.enum && !schema.enum.includes(value)) problems.push(`${path} must be one of: ${schema.enum.join(", ")}`);
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) problems.push(`${path} must be at least ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) problems.push(`${path} must be at most ${schema.maximum}`);
  }
  if (typeof value === "string") {
    const length = Array.from(value).length;
    if (schema.minLength !== undefined && length < schema.minLength) problems.push(`${path} must have at least ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && length > schema.maxLength) problems.push(`${path} must have at most ${schema.maxLength} characters`);
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) problems.push(`${path} has the wrong format${schema.description ? ` (${schema.description})` : ""}`);
  }
}

/** Check arguments against an object schema. Returns { value, problems }; value has defaults filled in. */
export function validate(schema, input) {
  const problems = [];
  const args = input === undefined || input === null ? {} : input;
  if (!typeOk("object", args)) return { value: null, problems: ["arguments must be an object"] };
  const value = {};
  const properties = schema.properties ?? {};
  for (const name of Object.keys(args)) {
    if (!Object.hasOwn(properties, name)) {
      if (schema.additionalProperties === false) problems.push(`unknown argument "${String(name).slice(0, 40)}"`);
      continue;
    }
    checkValue(properties[name], args[name], name, problems);
    value[name] = args[name];
  }
  for (const name of schema.required ?? []) {
    if (!Object.hasOwn(args, name)) problems.push(`${name} is required`);
  }
  for (const [name, prop] of Object.entries(properties)) {
    if (!Object.hasOwn(value, name) && prop.default !== undefined) value[name] = prop.default;
  }
  return { value: problems.length ? null : value, problems };
}
