import { readFileSync } from 'node:fs';

export const findingSchema = JSON.parse(readFileSync(new URL('../schemas/finding.json', import.meta.url)));
export const assessmentSchema = JSON.parse(readFileSync(new URL('../schemas/assessment.json', import.meta.url)));
const decodeUTF8 = new TextDecoder('utf-8', { fatal: true });
export const parseJSON = bytes => JSON.parse(decodeUTF8.decode(bytes));

const types = {
  object: value => value !== null && typeof value === 'object' && !Array.isArray(value),
  array: Array.isArray,
  string: value => typeof value === 'string',
  number: Number.isFinite,
  integer: Number.isSafeInteger,
  boolean: value => typeof value === 'boolean',
};

function validFormat(value, format) {
  if (format === 'date-time') {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.test(value)) return false;
    const calendarTime = value.slice(0, 19).toUpperCase();
    const calendarDate = new Date(`${calendarTime}Z`);
    return Number.isFinite(Date.parse(value)) && Number.isFinite(calendarDate.getTime()) &&
      calendarDate.toISOString().slice(0, 19) === calendarTime;
  }
  if (format === 'uri') {
    try {
      const url = new URL(value);
      return /^https?:\/\//i.test(value) && !url.username && !url.password;
    } catch { return false; }
  }
  return true;
}

// The registry schemas use this bounded subset of JSON Schema Draft 2020-12.
export function schemaErrors(value, root) {
  function inspect(value, schema, path, errors) {
    const fail = message => errors.push(`${path}: ${message}.`);
    if (schema.$ref) return inspect(value, root.$defs[schema.$ref.split('/').at(-1)], path, errors);
    if (schema.type && !types[schema.type](value)) return fail(`expected ${schema.type}`);
    if ('const' in schema && value !== schema.const) fail(`expected ${schema.const}`);
    if (schema.enum && !schema.enum.includes(value)) fail(`choose ${schema.enum.join(', ')}`);
    if (types.string(value)) {
      if (value.trim().length < schema.minLength || (value.length > schema.maxLength && [...value].length > schema.maxLength)) fail('invalid text length');
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) fail('invalid format');
      if (schema.format && !validFormat(value, schema.format)) fail(`invalid ${schema.format}`);
    }
    if (types.number(value) && (value < schema.minimum || value > schema.maximum)) fail('out of range');
    if (types.array(value)) {
      if (value.length < schema.minItems || value.length > schema.maxItems) fail('invalid number of entries');
      if (schema.items) value.forEach((item, index) => inspect(item, schema.items, `${path}[${index}]`, errors));
      if (schema.contains && !value.some(item => matches(item, schema.contains, path))) fail('missing required entry');
    }
    if (types.object(value)) {
      for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) errors.push(`${path}.${key}: required.`);
      for (const [key, field] of Object.entries(value)) {
        if (Object.hasOwn(schema.properties ?? {}, key)) inspect(field, schema.properties[key], `${path}.${key}`, errors);
        else if (schema.additionalProperties === false) fail(`unrecognized field ${key}`);
      }
    }
    for (const rule of schema.allOf ?? []) if (matches(value, rule.if, path)) inspect(value, rule.then, path, errors);
  }
  function matches(value, schema, path) {
    const errors = [];
    inspect(value, schema, path, errors);
    return errors.length === 0;
  }
  const errors = [];
  inspect(value, root, '$', errors);
  return errors;
}
