import { Schema } from "effect";
import type { SchemaAST } from "effect";

const mediaKindAnnotation = "effect-actions/media";

export type Kind = "image";

export const Media = Schema.Struct({
  data: Schema.Uint8Array,
  mimeType: Schema.String,
});

/**
 * An image, a media field of a success: `{ data: Uint8Array, mimeType: string }`, `mimeType` such
 * as `image/png`. A top-level field of a struct success, one, optional, or a required array, the
 * whole success, one or an array, or a member of a union success whose other members encode to a
 * string, such as a tool answering a file's text or its image: an MCP tool lifts it into an image block of its own, a toolkit tool
 * into a file part of what its model reads, and every other surface sends it as JSON, the bytes in
 * base64. `ActionMcp` refuses it anywhere else, and a toolkit sends it there in the JSON.
 *
 * **Gotchas**
 *
 * - A media field's own `description` reaches no model: describe the image in the action's `description`.
 */
export const Image = Media.annotate({ [mediaKindAnnotation]: "image" });

export const isMarked = (ast: SchemaAST.AST): boolean =>
  ast.annotations?.[mediaKindAnnotation] === "image";

export const kindOf = (ast: SchemaAST.AST): Kind | undefined =>
  isMarked(ast) && ast.encoding === undefined ? "image" : undefined;
