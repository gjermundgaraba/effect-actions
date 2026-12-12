import { Array, SchemaAST } from "effect";

export const suspensionChain = (
  ast: SchemaAST.AST
): Array.NonEmptyReadonlyArray<SchemaAST.AST> =>
  SchemaAST.isSuspend(ast) ? [ast, ...suspensionChain(ast.thunk())] : [ast];

export const unsuspended = (ast: SchemaAST.AST): SchemaAST.AST =>
  Array.lastNonEmpty(suspensionChain(ast));

export const members = (ast: SchemaAST.AST): readonly SchemaAST.AST[] => {
  const resolved = unsuspended(ast);

  return SchemaAST.isUnion(resolved)
    ? Array.flatMap(resolved.types, members)
    : [resolved];
};

export const literalValues = (ast: SchemaAST.AST): readonly unknown[] => {
  if (SchemaAST.isLiteral(ast)) {
    return [ast.literal];
  }

  return SchemaAST.isEnum(ast)
    ? Array.map(ast.enums, ([, value]) => value)
    : [undefined];
};
