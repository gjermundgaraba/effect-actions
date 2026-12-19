import { isString } from "effect/Predicate";
import { definePlugin, defineRule } from "vite-plus/lint/plugins";
import type { Definition, ESTree, SourceCode } from "vite-plus/lint/plugins";

import { effectGlobals } from "./effect-globals.ts";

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

const isGlobalUndefined = (sourceCode: SourceCode, node: ESTree.Node) =>
  node.type === "Identifier" &&
  node.name === "undefined" &&
  variableOf(sourceCode, node)?.defs[0] === undefined;

const calledFunction = (sourceCode: SourceCode, callee: ESTree.Node) => {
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

const arrayOperation = (
  sourceCode: SourceCode,
  node: ESTree.CallExpression,
  member: "filter" | "flatMap"
) => {
  const called = calledFunction(sourceCode, node.callee);

  if (called?.member !== member) {
    return undefined;
  }

  const [first, second] = node.arguments;

  if (called.module === "Array") {
    return second
      ? { input: first, callback: second }
      : { input: undefined, callback: first };
  }

  return called.module === undefined &&
    node.callee.type === "MemberExpression" &&
    node.arguments.length === 1
    ? { input: node.callee.object, callback: first }
    : undefined;
};

const preferFilter = defineRule({
  create(context) {
    return {
      CallExpression(node) {
        const callback = arrayOperation(
          context.sourceCode,
          node,
          "flatMap"
        )?.callback;

        if (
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
            node: node.callee,
            message:
              "Use Array.filter to keep matching items, or partition if you need both groups.",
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

const returned = (fn: ESTree.Node | undefined) => {
  if (fn?.type !== "ArrowFunctionExpression" || fn.async) {
    return undefined;
  }

  if (fn.body.type !== "BlockStatement") {
    return fn.body;
  }

  const [only] = fn.body.body;

  return fn.body.body.length === 1 && only?.type === "ReturnStatement"
    ? only.argument
    : undefined;
};

const useNamedCombinators = defineRule({
  create(context) {
    const { sourceCode } = context;

    const isObjectCall = (call: ESTree.CallExpression, name: string) =>
      call.callee.type === "MemberExpression" &&
      !call.callee.computed &&
      call.callee.property.name === name &&
      call.callee.object.type === "Identifier" &&
      call.callee.object.name === "Object" &&
      variableOf(sourceCode, call.callee.object)?.defs[0] === undefined;

    const wraps = (handler: ESTree.Node | undefined, member: string) => {
      const result = returned(handler);
      const fn = result?.type === "CallExpression" ? result.callee : handler;

      const called = fn && calledFunction(sourceCode, fn);

      return called?.module === "Effect" && called.member === member;
    };

    const replacement = (node: ESTree.CallExpression) => {
      const last = node.arguments.at(-1);

      if (
        last?.type === "CallExpression" &&
        isObjectCall(node, "fromEntries")
      ) {
        const filter = arrayOperation(sourceCode, last, "filter");

        if (
          filter?.input?.type === "CallExpression" &&
          isObjectCall(filter.input, "entries") &&
          filter.callback?.type === "ArrowFunctionExpression" &&
          filter.callback.params.length === 1 &&
          filter.callback.params[0]?.type !== "RestElement"
        ) {
          return "Record.filter";
        }
      }

      if (last?.type !== "ObjectExpression" || last.properties.length !== 2) {
        return;
      }

      const called = calledFunction(sourceCode, node.callee);

      if (called?.member !== "match") {
        return;
      }

      const branch = (key: string) => {
        const found = last.properties.find(
          (p) =>
            p.type === "Property" &&
            !p.computed &&
            p.key.type === "Identifier" &&
            p.key.name === key
        );

        return found?.type === "Property" ? found.value : undefined;
      };

      if (
        called.module === "Result" &&
        wraps(branch("onFailure"), "fail") &&
        wraps(branch("onSuccess"), "succeed")
      ) {
        return "Effect.fromResult";
      }

      if (called.module !== "Option") {
        return;
      }

      const none = returned(branch("onNone"));
      const some = branch("onSome");

      if (!none || !some) {
        return;
      }

      const value = returned(some);

      if (
        none.type === "ArrayExpression" &&
        none.elements.length === 0 &&
        value?.type === "ArrayExpression" &&
        value.elements.length === 1 &&
        value.elements[0]?.type !== "SpreadElement"
      ) {
        return "Option.toArray";
      }

      if (none.type === "Literal" && none.value === null) {
        return "Option.getOrNull";
      }

      if (isGlobalUndefined(sourceCode, none)) {
        return "Option.getOrUndefined";
      }

      return undefined;
    };

    return {
      CallExpression(node) {
        const helper = replacement(node);

        if (helper !== undefined) {
          context.report({
            node,
            message:
              helper === "Record.filter"
                ? "Use Record.filter to select fields by value and key."
                : `Use ${helper} for this conversion, mapping the value or error first if needed.`,
          });
        }
      },
    };
  },
});

const preferDirectTypes = defineRule({
  create({ sourceCode, report }) {
    return {
      TSTypeAnnotation({ typeAnnotation }) {
        const node =
          typeAnnotation.type === "TSTypeReference" &&
          typeAnnotation.typeName.type === "Identifier" &&
          typeAnnotation.typeName.name === "NonNullable"
            ? typeAnnotation.typeArguments?.params[0]
            : typeAnnotation;

        if (node?.type !== "TSIndexedAccessType") {
          return;
        }

        const { objectType, indexType } = node;

        if (
          objectType.type !== "TSTypeReference" ||
          objectType.typeName.type !== "Identifier" ||
          objectType.typeArguments?.params.length !== 1 ||
          objectType.typeArguments.params[0]?.type !== "TSUnknownKeyword" ||
          indexType.type !== "TSLiteralType" ||
          indexType.literal.type !== "Literal" ||
          !isString(indexType.literal.value)
        ) {
          return;
        }

        const field = indexType.literal.value;

        if (field === "Type" || field === "Service") {
          return;
        }

        const binding = variableOf(sourceCode, objectType.typeName)?.defs[0];

        if (
          binding?.node.type !== "ClassDeclaration" &&
          binding?.node.type !== "TSInterfaceDeclaration" &&
          binding?.node.type !== "TSTypeAliasDeclaration" &&
          !(
            binding?.parent?.type === "ImportDeclaration" &&
            binding.parent.source.value.startsWith(".")
          )
        ) {
          return;
        }

        report({
          node,
          message: `Name the type of ${field} where ${objectType.typeName.name} is defined, or let TypeScript infer it.`,
        });
      },
    };
  },
});

const preferEffectArrayHelpers = defineRule({
  create(context) {
    return {
      BinaryExpression(node) {
        const { left, operator, right } = node;
        const reversed = left.type === "Literal";
        const length = reversed ? right : left;
        const count = reversed ? left : right;

        if (
          length.type !== "MemberExpression" ||
          length.computed ||
          length.property.name !== "length" ||
          length.object.type === "Literal" ||
          length.object.type === "TemplateLiteral" ||
          count.type !== "Literal"
        ) {
          return;
        }

        const zero =
          count.value === 0 &&
          (["===", "!==", "==", "!="].includes(operator) ||
            operator === (reversed ? "<" : ">") ||
            operator === (reversed ? ">=" : "<="));

        const one =
          count.value === 1 &&
          (operator === (reversed ? ">" : "<") ||
            operator === (reversed ? "<=" : ">="));

        if (zero || one) {
          context.report({
            node,
            message:
              "Use Effect's Array.isReadonlyArrayEmpty or Array.isReadonlyArrayNonEmpty to narrow the array. For strings use String.isEmpty or String.isNonEmpty.",
          });
        }
      },
    };
  },
});

const projectImportPrefixes = [
  "./",
  "../",
  "@gjermundgaraba/effect-actions/",
  "@gjermundgaraba/effect-actions-better-auth/",
];

const importModulesAsNamespaces = defineRule({
  create({ report }) {
    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        const [binding] = node.specifiers;

        if (
          !binding ||
          !projectImportPrefixes.some((prefix) => source.startsWith(prefix))
        ) {
          return;
        }

        const name = source.split("/").at(-1)?.replace(/\.js$/u, "");

        if (name === undefined || !/^[A-Z]\w*$/u.test(name)) {
          return;
        }

        if (
          binding.type !== "ImportNamespaceSpecifier" ||
          binding.local.name !== name
        ) {
          report({
            node,
            message: `Use import${node.importKind === "type" ? " type" : ""} * as ${name} from "${source}" so references keep the module name.`,
          });
        }
      },
    };
  },
});

const sharedNames = new Set([...effectGlobals, "Iterable", "Record", "Symbol"]);

const keepEffectImportNames = defineRule({
  create(context) {
    return {
      ImportDeclaration({ source, specifiers }) {
        if (source.value !== "effect" && !source.value.startsWith("effect/")) {
          return;
        }

        for (const specifier of specifiers) {
          const { local } = specifier;
          let name;

          if (specifier.type === "ImportSpecifier") {
            name =
              specifier.imported.type === "Identifier"
                ? specifier.imported.name
                : specifier.imported.value;
          } else if (specifier.type === "ImportNamespaceSpecifier") {
            name = source.value.split("/").at(-1);
          }

          if (
            name !== undefined &&
            sharedNames.has(name) &&
            local.name !== name
          ) {
            context.report({
              node: local,
              message: `Import ${name} under its Effect name so it is consistent across files.`,
            });
          }
        }
      },
    };
  },
});

const stepModules = new Set(["Array", "Effect", "Option", "Result", "Stream"]);

const unarySteps = new Set([
  "getOrUndefined",
  "getSomes",
  "orDie",
  "runHead",
  "unwrap",
]);

const binarySteps = new Set([
  "andThen",
  "as",
  "catchCause",
  "filter",
  "flatMap",
  "map",
  "mapError",
  "match",
  "matchCauseEffect",
  "matchEffect",
  "tap",
]);

const choosePipesByStepCount = defineRule({
  create({ sourceCode, report }) {
    const isStep = (node: ESTree.Node | undefined, piped = false) => {
      if (!node) {
        return false;
      }

      const call = node.type === "CallExpression" ? node : undefined;

      const { module, member } =
        calledFunction(sourceCode, call?.callee ?? node) ?? {};

      if (
        module === undefined ||
        member === undefined ||
        !stepModules.has(module)
      ) {
        return false;
      }

      const count = (call?.arguments.length ?? 0) + (piped ? 1 : 0);

      return count === 1
        ? unarySteps.has(member)
        : count === 2 && binarySteps.has(member);
    };

    const pipeOf = (node: ESTree.Node) => {
      if (node.type !== "CallExpression") {
        return undefined;
      }

      const { callee, arguments: args } = node;
      const called = calledFunction(sourceCode, callee);

      if (
        called?.module === "pipe" ||
        (called?.module === "Function" && called.member === "pipe")
      ) {
        const [subject, ...steps] = args;

        return { subject, steps };
      }

      return callee.type === "MemberExpression" && called?.member === "pipe"
        ? { subject: callee.object, steps: args }
        : undefined;
    };

    return {
      CallExpression(node) {
        const {
          callee,
          arguments: [first],
          parent,
        } = node;

        if (isStep(first) && isStep(node)) {
          report({
            node: callee,
            message: "Use one pipe to read these steps in execution order.",
          });

          return;
        }

        const pipe = pipeOf(node);

        if (!pipe?.subject || pipe.steps.length === 0) {
          return;
        }

        const { subject, steps } = pipe;

        const outer =
          parent.type === "MemberExpression" ? parent.parent : parent;

        if (pipeOf(subject) || pipeOf(outer)?.subject === node) {
          return;
        }

        if (
          isStep(subject) ||
          (parent.type === "CallExpression" &&
            parent.arguments[0] === node &&
            isStep(parent))
        ) {
          report({
            node: callee,
            message: "Include the adjacent step in this pipe.",
          });

          return;
        }

        const [step] = steps;

        if (
          steps.length === 1 &&
          subject.loc.start.line === subject.loc.end.line &&
          step &&
          isStep(step, true)
        ) {
          report({
            node: step,
            message: "Call this one step directly with the value first.",
          });
        }
      },
    };
  },
});

const constrainMatchResultsOnce = defineRule({
  create({ sourceCode, report }) {
    const isTagMatch = (callee: ESTree.Node) => {
      if (callee.type === "CallExpression") {
        const factory = calledFunction(sourceCode, callee.callee);

        return factory?.module === "Match" && factory.member === "typeTags";
      }

      const called = calledFunction(sourceCode, callee);

      return (
        called?.member === "$match" ||
        (called?.module === "Match" &&
          (called.member === "valueTags" ||
            called.member === "tags" ||
            called.member === "tagsExhaustive"))
      );
    };

    return {
      ObjectExpression(node) {
        const call = node.parent;

        if (
          call.type !== "CallExpression" ||
          call.arguments.at(-1) !== node ||
          !isTagMatch(call.callee)
        ) {
          return;
        }

        const results = new Set<string>();

        for (const property of node.properties) {
          if (
            property.type !== "Property" ||
            (property.value.type !== "ArrowFunctionExpression" &&
              property.value.type !== "FunctionExpression") ||
            !property.value.returnType
          ) {
            continue;
          }

          const annotation = property.value.returnType.typeAnnotation;

          const result = JSON.stringify(
            sourceCode.getTokens(annotation).map((token) => token.value)
          );

          if (results.has(result)) {
            report({
              node: annotation,
              message:
                "Set the result type once on the match or its handler contract, for example with Match.typeTags<Input, Result>(). Let the branches infer it.",
            });

            return;
          }

          results.add(result);
        }
      },
    };
  },
});

const tagField = (field: ESTree.Node) =>
  (field.type === "Property" || field.type === "TSPropertySignature") &&
  !field.computed &&
  field.key.type === "Identifier" &&
  field.key.name === "_tag";

const variantTag = (member: ESTree.Node) => {
  if (member.type !== "TSTypeLiteral") {
    return undefined;
  }

  const field = member.members.find(tagField);

  const type =
    field?.type === "TSPropertySignature" && !field.optional
      ? field.typeAnnotation?.typeAnnotation
      : undefined;

  return type?.type === "TSLiteralType" &&
    type.literal.type === "Literal" &&
    isString(type.literal.value)
    ? type.literal.value
    : undefined;
};

const deriveTaggedConstructors = defineRule({
  create({ sourceCode, report }) {
    return {
      ObjectExpression(node) {
        if (
          node.parent.type !== "ReturnStatement" &&
          node.parent.type !== "ArrowFunctionExpression"
        ) {
          return;
        }

        const tag = node.properties.find(tagField);

        if (
          tag?.type !== "Property" ||
          tag.value.type !== "Literal" ||
          !isString(tag.value.value)
        ) {
          return;
        }

        const fn = sourceCode.getScope(node).variableScope.block;

        if (!("returnType" in fn) || !fn.returnType) {
          return;
        }

        const result = fn.returnType.typeAnnotation;

        const alternatives =
          result.type === "TSUnionType" ? result.types : [result];

        for (const type of alternatives) {
          if (
            type.type !== "TSTypeReference" ||
            type.typeName.type !== "Identifier"
          ) {
            continue;
          }

          const alias = variableOf(sourceCode, type.typeName)?.defs.find(
            (def) => def.node.type === "TSTypeAliasDeclaration"
          )?.node;

          if (
            alias?.type !== "TSTypeAliasDeclaration" ||
            alias.typeAnnotation.type !== "TSUnionType"
          ) {
            continue;
          }

          const tags = new Set(alias.typeAnnotation.types.map(variantTag));

          if (!tags.has(undefined) && tags.has(tag.value.value)) {
            report({
              node: tag,
              message: `Use a constructor for ${type.typeName.name} from its schema or Data.taggedEnum instead of repeating the _tag.`,
            });

            return;
          }
        }
      },
    };
  },
});

const dispatchUnionsExhaustively = defineRule({
  create({ report }) {
    return {
      SwitchStatement({ discriminant }) {
        report({
          node: discriminant,
          message:
            "Replace switch with an exhaustive matcher such as Match.valueTags for a tagged union. For a partial match, name the fallback.",
        });
      },
    };
  },
});

const representMissingLookupsExplicitly = defineRule({
  create({ sourceCode, report }) {
    return {
      CallExpression(node) {
        const called = calledFunction(sourceCode, node.callee);

        if (
          called?.module !== "Option" ||
          (called.member !== "getOrUndefined" && called.member !== "getOrNull")
        ) {
          return;
        }

        const compared = (value: ESTree.Node) => {
          const comparison = value.parent;

          if (
            comparison?.type !== "BinaryExpression" ||
            (comparison.operator !== "===" && comparison.operator !== "!==")
          ) {
            return false;
          }

          const other =
            comparison.left === value ? comparison.right : comparison.left;

          return called.member === "getOrNull"
            ? other.type === "Literal" && other.value === null
            : isGlobalUndefined(sourceCode, other);
        };

        const { parent } = node;

        if (
          compared(node) ||
          (parent.type === "VariableDeclarator" &&
            parent.id.type === "Identifier" &&
            parent.parent.type === "VariableDeclaration" &&
            parent.parent.kind === "const" &&
            sourceCode
              .getDeclaredVariables(parent)[0]
              ?.references.some(({ identifier }) => compared(identifier)) ===
              true)
        ) {
          report({
            node,
            message:
              "Check the Option with Option.isNone or Option.isSome before unwrapping it so a present value stays distinct from a missing one.",
          });
        }
      },
    };
  },
});

const optionInputs = new Map([
  ["getOrElse", 2],
  ["getOrNull", 1],
  ["getOrUndefined", 1],
  ["isNone", 1],
  ["isSome", 1],
  ["match", 2],
]);

const optionOutputs = new Map([
  ["Option.none", 0],
  ["Option.some", 1],
  ["Option.fromNullishOr", 1],
  ["Option.fromUndefinedOr", 1],
  ["Option.map", 2],
  ["Option.flatMap", 2],
  ["Option.filter", 2],
  ["Array.findFirst", 2],
  ["Array.findFirstIndex", 2],
  ["Array.findLast", 2],
  ["Array.findLastIndex", 2],
  ["Context.getOption", 2],
]);

const nameOptionBindingsMaybe = defineRule({
  create({ sourceCode, report }) {
    const seen = new Set<ESTree.Node>();

    const isOptionGuard = (id: ESTree.Node) => {
      const call = id.parent;

      if (call?.type !== "CallExpression" || call.arguments[0] !== id) {
        return false;
      }

      const guard = calledFunction(sourceCode, call.callee);

      return guard?.module === "Option" && guard.member === "isOption";
    };

    const check = (id: Extract<ESTree.Node, { type: "Identifier" }>) => {
      if (/^maybe[A-Z]/u.test(id.name) || seen.has(id)) {
        return;
      }

      seen.add(id);
      report({
        node: id,
        message:
          "Prefix this Option binding with maybe and a domain name, such as maybeUser. Use the plain name for the value inside.",
      });
    };

    return {
      TSTypeAnnotation({ typeAnnotation, parent }) {
        if (
          parent.type !== "Identifier" ||
          typeAnnotation.type !== "TSTypeReference"
        ) {
          return;
        }

        const { typeName } = typeAnnotation;

        const owner =
          typeName.type === "TSQualifiedName" ? typeName.left : typeName;

        const binding = effectImport(variableOf(sourceCode, owner)?.defs[0]);

        if (
          binding?.module === "Option" &&
          (typeName.type === "TSQualifiedName"
            ? typeName.right.name === "Option"
            : binding.member === "Option")
        ) {
          check(parent);
        }
      },
      CallExpression(node) {
        const called = calledFunction(sourceCode, node.callee);

        if (called?.module === undefined || called.member === undefined) {
          return;
        }

        const { parent, arguments: args } = node;

        if (
          called.module === "Option" &&
          optionInputs.get(called.member) === args.length &&
          args[0]?.type === "Identifier"
        ) {
          const variable = variableOf(sourceCode, args[0]);
          const binding = variable?.defs[0];

          if (
            (binding?.type === "Variable" || binding?.type === "Parameter") &&
            binding.name.type === "Identifier" &&
            !binding.name.typeAnnotation &&
            variable &&
            !variable.references.some(({ identifier }) =>
              isOptionGuard(identifier)
            )
          ) {
            check(binding.name);
          }
        }

        const yielded = parent.type === "YieldExpression" && parent.delegate;
        const declaration = yielded ? parent.parent : parent;

        if (
          declaration.type !== "VariableDeclarator" ||
          declaration.id.type !== "Identifier" ||
          declaration.id.typeAnnotation ||
          declaration.init !== (yielded ? parent : node)
        ) {
          return;
        }

        const returnsOption = yielded
          ? called.module === "Effect" &&
            (called.member === "serviceOption" || called.member === "option")
          : optionOutputs.get(`${called.module}.${called.member}`) ===
            args.length;

        if (returnsOption) {
          check(declaration.id);
        }
      },
    };
  },
});

const taggedEnumCall = (sourceCode: SourceCode, value: ESTree.Node) => {
  let call = value;

  if (value.type === "Identifier") {
    const owner = variableOf(sourceCode, value)?.defs.find(
      (def) => def.type === "Variable"
    )?.node;

    if (
      owner?.type !== "VariableDeclarator" ||
      owner.id.type !== "Identifier" ||
      !owner.init
    ) {
      return undefined;
    }

    call = owner.init;
  }

  if (call.type !== "CallExpression") {
    return undefined;
  }

  const factory = calledFunction(sourceCode, call.callee);

  return factory?.module === "Data" && factory.member === "taggedEnum"
    ? call
    : undefined;
};

const qualifyVariantConstructors = defineRule({
  create({ sourceCode, report }) {
    const check = (key: ESTree.Node, computed: boolean) => {
      const literal = key.type === "Literal" ? key.value : undefined;
      const name = key.type === "Identifier" && !computed ? key.name : literal;

      if (isString(name) && name !== "$is" && name !== "$match") {
        report({
          node: key,
          message: `Keep ${name} on its tagged union. Call the constructor through the union at the point of use.`,
        });
      }
    };

    return {
      VariableDeclarator({ id, init }) {
        if (
          id.type === "ObjectPattern" &&
          init &&
          taggedEnumCall(sourceCode, init)
        ) {
          for (const field of id.properties) {
            if (field.type === "Property") {
              check(field.key, field.computed);
            }
          }
        }

        if (
          id.type === "Identifier" &&
          init?.type === "MemberExpression" &&
          taggedEnumCall(sourceCode, init.object)
        ) {
          check(init.property, init.computed);
        }
      },
    };
  },
});

const preferUnionVariantGuards = defineRule({
  create({ sourceCode, report }) {
    return {
      BinaryExpression(node) {
        const { left, operator, right } = node;

        if (operator !== "===" && operator !== "!==") {
          return;
        }

        const [access, tag] =
          left.type === "Literal" ? [right, left] : [left, right];

        if (
          access.type !== "MemberExpression" ||
          access.computed ||
          access.property.name !== "_tag" ||
          access.object.type !== "Identifier" ||
          tag.type !== "Literal" ||
          !isString(tag.value)
        ) {
          return;
        }

        const binding = variableOf(sourceCode, access.object)?.defs[0]?.name;

        const type =
          binding?.type === "Identifier"
            ? binding.typeAnnotation?.typeAnnotation
            : undefined;

        if (
          type?.type !== "TSTypeReference" ||
          type.typeName.type !== "Identifier"
        ) {
          return;
        }

        const factory = taggedEnumCall(sourceCode, type.typeName);

        if (!factory || factory.range[1] > node.range[0]) {
          return;
        }

        const union = variableOf(sourceCode, type.typeName);
        let scope = sourceCode.getScope(node);

        while (scope.upper && !scope.set.has(type.typeName.name)) {
          scope = scope.upper;
        }

        if (scope.set.get(type.typeName.name) !== union) {
          return;
        }

        const model = factory.typeArguments?.params[0];

        if (
          model?.type === "TSTypeReference" &&
          variableOf(sourceCode, model.typeName) === union
        ) {
          const guard = `${type.typeName.name}.$is(${sourceCode.getText(tag)})(${access.object.name})`;

          report({
            node,
            message: `Use ${operator === "!==" ? "!" : ""}${guard} to check this variant.`,
          });
        }
      },
    };
  },
});

export default definePlugin({
  meta: { name: "effect-actions" },
  rules: {
    "choose-pipes-by-step-count": choosePipesByStepCount,
    "constrain-match-results-once": constrainMatchResultsOnce,
    "derive-tagged-constructors": deriveTaggedConstructors,
    "dispatch-unions-exhaustively": dispatchUnionsExhaustively,
    "import-modules-as-namespaces": importModulesAsNamespaces,
    "keep-effect-import-names": keepEffectImportNames,
    "name-option-bindings-maybe": nameOptionBindingsMaybe,
    "named-parameters": namedParameters,
    "no-literal-failures": noLiteralFailures,
    "no-predicate-mutation": noPredicateMutation,
    "prefer-direct-types": preferDirectTypes,
    "prefer-effect-array-helpers": preferEffectArrayHelpers,
    "prefer-filter": preferFilter,
    "prefer-union-variant-guards": preferUnionVariantGuards,
    "qualify-variant-constructors": qualifyVariantConstructors,
    "represent-missing-lookups-explicitly": representMissingLookupsExplicitly,
    "use-named-combinators": useNamedCombinators,
  },
});
