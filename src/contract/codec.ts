import { Schema } from "effect";

export type Codec = Schema.Codec<unknown>;

export type ErasedValue = Codec["Type"];

export type Fields = Readonly<Record<string, Codec>>;

export const NoInput = Schema.Record(Schema.String, Schema.Never);

export type CodecOf<S extends Codec | Fields> = S extends Codec
  ? S
  : S extends Schema.Struct.Fields
    ? keyof S extends never
      ? typeof NoInput
      : Extract<Schema.Struct<S>, Codec>
    : never;

export const codecOf = (schema: Codec | Fields): Codec => {
  if (Schema.isSchema(schema)) {
    return schema;
  }

  return Reflect.ownKeys(schema).length === 0 ? NoInput : Schema.Struct(schema);
};
