import { definePlugin, defineRule } from "vite-plus/lint/plugins";
import type {
  Definition,
  ESTree,
  Reference,
  Scope,
  SourceCode,
} from "vite-plus/lint/plugins";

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

const effectBinding = (
  sourceCode: SourceCode,
  target: ESTree.IdentifierReference
) =>
  effectImport(
    sourceCode
      .getScope(target)
      .references.find(({ identifier }) => identifier === target)?.resolved
      ?.defs[0]
  );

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

      const binding = effectBinding(context.sourceCode, target);

      return (
        binding !== undefined &&
        failureModules.has(binding.module) &&
        binding.member === (direct ? "fail" : undefined)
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

const predicates = new Set([
  "every",
  "filter",
  "find",
  "findFirst",
  "findFirstIndex",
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

const mutationOf = (ref: Reference, scope: Scope) => {
  if (ref.from.variableScope !== scope) {
    return undefined;
  }

  if (ref.isWrite() && ref.resolved?.scope !== scope) {
    return ref.identifier;
  }

  let target: ESTree.Node = ref.identifier;

  while (
    target.parent.type === "MemberExpression" &&
    target.parent.object === target
  ) {
    target = target.parent;
  }

  if (target.type !== "MemberExpression") {
    return undefined;
  }

  const { parent } = target;

  if (
    (parent.type === "AssignmentExpression" && parent.left === target) ||
    parent.type === "UpdateExpression" ||
    (parent.type === "UnaryExpression" && parent.operator === "delete")
  ) {
    return target;
  }

  if (
    parent.type === "CallExpression" &&
    parent.callee === target &&
    !target.computed &&
    mutators.has(target.property.name) &&
    !effectImport(ref.resolved?.defs[0])
  ) {
    return target;
  }

  return undefined;
};

const noPredicateMutation = defineRule({
  create(context) {
    return {
      CallExpression({ callee, arguments: args }) {
        if (
          callee.type !== "MemberExpression" ||
          callee.computed ||
          !predicates.has(callee.property.name)
        ) {
          return;
        }

        const fn = args.find(
          (arg) =>
            arg.type === "ArrowFunctionExpression" ||
            arg.type === "FunctionExpression"
        );

        if (!fn) {
          return;
        }

        if (
          callee.property.name === "some" &&
          callee.object.type === "Identifier" &&
          effectBinding(context.sourceCode, callee.object)?.module === "Option"
        ) {
          return;
        }

        const scope = context.sourceCode.getScope(fn);

        const parameters = context.sourceCode
          .getDeclaredVariables(fn)
          .flatMap((param) => param.references);

        for (const ref of [...scope.through, ...parameters]) {
          const target = mutationOf(ref, scope);

          if (target) {
            context.report({
              node: target,
              message:
                "Move this mutation outside the predicate so the result does not depend on evaluation order.",
            });
          }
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
