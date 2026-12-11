import { JsonPointer, Predicate, Schema, SchemaAST } from "effect";
import type { JsonSchema } from "effect";
import { McpProtocol, McpSchema } from "effect/ai";
import { Base64 } from "effect/encoding";

import type * as Action from "../contract/Action.js";
import type { Codec } from "../contract/codec.js";
import { liftOf } from "../contract/lift.js";
import type { Field } from "../contract/lift.js";
import { isMarked } from "../contract/media.js";

export const httpProtocol = McpProtocol.v2026_07_28;

export const protocols = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
] as const;

export const defaultPath = "/mcp";

export const isObjectSchema = Schema.is(McpSchema.ToolJson);

const definitionReferenced = (
  schema: JsonSchema.JsonSchema
): string | undefined => {
  const [scope, key] = Predicate.isString(schema["$ref"])
    ? (JsonPointer.parseUriFragment(schema["$ref"]) ?? [])
    : [];

  return scope === "$defs" && key !== undefined ? key : undefined;
};

const inlineRoot = (
  schema: JsonSchema.JsonSchema | undefined,
  definitions: JsonSchema.Definitions,
  inlined: readonly string[]
): JsonSchema.JsonSchema | undefined => {
  const key = schema === undefined ? undefined : definitionReferenced(schema);

  if (key === undefined) {
    return schema;
  }

  return inlined.includes(key)
    ? undefined
    : inlineRoot(definitions[key], definitions, [...inlined, key]);
};

const encodedSide = (ast: SchemaAST.AST): SchemaAST.AST => {
  const last = ast.encoding?.at(-1);

  return last === undefined ? ast : encodedSide(last.to);
};

export const toolJsonSchema = (
  schema: Schema.Top,
  strict: boolean
): JsonSchema.JsonSchema | undefined => {
  const top = encodedSide(Schema.toCodecJson(schema).ast);

  const document = Schema.toJsonSchemaDocument(schema, {
    onExcessProperty: strict ? "error" : "ignore",
    referencePolicy: ({ ast, identifier, occurrences }) =>
      ast === top && occurrences === 1 ? undefined : identifier,
  });

  const root = inlineRoot(document.schema, document.definitions, []);

  if (root === undefined) {
    return undefined;
  }

  return Object.keys(document.definitions).length === 0
    ? root
    : { ...root, $defs: document.definitions };
};

export const fieldKey = "io.github.gjermundgaraba.effect-actions/field";

export const errorKey = "io.github.gjermundgaraba.effect-actions/error";

const encodesOnlyToString = (success: Codec): boolean =>
  toolJsonSchema(Schema.toCodecJson(success), false)?.["type"] === "string";

export interface Layout {
  readonly _tag: "Text" | "Structured" | "Media" | "Either";
  readonly fields: readonly Field[];
  readonly structured: Codec | undefined;
  readonly text: Codec | undefined;
}

export const layoutOf = (success: Codec): Layout => {
  const lift = liftOf(success);

  if (lift?._tag === "Media") {
    return {
      _tag: "Media",
      fields: lift.fields,
      structured: lift.rest,
      text: undefined,
    };
  }

  if (lift?._tag === "Either" && encodesOnlyToString(lift.otherwise)) {
    return {
      _tag: "Either",
      fields: lift.fields,
      structured: undefined,
      text: lift.otherwise,
    };
  }

  return encodesOnlyToString(success)
    ? { _tag: "Text", fields: [], structured: undefined, text: success }
    : { _tag: "Structured", fields: [], structured: success, text: undefined };
};

const partsAndEncodedSideOf = (
  ast: SchemaAST.AST
): readonly SchemaAST.AST[] => [
  ...(SchemaAST.isDeclaration(ast) ? ast.typeParameters : []),
  ...(SchemaAST.isArrays(ast) ? [...ast.elements, ...ast.rest] : []),
  ...(SchemaAST.isObjects(ast)
    ? [...ast.propertySignatures, ...ast.indexSignatures].map(
        ({ type }) => type
      )
    : []),
  ...(SchemaAST.isUnion(ast) ? ast.types : []),
  ...(SchemaAST.isSuspend(ast) ? [ast.thunk()] : []),
  ...(ast.encoding ?? []).map(({ to }) => to),
];

const holdsMediaAnywhere = (ast: SchemaAST.AST): boolean => {
  const seen = new Set<SchemaAST.AST>();
  const pending = [ast];

  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (seen.has(next)) {
      continue;
    }

    seen.add(next);

    if (isMarked(next)) {
      return true;
    }

    pending.push(...partsAndEncodedSideOf(next));
  }

  return false;
};

export const isMisplaced = (
  action: Action.Any,
  { structured, text }: Layout
): boolean =>
  [action.input, ...action.error, structured ?? text].some(
    (schema) => schema !== undefined && holdsMediaAnywhere(schema.ast)
  );

const mediaOf = (
  { name, kind, many }: Field,
  result: McpSchema.CallToolResult
) => {
  const values = result.content.flatMap((block) =>
    block.type === kind && block._meta?.[fieldKey] === name
      ? [{ data: Base64.encode(block.data), mimeType: block.mimeType }]
      : []
  );

  return many || values.length > 1 ? values : values[0];
};

export const unliftedFrom = (
  fields: readonly Field[],
  result: McpSchema.CallToolResult
) => {
  const [whole] = fields;

  if (whole !== undefined && whole.name === undefined) {
    return mediaOf(whole, result);
  }

  const { structuredContent = {} } = result;

  if (!Predicate.isObject(structuredContent)) {
    return structuredContent;
  }

  const lifted = new Set(fields.map(({ name }) => name));

  return Object.fromEntries([
    ...Object.entries(structuredContent).filter(([key]) => !lifted.has(key)),
    ...fields.flatMap((field) => {
      const value = mediaOf(field, result);

      return field.name === undefined || value === undefined
        ? []
        : [[field.name, value] as const];
    }),
  ]);
};
