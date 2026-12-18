import { Array, Data, Predicate, Schema, SchemaAST } from "effect";

import { unsuspended } from "./ast.js";
import type { Codec, ErasedValue } from "./codec.js";
import { kindOf, Media } from "./media.js";
import type { Kind } from "./media.js";

const isMedia = Schema.is(Media);

const isMediaArray = Schema.is(Schema.Array(Media));

export interface Field {
  readonly name: string | undefined;
  readonly kind: Kind;
  readonly many: boolean;
}

type Lift =
  | {
      readonly _tag: "Media";
      readonly fields: readonly Field[];
      readonly rest: Codec | undefined;
    }
  | {
      readonly _tag: "Either";
      readonly fields: readonly Field[];
      readonly otherwise: Codec;
    };

export const Lift = Data.taggedEnum<Lift>();

const kindOfUnsuspended = (ast: SchemaAST.AST) => kindOf(unsuspended(ast));

const wholeSuccessMediaOf = (suspended: SchemaAST.AST) => {
  const ast = unsuspended(suspended);
  const one = kindOf(ast);

  if (one !== undefined) {
    return { kind: one, many: false };
  }

  if (!SchemaAST.isArrays(ast) || ast.encoding !== undefined) {
    return;
  }

  const [kind, ...others] = new Set(
    Array.map([...ast.elements, ...ast.rest], kindOfUnsuspended)
  );

  return kind === undefined || Array.isArrayNonEmpty(others)
    ? undefined
    : { kind, many: true };
};

const mediaFieldOf = (field: SchemaAST.AST) => {
  const optional = field.context?.isOptional === true;
  const ast = unsuspended(field);

  if (optional && SchemaAST.isUnion(ast) && ast.types.length === 2) {
    const [definedMember, ...otherDefinedMembers] = Array.filter(
      ast.types,
      (member) => !SchemaAST.isUndefined(member)
    );

    const kind =
      definedMember === undefined || Array.isArrayNonEmpty(otherDefinedMembers)
        ? undefined
        : kindOfUnsuspended(definedMember);

    return kind === undefined ? undefined : { kind, many: false };
  }

  const whole = wholeSuccessMediaOf(ast);

  return whole === undefined || (optional && whole.many) ? undefined : whole;
};

export const liftOf = (success: Codec): Lift | undefined => {
  const ast = unsuspended(success.ast);
  const whole = wholeSuccessMediaOf(ast);

  if (whole !== undefined) {
    return Lift.Media({
      fields: [{ name: undefined, ...whole }],
      rest: undefined,
    });
  }

  if (SchemaAST.isUnion(ast) && ast.encoding === undefined) {
    const members = Array.map(
      ast.types,
      (member) => [member, wholeSuccessMediaOf(member)] as const
    );

    const media = Array.flatMap(members, ([, lifted]) =>
      lifted === undefined ? [] : [{ name: undefined, ...lifted }]
    );

    const others = Array.flatMap(members, ([member, lifted]) =>
      lifted === undefined ? [Schema.make<Codec>(member)] : []
    );

    if (Array.isArrayNonEmpty(media)) {
      if (Array.isArrayNonEmpty(others)) {
        return Lift.Either({
          fields: media,
          otherwise: others.length === 1 ? others[0] : Schema.Union(others),
        });
      }

      return Lift.Media({ fields: media, rest: undefined });
    }
  }

  if (!SchemaAST.isObjects(ast) || ast.encoding !== undefined) {
    return undefined;
  }

  const fields = Array.flatMap(ast.propertySignatures, ({ name, type }) => {
    const field = mediaFieldOf(type);

    return field === undefined
      ? []
      : [{ name: globalThis.String(name), ...field }];
  });

  if (Array.isArrayEmpty(fields)) {
    return undefined;
  }

  const names = new Set<PropertyKey>(Array.map(fields, ({ name }) => name));

  const rest = Array.filter(
    ast.propertySignatures,
    ({ name }) => !names.has(name)
  );

  const { identifier: _identifierOfWholeSuccess, ...annotationsOfRest } =
    ast.annotations ?? {};

  return Lift.Media({
    fields,
    rest:
      Array.isArrayEmpty(rest) &&
      Array.isReadonlyArrayEmpty(ast.indexSignatures)
        ? undefined
        : Schema.make<Codec>(
            new SchemaAST.Objects(rest, ast.indexSignatures, annotationsOfRest)
          ),
  });
};

export interface Lifted {
  readonly kind: Kind;
  readonly field: string | undefined;
  readonly value: typeof Media.Type;
}

const mediaOf = (value: ErasedValue, many: boolean) => {
  if (many) {
    return isMediaArray(value) ? value : [];
  }

  return isMedia(value) ? [value] : [];
};

export const liftedFrom = (
  fields: readonly Field[],
  success: ErasedValue
): readonly Lifted[] =>
  Array.flatMap(fields, ({ name, kind, many }) => {
    const field =
      name !== undefined && Predicate.hasProperty(success, name)
        ? success[name]
        : undefined;

    return Array.map(
      mediaOf(name === undefined ? success : field, many),
      (item) => ({
        kind,
        field: name,
        value: item,
      })
    );
  });
