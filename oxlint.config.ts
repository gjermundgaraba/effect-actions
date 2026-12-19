import { config } from "@clanker-stuff/oxlint-config";

import { effectGlobals } from "./tools/oxlint/effect-globals.ts";

const sourceOrLintProbe = (glob: string) => [
  glob,
  `tools/oxlint/tests/probe-*/*/${glob}`,
];

const packageNameImport = {
  message: "Source imports source by relative path.",
  regex: "^@gjermundgaraba/effect-actions",
};

const anyRelativeImport = ["./**", "../**"];

const sharedPrivateFiles = [
  "authentication/provider.js",
  "authentication/refusal.js",
  "rpc/client.js",
  "rpc/server.js",
  "rpc/wire.js",
  "stdio/console.js",
];

const lintingProbes = process.env["LINT_PROBE"] !== undefined;

const lint: ReturnType<typeof config> = config({
  env: { browser: false },
  jsPlugins: ["./tools/oxlint/plugin.ts"],
  testBlocks: [
    "it.effect",
    "it.effect.prop",
    "it.live",
    "it.live.prop",
    "it.prop",
  ],
  expectBlocks: ["it.effect.each"],
  assertFunctions: ["runScenario"],
  ignorePatterns: lintingProbes ? [] : ["tools/oxlint/tests/probe-*/**"],
  overrides: [
    {
      files: [
        ...sourceOrLintProbe("src/**/*.ts"),
        ...sourceOrLintProbe("packages/*/src/**/*.ts"),
      ],
      rules: {
        "effect-actions/choose-pipes-by-step-count": "warn",
        "effect-actions/constrain-match-results-once": "error",
        "effect-actions/derive-tagged-constructors": "error",
        "effect-actions/dispatch-unions-exhaustively": "error",
        "effect-actions/import-modules-as-namespaces": "error",
        "effect-actions/keep-effect-import-names": "error",
        "effect-actions/name-option-bindings-maybe": "error",
        "effect-actions/named-parameters": "error",
        "effect-actions/no-literal-failures": "error",
        "effect-actions/no-predicate-mutation": "error",
        "effect-actions/prefer-direct-types": "error",
        "effect-actions/prefer-effect-array-helpers": "error",
        "effect-actions/prefer-filter": "warn",
        "effect-actions/prefer-union-variant-guards": "error",
        "effect-actions/qualify-variant-constructors": "error",
        "effect-actions/represent-missing-lookups-explicitly": "error",
        "effect-actions/use-named-combinators": "warn",
        "effecttsgo/prefer-effect-array": "error",
        "effecttsgo/yield-in-call-argument": "error",
        "no-restricted-globals": [
          "error",
          ...effectGlobals.map((name) => ({
            name,
            message: `Use globalThis.${name} for the native value so ${name} is reserved for Effect.`,
          })),
        ],
      },
    },
    { env: { browser: true }, files: ["**/src/browser.ts"] },
    {
      files: [
        "src/cli/{ActionCli,commands}.ts",
        "src/contract/{Action,call,client,options,watch}.ts",
        "src/http/{ActionHttp,client}.ts",
        "src/mcp/{ActionMcp,client}.ts",
        "src/rpc/ActionRpc.ts",
        "src/toolkit/ActionToolkit.ts",
      ],
      rules: {
        "typescript/ban-types": "off",
        "typescript/no-empty-object-type": "off",
      },
    },
    {
      files: [
        "src/authentication/provider.ts",
        "src/cli/commands.ts",
        "src/contract/dispatch.ts",
      ],
      rules: { "typescript/method-signature-style": "off" },
    },
    {
      files: ["src/cli/commands.ts"],
      rules: { "typescript/no-invalid-void-type": "off" },
    },
    {
      files: [
        "tests/guarantees/types.test-d.ts",
        "tests/http/stream-types.test-d.ts",
      ],
      rules: { "typescript/no-invalid-void-type": "off" },
    },
    {
      files: ["src/cli/commands.ts", "src/contract/reported.ts"],
      rules: { "unicorn/custom-error-definition": "off" },
    },
    {
      files: ["src/contract/Action.ts"],
      rules: { "typescript/consistent-type-definitions": "off" },
    },
    {
      files: ["src/contract/Action.ts", "src/webhook/Webhook.ts"],
      rules: { "unicorn/prefer-type-error": "off" },
    },
    {
      files: ["src/contract/errors.ts"],
      rules: { "require-unicode-regexp": "off" },
    },
    {
      files: ["src/contract/{push,subscribe}.ts"],
      rules: { "typescript/no-unnecessary-type-parameters": "off" },
    },
    {
      files: [
        "src/webhook/{address,subscriptions,Webhook}.ts",
        "examples/{build-events,kitchen-sink}/src/server.ts",
        "examples/build-events/test/support/memory.ts",
        "examples/kitchen-sink/test/support/services.ts",
        "tests/support/webhook.ts",
        "tests/webhook/{delivery,mcp,persist}.test.ts",
        "tests/webhook/webhook-types.test-d.ts",
      ],
      rules: { "effecttsgo/experimental-api-usage": "off" },
    },
    {
      files: [
        "src/authentication/Authentication.ts",
        "src/cli/ActionCli.ts",
        "src/contract/{Action,call,caller,client,dispatch,feed,idempotency,implementation,memo,push,serving,webhooks}.ts",
        "src/entity/{ActionEntity,webhooks}.ts",
        "src/http/{ActionHttp,client,events,streamed,watch}.ts",
        "src/mcp/{ActionMcp,bridge,client,reply,watch}.ts",
        "src/rpc/{ActionRpc,client,server,watch,wire}.ts",
        "src/testing/Testing.ts",
        "src/toolkit/ActionToolkit.ts",
        "src/webhook/subscriptions.ts",
      ],
      rules: { "effecttsgo/any-unknown-in-error-context": "off" },
    },
    {
      files: [
        "tests/cli/cli-types.test-d.ts",
        "tests/contract/{client-types,contract-types}.test-d.ts",
        "tests/contract/client.test.ts",
        "tests/guarantees/bindings.test.ts",
        "tests/guarantees/types.test-d.ts",
        "tests/mcp/events.test.ts",
        "tests/mcp/mcp-types.test-d.ts",
        "tests/rpc/rpc-types.test-d.ts",
        "tests/rpc/rpc.test.ts",
      ],
      rules: { "effecttsgo/any-unknown-in-error-context": "off" },
    },
    {
      files: ["src/cli/commands.ts"],
      rules: { "promise/no-promise-in-callback": "off" },
    },
    {
      files: [
        "src/webhook/subscriptions.ts",
        "tests/authentication/authentication.test.ts",
      ],
      rules: { "promise/valid-params": "off" },
    },
    {
      files: [
        "tests/mcp/{events,stdio}.test.ts",
        "tests/support/stdio-host.ts",
      ],
      rules: { "unicorn/no-array-for-each": "off" },
    },
    {
      files: ["src/http/streamed.ts", "src/rpc/server.ts"],
      rules: { "effecttsgo/unsafe-effect-type-assertion": "off" },
    },
    {
      files: ["src/contract/webhooks.ts"],
      rules: { "effecttsgo/leaking-requirements": "off" },
    },
    {
      files: [
        "examples/live-rpc/{src/browser,test/chat/chat.test,test/routes.test}.ts",
      ],
      rules: { "unicorn/require-post-message-target-origin": "off" },
    },
    {
      files: [
        "scripts/package-consumer/index.ts",
        "tests/contract/{client,event,tracing}.test.ts",
        "tests/guarantees/{builds.model,registration}.test.ts",
        "tests/toolkit/toolkit.test.ts",
      ],
      rules: { "effecttsgo/missing-effect-context": "off" },
    },
    {
      files: [
        "scripts/package-consumer/index.ts",
        "tests/authentication/authentication.test.ts",
        "tests/contract/client.test.ts",
        "tests/guarantees/{defects,registration}.test.ts",
        "tests/rpc/rpc.test.ts",
      ],
      rules: { "effecttsgo/missing-effect-error": "off" },
    },
    {
      files: ["**/*.test-d.ts"],
      rules: {
        "effecttsgo/floating-effect": "off",
        "effecttsgo/missing-effect-context": "off",
        "effecttsgo/missing-effect-error": "off",
        "effecttsgo/missing-layer-context": "off",
      },
    },
    {
      files: ["tests/mcp/stdio.test.ts"],
      rules: { "require-unicode-regexp": "off" },
    },
    {
      files: ["tests/http/api.test.ts"],
      rules: { "typescript/no-inferrable-types": "off" },
    },
    {
      files: ["tests/cli/cli.test.ts"],
      rules: {
        "anti-slop/no-shape-in-symbol-names": "off",
        "effecttsgo/schema-number": "off",
        "typescript/no-misused-spread": "off",
      },
    },
    {
      files: ["tests/contract/implement.test.ts"],
      rules: { "class-methods-use-this": "off" },
    },
    {
      files: ["tests/contract/client.test.ts"],
      rules: {
        "effecttsgo/schema-class-missing-brand": "off",
        "typescript/no-misused-spread": "off",
      },
    },
    {
      files: ["tests/guarantees/types.test-d.ts"],
      rules: {
        "effecttsgo/effect-succeed-with-undefined": "off",
      },
    },
    {
      files: ["tests/authentication/authentication.test.ts"],
      rules: { "effecttsgo/catch-conditional-refail-to-catch-if": "off" },
    },
    {
      files: sourceOrLintProbe("src/**"),
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              packageNameImport,
              {
                caseSensitive: true,
                group: [
                  ...anyRelativeImport,
                  "!./*.js",
                  "!../[a-z]*/[A-Z]*.js",
                  "!../contract/*.js",
                  ...sharedPrivateFiles.map((file) => `!../${file}`),
                ],
                message: `A relative import is ./<file>.js, another domain's public ../<domain>/<Module>.js, the contract's, or a shared private file: ${sharedPrivateFiles.join(", ")}.`,
              },
            ],
          },
        ],
      },
    },
    {
      files: sourceOrLintProbe("src/contract/**"),
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              packageNameImport,
              {
                group: [...anyRelativeImport, "!./*.js"],
                message:
                  "src/contract imports nothing outside itself: ./<file>.js alone.",
              },
            ],
          },
        ],
      },
    },
    {
      files: sourceOrLintProbe("packages/*/src/**"),
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                caseSensitive: true,
                group: [
                  ...anyRelativeImport,
                  "!./*.js",
                  "!../[a-z]*/[A-Z]*.js",
                ],
                message:
                  "A relative import is ./<file>.js or another domain's public ../<domain>/<Module>.js; the core is imported by its package name.",
              },
            ],
          },
        ],
      },
    },
  ],
});

export default lint;
