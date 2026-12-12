import { definePlugin, defineRule } from "vite-plus/lint/plugins";
import type { ESTree } from "vite-plus/lint/plugins";

const namedParameters = defineRule({
  create(context) {
    const check = (fn: ESTree.Function | ESTree.ArrowFunctionExpression) => {
      if (fn.params.length < 3) {
        return;
      }

      if (fn.type === "FunctionDeclaration") {
        if (
          context.sourceCode
            .getDeclaredVariables(fn)
            .some((variable) => variable.defs.length > 1)
        ) {
          return;
        }
      } else if (
        fn.parent.type !== "VariableDeclarator" ||
        fn.parent.id.typeAnnotation
      ) {
        return;
      }

      const first = new Map<string, string>();

      for (const param of fn.params.slice(1)) {
        const binding = param.type === "AssignmentPattern" ? param.left : param;

        if (binding.type !== "Identifier") {
          continue;
        }

        const kind = binding.typeAnnotation?.typeAnnotation.type;

        if (
          kind !== "TSStringKeyword" &&
          kind !== "TSNumberKeyword" &&
          kind !== "TSBooleanKeyword"
        ) {
          continue;
        }

        const previous = first.get(kind);

        if (previous !== undefined) {
          context.report({
            node: binding,
            message: `Pass "${previous}" and "${binding.name}" as named fields so callers cannot swap them silently.`,
          });

          return;
        }

        first.set(kind, binding.name);
      }
    };

    return {
      ArrowFunctionExpression: check,
      FunctionDeclaration: check,
      FunctionExpression: check,
    };
  },
});

export default definePlugin({
  meta: { name: "effect-actions" },
  rules: { "named-parameters": namedParameters },
});
