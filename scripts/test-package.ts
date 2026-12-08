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

const peers = new Map<string, string>();

for (const { name, peerDependencies = {} } of packages) {
  for (const [peer, range] of Object.entries(peerDependencies)) {
    if (workspaceNames.has(peer)) {
      continue;
    }

    const declared = peers.get(peer);

    if (declared !== undefined && declared !== range) {
      throw new Error(
        `${name} declares ${peer} ${range} where another package declares ${declared}: declare one range for a peer in every package`
      );
    }

    peers.set(peer, range);
  }
}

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
    "strictPeerDependencies: true\nresolutionMode: lowest-direct\n"
  );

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

  const tsc = path.join(consumer, "node_modules/typescript/bin/tsc");

  for (const { directory, name } of packages) {
    const mirrored = path.join(consumer, path.relative(root, directory));
    const checks = path.join(mirrored, "scripts/package-consumer");
    const emitted = path.join(mirrored, "out");

    cpSync(
      path.join(installedOf(name), "examples"),
      path.join(mirrored, "examples"),
      { recursive: true }
    );
    cpSync(path.join(directory, "scripts/package-consumer"), checks, {
      recursive: true,
    });
    writeFileSync(
      path.join(checks, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          ...compilerOptions,
          skipLibCheck: false,
          lib: ["es2023", "esnext.disposable", "dom", "dom.iterable"],
          types: [],
          rootDir: mirrored,
          outDir: emitted,
        },
        include: ["*.ts"],
      })
    );

    run(process.execPath, [tsc, "-p", checks]);

    for (const file of readdirSync(emitted, {
      recursive: true,
      encoding: "utf-8",
    })) {
      if (file.endsWith(".d.ts")) {
        refuseInternalKeys(path.join(emitted, file));
      }
    }

    run(process.execPath, [
      path.join(emitted, "scripts/package-consumer/index.js"),
    ]);
  }
} finally {
  rmSync(consumer, { recursive: true, force: true });
}
