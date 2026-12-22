import { fileURLToPath } from "node:url";

import { recommended as effect } from "@effect/tsgo/oxlint-presets";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import vitest from "ultracite/oxlint/vitest";
import type { OxlintConfig } from "vite-plus/lint";

const sourceOrLintProbe = (glob: string) => [
  `src/${glob}`,
  `tools/oxlint/tests/probe-*/*/src/${glob}`,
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

const testFiles = [
  "**/*.{test,spec,test-d,spec-d}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
  "**/__tests__/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
];

const moduleMock =
  "Replace dependencies through Layers or real interfaces, not module mocks.";

const testBlocks = [
  "it.effect",
  "it.effect.prop",
  "it.live",
  "it.live.prop",
  "it.prop",
];

const lint: OxlintConfig = {
  env: { node: true, browser: false },
  extends: [core, antiSlop, vitest, effect],
  ignorePatterns: [
    ...(core.ignorePatterns ?? []),
    ...(lintingProbes ? [] : ["tools/oxlint/tests/probe-*/**"]),
  ],
  jsPlugins: [
    { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
    {
      name: "clanker",
      specifier: fileURLToPath(
        new URL("tools/oxlint/comments.ts", import.meta.url)
      ),
    },
  ],
  options: {
    typeAware: true,
    typeCheck: true,
    denyWarnings: true,
    reportUnusedDisableDirectives: "deny",
  },
  rules: {
    "sort-keys": "off",
    "max-classes-per-file": "off",
    "no-await-in-loop": "off",
    "require-await": "off",
    "typescript/consistent-return": "off",
    "no-use-before-define": [
      "error",
      { classes: false, functions: false, ignoreTypeReferences: true },
    ],
    complexity: "off",
    "max-nested-callbacks": "off",
    "no-bitwise": "off",
    "unicorn/filename-case": [
      "error",
      { cases: { kebabCase: true, pascalCase: true } },
    ],
    "anti-slop/no-conditional-empty-object-spread": "off",
    "func-names": ["error", "as-needed", { generators: "never" }],
    "no-redeclare": "off",
    "promise/prefer-await-to-callbacks": "off",
    "typescript/array-type": [
      "error",
      { default: "array-simple", readonly: "array-simple" },
    ],
    "unicorn/no-array-method-this-argument": "off",
    "unicorn/throw-new-error": "off",
    "effecttsgo/unstable-api-usage": "off",
    "anti-slop/require-safety-comment-for-type-assertion": "off",
    "anti-slop/no-unknown-parameters": "off",
    "anti-slop/no-unknown-returns": "off",
    "jsdoc/require-param-description": "off",
    "jsdoc/require-property-description": "off",
    "jsdoc/require-returns-description": "off",
    "jsdoc/require-throws-description": "off",
    "jsdoc/require-yields-description": "off",
    "unicorn/text-encoding-identifier-case": "off",
    "no-inline-comments": [
      "error",
      {
        ignorePattern: String.raw`^(?:\*\s*@(?:type|satisfies|param|returns)\b|\s*[@#]__(?:PURE|NO_SIDE_EFFECTS)__\s*$|\s*@vite-ignore\s*$|\s*webpack)`,
      },
    ],
    "default-case": "off",
    "typescript/switch-exhaustiveness-check": "error",
    "unicorn/no-useless-undefined": "off",
    "no-useless-return": "off",
    "vite-plus/prefer-vite-plus-imports": "error",
    "clanker/no-prose-comments": "error",
  },
  overrides: [
    {
      files: testFiles,
      plugins: ["vitest"],
      rules: {
        "vitest/no-standalone-expect": [
          "error",
          {
            additionalTestBlockFunctions: [...testBlocks, "it.effect.each"],
          },
        ],
        "vitest/expect-expect": [
          "error",
          {
            additionalTestBlockFunctions: testBlocks,
            assertFunctionNames: [
              "expect",
              "expectTypeOf",
              "assert",
              "assert.*",
              "runScenario",
            ],
          },
        ],
        "vitest/prefer-describe-function-title": "off",
        "typescript/no-non-null-assertion": "off",
        "vitest/max-expects": "off",
        "vitest/valid-expect": ["error", { maxArgs: 2 }],
        "vitest/prefer-to-be-truthy": "off",
        "vitest/prefer-to-be-falsy": "off",
        "no-script-url": "off",
        "no-template-curly-in-string": "off",
        "vitest/no-restricted-vi-methods": [
          "error",
          { doMock: moduleMock, mock: moduleMock },
        ],
      },
    },
    { env: { browser: true }, files: ["**/src/browser.ts"] },
    {
      files: ["src/**/*.ts", "packages/*/src/**/*.ts"],
      rules: {
        "no-restricted-properties": [
          "error",
          {
            object: "Date",
            property: "now",
            message: "Use Clock.currentTimeMillis so tests can control time.",
          },
        ],
      },
    },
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
      rules: {
        "no-unused-private-class-members": "off",
        "require-unicode-regexp": "off",
      },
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
      files: sourceOrLintProbe("**"),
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
      files: sourceOrLintProbe("contract/**"),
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
      files: [
        "packages/*/src/**",
        "tools/oxlint/tests/probe-*/*/packages/*/src/**",
      ],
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
};

export default lint;
