import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { API, SymbolFlags } from "typescript/unstable/sync";

import manifest from "../package.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));

const decodeInstalled = Schema.decodeUnknownSync(
  Schema.Struct({ version: Schema.String })
);

const decodeManifest = Schema.decodeUnknownSync(
  Schema.Struct({
    name: Schema.String,
    peerDependencies: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String)
    ),
    publishConfig: Schema.Struct({
      exports: Schema.Record(Schema.String, Schema.String),
    }),
  })
);

const packages = [
  root,
  ...readdirSync(path.join(root, "packages")).map((name) =>
    path.join(root, "packages", name)
  ),
].map((directory) => ({
  directory,
  ...decodeManifest(
    JSON.parse(readFileSync(path.join(directory, "package.json"), "utf-8"))
  ),
}));

const workspaceNames = new Set(packages.map(({ name }) => name));

const extensions = packages.flatMap(({ directory }) =>
  directory === root
    ? []
    : [{ directory, checked: path.relative(root, directory) }]
);

const versionIn = (directory: string, name: string) =>
  decodeInstalled(
    JSON.parse(
      readFileSync(
        path.join(directory, "node_modules", name, "package.json"),
        "utf-8"
      )
    )
  ).version;

const compilerOptions = {
  target: "es2023",
  module: "nodenext",
  strict: true,
  exactOptionalPropertyTypes: true,
  noUncheckedIndexedAccess: true,
  noImplicitOverride: true,
  noFallthroughCasesInSwitch: true,
  declaration: true,
};

const refuseInternalKeys = (declarations: string) => {
  const keys = readFileSync(declarations, "utf-8").match(/"~[^"]*"/gu);

  if (keys !== null) {
    throw new Error(
      `${declarations} prints internal keys: ${[...new Set(keys)].join(", ")}`
    );
  }
};

const entriesOf = (
  installed: string,
  exports: Readonly<Record<string, string>>
) =>
  Object.entries(exports).flatMap(([subpath, file]) =>
    subpath === "./package.json"
      ? []
      : [path.join(installed, file.replace(/\.mjs$/u, ".d.mts"))]
  );

const refuseUndocumented = (directory: string, entries: readonly string[]) => {
  const project = path.join(directory, "documented.json");

  writeFileSync(
    project,
    JSON.stringify({
      compilerOptions: { ...compilerOptions, skipLibCheck: true, types: [] },
      files: entries,
    })
  );

  const api = new API({ cwd: directory });

  try {
    const [opened] = api
      .updateSnapshot({ openProjects: [project] })
      .getProjects();

    if (opened === undefined) {
      throw new Error(`TypeScript opened no project from ${project}`);
    }

    const { program, checker } = opened;

    const undocumented = entries.flatMap((entry) => {
      const source = program.getSourceFile(entry);

      const module =
        source === undefined ? undefined : checker.getSymbolAtLocation(source);

      if (module === undefined) {
        throw new Error(
          `${entry} is not in the package: build the declaration its export names`
        );
      }

      return checker
        .getExportsOfModule(module)
        .filter(
          (exported) =>
            checker.getDocumentationCommentOfSymbol(
              (exported.flags & SymbolFlags.Alias) === 0
                ? exported
                : checker.getAliasedSymbol(exported)
            ) === ""
        )
        .map((exported) => `${entry}: ${exported.name}`);
    });

    if (undocumented.length > 0) {
      throw new Error(
        `The public API ships without JSDoc: ${undocumented.join(", ")}: put the comment on the exported declaration`
      );
    }
  } finally {
    api.close();
  }
};

const refuseUnshipped = (source: string, installed: string) => {
  for (const directory of ["docs", "examples"]) {
    for (const entry of readdirSync(path.join(source, directory))) {
      if (!existsSync(path.join(installed, directory, entry))) {
        throw new Error(`${directory}/${entry} is not in ${installed}`);
      }
    }
  }
};

const untracked = spawnSync(
  "git",
  ["ls-files", "--others", "--exclude-standard", "*.d.ts"],
  {
    cwd: root,
    encoding: "utf-8",
  }
);

const strayDeclarations =
  untracked.status === 0
    ? untracked.stdout.split("\n").filter((line) => line !== "")
    : [];

if (strayDeclarations.length > 0) {
  throw new Error(
    `The build wrote ${strayDeclarations.join(", ")} beside the sources: build a package's declarations from a tsconfig reaching its sources alone`
  );
}

const consumer = mkdtempSync(path.join(tmpdir(), "effect-actions-consumer-"));

const run = (command: string, args: readonly string[], cwd = consumer) =>
  execFileSync(command, args, { cwd, stdio: "inherit" });

try {
  const tarballs = packages.map(({ directory, name }): [string, string] => {
    const tarball = path.join(consumer, `${path.basename(name)}.tgz`);
    run("vp", ["pm", "pack", "--out", tarball], directory);

    return [name, `file:${tarball}`];
  });

  const peers = packages.flatMap(({ directory, peerDependencies = {} }) =>
    Object.keys(peerDependencies)
      .filter((peer) => !workspaceNames.has(peer))
      .map((peer): [string, string] => [peer, versionIn(directory, peer)])
  );

  writeFileSync(
    path.join(consumer, "package.json"),
    JSON.stringify({
      private: true,
      type: "module",
      devEngines: manifest.devEngines,
      dependencies: {
        ...Object.fromEntries(peers),
        ...Object.fromEntries(tarballs),
        typescript: manifest.devDependencies.typescript,
        "@types/node": manifest.devDependencies["@types/node"],
      },
    })
  );

  writeFileSync(
    path.join(consumer, "pnpm-workspace.yaml"),
    "strictPeerDependencies: true\n"
  );

  const consumerOptions = {
    ...compilerOptions,
    skipLibCheck: false,
    lib: ["es2023", "esnext.disposable", "dom", "dom.iterable"],
  };

  writeFileSync(
    path.join(consumer, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { ...consumerOptions, types: [] },
      include: ["*.ts", "quickstart/**/*.ts"],
    })
  );
  cpSync(path.join(root, "scripts/package-consumer"), consumer, {
    recursive: true,
  });

  for (const { directory, checked } of extensions) {
    cpSync(
      path.join(directory, "scripts/package-consumer"),
      path.join(consumer, checked),
      { recursive: true }
    );
    writeFileSync(
      path.join(consumer, checked, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { ...consumerOptions, types: ["node"] },
        include: ["*.ts"],
      })
    );
  }

  run("vp", ["install", "--ignore-scripts", "--no-frozen-lockfile"]);

  const installedOf = (name: string) =>
    path.join(consumer, "node_modules", name);

  for (const { directory, name } of packages) {
    refuseUnshipped(directory, installedOf(name));
  }

  refuseUndocumented(
    consumer,
    packages.flatMap(({ name, publishConfig }) =>
      entriesOf(installedOf(name), publishConfig.exports)
    )
  );

  const installed = installedOf(manifest.name);

  const quickstart = path.join(installed, "examples", "quickstart", "src");

  for (const file of [
    "Api.ts",
    "routes.ts",
    "greeting/Greeting.ts",
    "greeting/handlers.ts",
  ]) {
    cpSync(
      path.join(quickstart, file),
      path.join(consumer, "quickstart", file)
    );
  }

  writeFileSync(
    path.join(consumer, "quickstart.ts"),
    'export { Http } from "./quickstart/Api.js";\nexport { Greet } from "./quickstart/greeting/Greeting.js";\n'
  );

  writeFileSync(
    path.join(consumer, "quickstart-server.ts"),
    'export { routes } from "./quickstart/routes.js";\n'
  );

  const tsc = path.join(consumer, "node_modules/typescript/bin/tsc");

  run(process.execPath, [tsc]);

  refuseInternalKeys(path.join(consumer, "declarations.d.ts"));

  run(process.execPath, ["index.js"]);

  for (const { checked } of extensions) {
    run(process.execPath, [tsc, "-p", checked]);
    run(process.execPath, [path.join(checked, "index.js")]);
  }
} finally {
  rmSync(consumer, { recursive: true, force: true });
}
