import { definePlugin, defineRule } from "vite-plus/lint/plugins";
import type { Definition, ESTree, SourceCode } from "vite-plus/lint/plugins";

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

const effectImport = (binding: Definition | undefined) => {
  if (
    binding?.type !== "ImportBinding" ||
    binding.parent?.type !== "ImportDeclaration"
  ) {
    return undefined;
  }

  const source = binding.parent.source.value;

  const imported =
    binding.node.type === "ImportSpecifier" &&
    binding.node.imported.type === "Identifier"
      ? binding.node.imported.name
      : undefined;

  if (source === "effect" && imported !== undefined) {
    return { module: imported, member: undefined };
  }

  if (
    source.startsWith("effect/") &&
    (imported !== undefined || binding.node.type === "ImportNamespaceSpecifier")
  ) {
    return { module: source.slice("effect/".length), member: imported };
  }

  return undefined;
};

const variableOf = (sourceCode: SourceCode, target: ESTree.Node) =>
  sourceCode
    .getScope(target)
    .references.find(({ identifier }) => identifier === target)?.resolved;

const calledFunction = (
  sourceCode: SourceCode,
  callee: ESTree.CallExpression["callee"]
) => {
  if (callee.type === "Identifier") {
    return effectImport(variableOf(sourceCode, callee)?.defs[0]);
  }

  if (callee.type !== "MemberExpression" || callee.computed) {
    return undefined;
  }

  const binding =
    callee.object.type === "Identifier"
      ? effectImport(variableOf(sourceCode, callee.object)?.defs[0])
      : undefined;

  return {
    module: binding?.member === undefined ? binding?.module : undefined,
    member: callee.property.name,
  };
};

const noLiteralFailures = defineRule({
  create(context) {
    return {
      CallExpression({ callee, arguments: [reason] }) {
        if (!reason || !isLiteralFailure(reason)) {
          return;
        }

        const called = calledFunction(context.sourceCode, callee);

        if (
          called?.member === "fail" &&
          called.module !== undefined &&
          failureModules.has(called.module)
        ) {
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

const predicates = new Set([
  "every",
  "filter",
  "find",
  "findFirst",
  "findFirstIndex",
  "findFirstWithIndex",
  "findIndex",
  "findLast",
  "findLastIndex",
  "some",
]);

const mutators = new Set([
  "add",
  "clear",
  "copyWithin",
  "delete",
  "fill",
  "pop",
  "push",
  "reverse",
  "set",
  "shift",
  "sort",
  "splice",
  "unshift",
]);

const noPredicateMutation = defineRule({
  create({ sourceCode, report }) {
    const check = (target: ESTree.Node) => {
      const scope = sourceCode.getScope(target).variableScope;
      const fn = scope.block;

      if (
        (fn.type !== "ArrowFunctionExpression" &&
          fn.type !== "FunctionExpression") ||
        fn.parent.type !== "CallExpression" ||
        !fn.parent.arguments.includes(fn)
      ) {
        return;
      }

      const called = calledFunction(sourceCode, fn.parent.callee);

      if (
        called?.member === undefined ||
        !predicates.has(called.member) ||
        (called.module === "Option" && called.member === "some")
      ) {
        return;
      }

      let root = target;

      while (root.type === "MemberExpression") {
        root = root.object;
      }

      if (root.type === "Identifier") {
        const variable = variableOf(sourceCode, root);
        const binding = variable?.defs[0];

        if (
          effectImport(binding) ||
          (variable?.scope.variableScope === scope &&
            (root === target || binding?.type !== "Parameter"))
        ) {
          return;
        }
      } else if (root.type !== "ThisExpression") {
        return;
      }

      report({
        node: target,
        message:
          "Move this mutation outside the predicate so the result does not depend on evaluation order.",
      });
    };

    return {
      AssignmentExpression({ left }) {
        check(left);
      },
      UpdateExpression({ argument }) {
        check(argument);
      },
      UnaryExpression({ argument, operator }) {
        if (operator === "delete") {
          check(argument);
        }
      },
      CallExpression({ callee }) {
        if (
          callee.type === "MemberExpression" &&
          !callee.computed &&
          mutators.has(callee.property.name)
        ) {
          check(callee);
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
    "no-predicate-mutation": noPredicateMutation,
    "prefer-filter": preferFilter,
  },
});
