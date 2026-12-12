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

const failureModules = new Set(["Effect", "Stream", "Result"]);

const isLiteralFailure = (node: ESTree.Node): boolean => {
  if (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression") {
    return isLiteralFailure(node.expression);
  }

  return (
    node.type === "Literal" ||
    node.type === "TemplateLiteral" ||
    (node.type === "UnaryExpression" &&
      (node.operator === "-" || node.operator === "+") &&
      node.argument.type === "Literal")
  );
};

const noLiteralFailures = defineRule({
  create(context) {
    const isFail = (callee: ESTree.CallExpression["callee"]) => {
      const direct = callee.type === "Identifier";

      if (
        !direct &&
        (callee.type !== "MemberExpression" ||
          callee.computed ||
          callee.property.name !== "fail")
      ) {
        return false;
      }

      const target = direct ? callee : callee.object;

      if (target.type !== "Identifier") {
        return false;
      }

      const binding = context.sourceCode
        .getScope(target)
        .references.find(({ identifier }) => identifier === target)?.resolved
        ?.defs[0];

      if (
        binding?.type !== "ImportBinding" ||
        binding.parent?.type !== "ImportDeclaration"
      ) {
        return false;
      }

      const source = binding.parent.source.value;

      const imported =
        binding.node.type === "ImportSpecifier" &&
        binding.node.imported.type === "Identifier"
          ? binding.node.imported.name
          : undefined;

      if (source === "effect") {
        return (
          !direct && imported !== undefined && failureModules.has(imported)
        );
      }

      return (
        source.startsWith("effect/") &&
        failureModules.has(source.slice("effect/".length)) &&
        (direct
          ? imported === "fail"
          : binding.node.type === "ImportNamespaceSpecifier")
      );
    };

    return {
      CallExpression({ callee, arguments: [reason] }) {
        if (reason && isLiteralFailure(reason) && isFail(callee)) {
          context.report({
            node: reason,
            message:
              "Fail with a tagged error so callers can distinguish the reason by its tag.",
          });
        }
      },
    };
  },
});

const preferFilter = defineRule({
  create(context) {
    return {
      CallExpression({ callee, arguments: [callback] }) {
        if (
          callee.type !== "MemberExpression" ||
          callee.computed ||
          callee.property.name !== "flatMap" ||
          callback?.type !== "ArrowFunctionExpression" ||
          callback.async ||
          callback.body.type !== "ConditionalExpression"
        ) {
          return;
        }

        const [item] = callback.params;
        const { consequent, alternate } = callback.body;

        if (
          item?.type !== "Identifier" ||
          consequent.type !== "ArrayExpression" ||
          alternate.type !== "ArrayExpression"
        ) {
          return;
        }

        const kept = [...consequent.elements, ...alternate.elements];

        if (
          kept.length === 1 &&
          kept[0]?.type === "Identifier" &&
          kept[0].name === item.name
        ) {
          context.report({
            node: callee.property,
            message:
              "Use filter to keep matching items, or partition if you need both groups.",
          });
        }
      },
    };
  },
});

export default definePlugin({
  meta: { name: "effect-actions" },
  rules: {
    "named-parameters": namedParameters,
    "no-literal-failures": noLiteralFailures,
    "prefer-filter": preferFilter,
  },
});
