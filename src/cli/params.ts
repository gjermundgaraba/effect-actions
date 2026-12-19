import {
  Array,
  Effect,
  Option,
  pipe,
  Predicate,
  Record,
  Schema,
  SchemaAST,
  Stdio,
  Stream,
} from "effect";
import { Flag, Param } from "effect/cli";

import type * as Action from "../contract/Action.js";
import {
  literalValues,
  members,
  suspensionChain,
  unsuspended,
} from "../contract/ast.js";
import { decodeInput } from "../contract/call.js";
import { InvalidInput } from "../contract/errors.js";
import { assertDistinct } from "../contract/names.js";

export const kebab = (name: string): string => {
  const kebabbed = name
    .replaceAll(/(?<upper>[A-Z]+)(?<word>[A-Z][a-z])/gu, "$<upper>-$<word>")
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower>-$<upper>")
    .replaceAll("_", "-")
    .replaceAll(/^-+|-+$/gu, "")
    .toLowerCase();

  return kebabbed === "" ? name : kebabbed;
};

const jsonKinds = [
  "null",
  "boolean",
  "number",
  "string",
  "array",
  "object",
] as const;

type JsonKind = (typeof jsonKinds)[number];

const jsonKindOf = (value: Schema.Json | SchemaAST.LiteralValue): JsonKind => {
  if (value === null) {
    return "null";
  }

  if (Predicate.isBoolean(value)) {
    return "boolean";
  }

  if (Predicate.isNumber(value)) {
    return "number";
  }

  if (Predicate.isString(value)) {
    return "string";
  }

  return Array.isArray(value) ? "array" : "object";
};

const acceptedJsonKindsOf = (ast: SchemaAST.AST): readonly JsonKind[] =>
  Array.flatMap(members(ast), (member): readonly JsonKind[] => {
    if (SchemaAST.isLiteral(member)) {
      return [jsonKindOf(member.literal)];
    }

    if (SchemaAST.isEnum(member)) {
      return Array.map(member.enums, ([, value]) => jsonKindOf(value));
    }

    if (SchemaAST.isNull(member)) {
      return ["null"];
    }

    if (SchemaAST.isBoolean(member)) {
      return ["boolean"];
    }

    if (SchemaAST.isNumber(member)) {
      return ["number"];
    }

    if (SchemaAST.isString(member) || SchemaAST.isTemplateLiteral(member)) {
      return ["string"];
    }

    if (SchemaAST.isArrays(member)) {
      return ["array"];
    }

    if (SchemaAST.isObjects(member)) {
      return ["object"];
    }

    return jsonKinds;
  });

const jsonOfAcceptedKindOrText = (encoded: SchemaAST.AST) => {
  const accepted = new Set(acceptedJsonKindsOf(encoded));

  return Schema.Union([
    Schema.fromJsonString(Schema.Json).check(
      Schema.makeFilter((json) => accepted.has(jsonKindOf(json)))
    ),
    Schema.String,
  ]);
};

const stringChoicesOf = (ast: SchemaAST.AST): readonly string[] | undefined => {
  const accepted = Array.flatMap(members(ast), literalValues);

  return Array.every(accepted, Predicate.isString) ? accepted : undefined;
};

type Kind = Param.ParamKind;

const valueParam = (
  kind: Kind,
  name: string,
  field: SchemaAST.AST
): Param.Param<Kind, unknown> => {
  const encoded = unsuspended(field);
  const literals = stringChoicesOf(encoded);

  if (literals !== undefined) {
    return Param.Literals(kind, name, literals);
  }

  if (SchemaAST.isString(encoded) || SchemaAST.isTemplateLiteral(encoded)) {
    return Param.String(kind, name);
  }

  if (SchemaAST.isBoolean(encoded)) {
    return Param.Boolean(kind, name);
  }

  return Param.String(kind, name).pipe(
    Param.withSchema(jsonOfAcceptedKindOrText(encoded)),
    Param.withMetavar("value")
  );
};

const withoutOptionalAbsence = (ast: SchemaAST.AST): SchemaAST.AST => {
  const present = SchemaAST.isUnion(ast)
    ? Array.filter(
        ast.types,
        (member) => !SchemaAST.isNull(member) && !SchemaAST.isUndefined(member)
      )
    : [];

  return present.length === 1 && present[0] !== undefined ? present[0] : ast;
};

const optionalAddedNull = (plain: SchemaAST.AST): boolean => {
  const types = members(plain);

  return (
    Array.some(types, SchemaAST.isUndefined) &&
    !Array.some(types, SchemaAST.isNull)
  );
};

const repeatedElementOf = (
  ast: SchemaAST.AST
): { readonly element: SchemaAST.AST; readonly min: number } | undefined => {
  const encoded = unsuspended(ast);

  if (!SchemaAST.isArrays(encoded)) {
    return undefined;
  }

  const [element, ...after] = encoded.rest;

  if (
    element === undefined ||
    Array.isArrayNonEmpty(after) ||
    !Array.every(encoded.elements, (first) => first === element) ||
    !Array.every(
      acceptedJsonKindsOf(element),
      (kind) => kind === "string" || kind === "number"
    )
  ) {
    return undefined;
  }

  return { element, min: encoded.elements.length };
};

const noElementOccurrence = "[]";

const namedFieldsOf = (
  ast: SchemaAST.AST
): ReadonlyMap<PropertyKey, SchemaAST.AST> => {
  const fields = SchemaAST.isDeclaration(ast) ? ast.typeParameters[0] : ast;

  return new Map(
    fields !== undefined && SchemaAST.isObjects(fields)
      ? Array.map(fields.propertySignatures, (property) => [
          property.name,
          property.type,
        ])
      : []
  );
};

const elementFieldsOf = (
  array: SchemaAST.AST
): readonly string[] | undefined => {
  if (!SchemaAST.isArrays(array)) {
    return undefined;
  }

  const [element, ...others] = [...array.elements, ...array.rest];

  if (
    element === undefined ||
    Array.some(others, (other) => other !== element)
  ) {
    return undefined;
  }

  const fields = namedFieldsOf(unsuspended(element));

  return fields.size === 0
    ? undefined
    : globalThis.Array.from(fields, ([name, field]) =>
        SchemaAST.isOptional(field)
          ? `${globalThis.String(name)}?`
          : globalThis.String(name)
      );
};

const jsonHintOf = (encoded: SchemaAST.AST): string | undefined => {
  const value = unsuspended(encoded);
  const kinds = new Set(acceptedJsonKindsOf(value));

  if (kinds.size !== 1) {
    return undefined;
  }

  if (kinds.has("object")) {
    return "A JSON object.";
  }

  if (!kinds.has("array")) {
    return undefined;
  }

  const fields = elementFieldsOf(value);

  return fields === undefined
    ? "A JSON array."
    : `A JSON array of {${Array.join(fields, ", ")}}.`;
};

const withHint = (
  description: string | undefined,
  hint: string | undefined
) => {
  if (hint === undefined || description === undefined) {
    return description ?? hint;
  }

  const stated = description.trimEnd();

  return /[.!?:]$/u.test(stated) ? `${stated} ${hint}` : `${stated}. ${hint}`;
};

interface BuiltParam {
  readonly param: Param.Param<Kind, Option.Option<unknown>>;
  readonly repeats: boolean;
  readonly hint: string | undefined;
}

const fieldParam = (
  kind: Kind,
  name: string,
  encoded: SchemaAST.AST,
  plain: SchemaAST.AST | undefined
): BuiltParam => {
  const optional = SchemaAST.isOptional(encoded);

  const value =
    optional && plain !== undefined && optionalAddedNull(plain)
      ? withoutOptionalAbsence(encoded)
      : encoded;

  const repeats = repeatedElementOf(value);

  if (repeats !== undefined) {
    const literals = stringChoicesOf(unsuspended(repeats.element));

    const elements =
      literals === undefined
        ? valueParam(kind, name, repeats.element)
        : Param.Literals(kind, name, [...literals, noElementOccurrence]);

    const listed = (values: readonly unknown[]) =>
      Option.some(
        Array.filter(values, (given) => given !== noElementOccurrence)
      );

    return {
      param: optional
        ? Param.variadic(elements).pipe(
            Param.map(Array.match({ onEmpty: Option.none, onNonEmpty: listed }))
          )
        : Param.variadic(elements, { min: repeats.min }).pipe(
            Param.map(listed)
          ),
      repeats: true,
      hint: kind === Param.flagKind ? "Repeat for each value." : undefined,
    };
  }

  if (optional) {
    return {
      param: Param.optional(valueParam(kind, name, value)),
      repeats: false,
      hint:
        kind === Param.flagKind && SchemaAST.isBoolean(unsuspended(value))
          ? `--no-${name} sends false.`
          : jsonHintOf(value),
    };
  }

  const isSwitch =
    kind === Param.flagKind && SchemaAST.isBoolean(unsuspended(encoded));

  return {
    param: isSwitch
      ? Flag.Boolean(name).pipe(Flag.withDefault(false), Flag.map(Option.some))
      : valueParam(kind, name, encoded).pipe(Param.map(Option.some)),
    repeats: false,
    hint: isSwitch ? "Left out, it sends false." : jsonHintOf(encoded),
  };
};

interface FieldParam {
  readonly field: string;
  readonly param: Param.Param<Kind, Option.Option<unknown>>;
  readonly optional: boolean;
  readonly repeats: boolean;
}

export type Parsed = Readonly<Record<string, Option.Option<unknown>>>;

const isTransformedAsWhole = (ast: SchemaAST.AST): boolean =>
  (SchemaAST.isDeclaration(ast) ? ast.typeParameters[0] : ast)?.encoding !==
  undefined;

const describedBeforeLastCheck = (ast: SchemaAST.AST): string | undefined =>
  pipe(
    [
      ast.annotations,
      ...Array.map(ast.checks ?? [], (check) => check.annotations),
    ],
    Array.map((annotations) => annotations?.["description"]),
    Array.findLast(Predicate.isString),
    Option.getOrUndefined
  );

const ownDescriptionOf = (ast: SchemaAST.AST): string | undefined =>
  ast.context?.annotations?.description ?? describedBeforeLastCheck(ast);

const ownOrSuspendedDescriptionOf = (ast: SchemaAST.AST): string | undefined =>
  Option.getOrUndefined(
    Array.findFirst(
      suspensionChain(ast),
      Option.liftNullishOr(ownDescriptionOf)
    )
  );

const describedThroughAbsence = (ast: SchemaAST.AST): string | undefined =>
  ownOrSuspendedDescriptionOf(ast) ??
  ownOrSuspendedDescriptionOf(withoutOptionalAbsence(ast));

const describedByElement = (ast: SchemaAST.AST): string | undefined => {
  const array = unsuspended(withoutOptionalAbsence(ast));
  const element = SchemaAST.isArrays(array) ? array.rest[0] : undefined;

  return element === undefined ? undefined : describedThroughAbsence(element);
};

const descriptionOf = (
  declared: SchemaAST.AST | undefined,
  encoded: SchemaAST.AST,
  repeats: boolean
): string | undefined => {
  const documented = declared ?? encoded;

  return (
    describedThroughAbsence(documented) ??
    describedThroughAbsence(encoded) ??
    (repeats
      ? (describedByElement(documented) ?? describedByElement(encoded))
      : undefined)
  );
};

const positionalOrder = (
  params: readonly FieldParam[],
  positional: readonly string[]
): readonly FieldParam[] => {
  assertDistinct("positional argument", positional, (field) => field, {
    fix: "list each field once",
  });

  const ordered = Array.map(positional, (field) =>
    Option.getOrThrowWith(
      Array.findFirst(params, (param) => param.field === field),
      () =>
        new Error(
          `Not an input field: ${field} (positional names fields of the action's input)`
        )
    )
  );

  const late = Array.dropWhile(ordered, (param) => !param.optional);
  const maybeMisplacedField = Array.findFirst(late, (param) => !param.optional);

  if (Option.isSome(maybeMisplacedField)) {
    throw new Error(
      `Required positional argument after an optional one: ${maybeMisplacedField.value.field} (list every required field first)`
    );
  }

  const maybeEarlyRepeat = Array.findFirst(
    ordered.slice(0, -1),
    (param) => param.repeats
  );

  if (Option.isSome(maybeEarlyRepeat)) {
    throw new Error(
      `Repeated positional argument before another one: ${maybeEarlyRepeat.value.field} (list an array field last)`
    );
  }

  return ordered;
};

const wholeInputFlag = (encoded: SchemaAST.AST) =>
  Flag.String("input").pipe(
    Flag.withSchema(jsonOfAcceptedKindOrText(encoded)),
    Flag.withDescription("Whole action input as JSON; omitted, {}"),
    Flag.optional
  );

const unreadableStdinField = (field: string, message: string) =>
  new InvalidInput({ message, issues: [{ path: [field], message }] });

const fieldValueFromText = (
  field: SchemaAST.AST
): ((text: string) => Schema.Json) => {
  const encoded = unsuspended(field);

  return stringChoicesOf(encoded) !== undefined ||
    SchemaAST.isString(encoded) ||
    SchemaAST.isTemplateLiteral(encoded)
    ? (text) => text
    : Schema.decodeSync(jsonOfAcceptedKindOrText(encoded));
};

const stdinTextOf = (field: string) =>
  Effect.gen(function* () {
    const maybeStdio = yield* Effect.serviceOption(Stdio.Stdio);

    if (Option.isNone(maybeStdio)) {
      return yield* Effect.die(
        new Error(
          "Stdio is not provided (provide NodeServices.layer, or Stdio.layerTest in a test)"
        )
      );
    }

    const { value: stdio } = maybeStdio;

    if (yield* stdio.stdinIsTerminal) {
      return yield* unreadableStdinField(
        field,
        `${field} is read from stdin, which is a terminal: pipe it in`
      );
    }

    const text = yield* stdio.stdin.pipe(
      Stream.decodeText(),
      Stream.mkString,
      Effect.mapError((error) =>
        unreadableStdinField(field, `stdin cannot be read: ${error.message}`)
      )
    );

    return text.replace(/[\r\n]+$/u, "");
  });

export interface InputConfig<A extends Pick<Action.Any, "input">> {
  readonly flags: Readonly<
    Record<string, Param.Param<Kind, Option.Option<unknown>>>
  >;
  readonly positional: readonly FieldParam[];
  readonly decode: (
    parsed: Parsed
  ) => Effect.Effect<A["input"]["Type"], InvalidInput>;
  readonly stdinHelp: string | undefined;
}

export const inputConfig = <A extends Pick<Action.Any, "input">>(
  action: A,
  positional: readonly string[],
  aliases: Readonly<Record<string, string | undefined>>,
  stdin: string | undefined
): InputConfig<A> => {
  const codec = Schema.toCodecJson(action.input);
  const encoded = unsuspended(SchemaAST.toEncoded(codec.ast));
  const decode = decodeInput(action);

  const isStructOfNamedFields =
    SchemaAST.isObjects(encoded) &&
    Array.every(encoded.indexSignatures, (signature) =>
      SchemaAST.isNever(signature.type)
    );

  if (isStructOfNamedFields) {
    const input = unsuspended(action.input.ast);
    const plainEncodedFields = namedFieldsOf(SchemaAST.toEncoded(input));

    const declaredFieldsUnlessRenamed = namedFieldsOf(
      isTransformedAsWhole(input) ? encoded : SchemaAST.toType(input)
    );

    const maybeStdinField = Option.map(
      Option.fromUndefinedOr(stdin),
      (field) => {
        const maybeProperty = Array.findFirst(
          encoded.propertySignatures,
          ({ name }) => name === field
        );

        if (
          Option.isNone(maybeProperty) ||
          SchemaAST.isOptional(maybeProperty.value.type)
        ) {
          throw new Error(
            `Not a required input field: ${field} (stdin names a required field of the action's input)`
          );
        }

        if (positional.includes(field)) {
          throw new Error(
            `Both positional and stdin: ${field} (take it from one of them)`
          );
        }

        const property = maybeProperty.value;

        const description = descriptionOf(
          declaredFieldsUnlessRenamed.get(property.name),
          property.type,
          repeatedElementOf(property.type) !== undefined
        );

        return {
          field,
          value: fieldValueFromText(property.type),
          help: `Reads ${kebab(field)} from stdin${description === undefined ? "." : `: ${description}`}`,
        };
      }
    );

    const params: FieldParam[] = [];

    for (const property of encoded.propertySignatures) {
      const field = globalThis.String(property.name);

      if (field === stdin) {
        continue;
      }

      const kind = positional.includes(field)
        ? Param.argumentKind
        : Param.flagKind;

      const { param, repeats, hint } = fieldParam(
        kind,
        kebab(field),
        property.type,
        plainEncodedFields.get(property.name)
      );

      const alias = kind === Param.flagKind ? aliases[field] : undefined;

      const aliased =
        alias === undefined ? param : Param.withAlias(param, alias);

      const description = descriptionOf(
        declaredFieldsUnlessRenamed.get(property.name),
        property.type,
        repeats
      );

      const help = withHint(description, hint);

      params.push({
        field,
        param:
          help === undefined ? aliased : Param.withDescription(aliased, help),
        optional: SchemaAST.isOptional(property.type),
        repeats,
      });
    }

    const flagged = new Set(
      Array.flatMap(params, ({ field }) =>
        positional.includes(field) ? [] : [field]
      )
    );

    const maybeStrayAlias = Array.findFirst(
      Object.keys(aliases),
      (field) => !flagged.has(field)
    );

    if (Option.isSome(maybeStrayAlias)) {
      throw new Error(
        `Not a flag's input field: ${maybeStrayAlias.value} (aliases name fields read from flags, neither positional nor stdin)`
      );
    }

    return {
      flags: Object.fromEntries(
        Array.flatMap(params, ({ field, param }) =>
          flagged.has(field) ? [[field, param]] : []
        )
      ),
      positional: positionalOrder(params, positional),
      decode: (parsed) =>
        Option.match(maybeStdinField, {
          onNone: () => decode(Record.getSomes(parsed)),
          onSome: ({ field, value }) =>
            Effect.flatMap(stdinTextOf(field), (text) =>
              decode({ ...Record.getSomes(parsed), [field]: value(text) })
            ),
        }),
      stdinHelp: maybeStdinField.pipe(
        Option.map(({ help }) => help),
        Option.getOrUndefined
      ),
    };
  }

  const asWhole =
    "(the input is not a struct, so it is one --input flag: drop the option)";

  if (Array.isReadonlyArrayNonEmpty(positional)) {
    throw new Error(
      `Positional arguments need named input fields: ${Array.join(positional, ", ")} ${asWhole}`
    );
  }

  const aliasNames = Object.keys(aliases);

  if (Array.isArrayNonEmpty(aliasNames)) {
    throw new Error(
      `Aliases need named input fields: ${Array.join(aliasNames, ", ")} ${asWhole}`
    );
  }

  if (stdin !== undefined) {
    throw new Error(`Stdin needs named input fields: ${stdin} ${asWhole}`);
  }

  return {
    flags: { input: wholeInputFlag(encoded) },
    positional: [],
    decode: (parsed) =>
      decode(Option.getOrElse(parsed["input"] ?? Option.none(), () => ({}))),
    stdinHelp: undefined,
  };
};
