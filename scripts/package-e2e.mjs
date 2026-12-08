import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
const temporaryRoot = realpathSync(mkdtempSync(join(tmpdir(), "context-tree-package-e2e-")));
const gitConfig = join(temporaryRoot, "gitconfig");
writeFileSync(gitConfig, "[init]\n\tdefaultBranch = trunk\n");
const npmEnvironment = {
  ...process.env,
  GIT_CONFIG_GLOBAL: gitConfig,
  GIT_CONFIG_NOSYSTEM: "1",
  HOME: temporaryRoot,
  // The background update check would outlive this script and write into the removed HOME.
  CONTEXT_TREE_NO_UPDATE_CHECK: "1",
  npm_config_cache: join(temporaryRoot, "npm-cache"),
};

const SKILLS = [
  "context-tree-cleanup",
  "context-tree-connect",
  "context-tree-init",
  "context-tree-migrate",
  "context-tree-read",
  "context-tree-schedule-cleanup",
  "context-tree-write",
];

function runCli(cliPath, cwd, args) {
  const result = spawnSync(cliPath, args, { cwd, encoding: "utf8", env: npmEnvironment });
  assert.equal(result.signal, null, `CLI was terminated by ${result.signal ?? "an unknown signal"}`);
  return result;
}

function runNode(scriptPath, cwd, args) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], { cwd, encoding: "utf8", env: npmEnvironment });
  assert.equal(result.signal, null, `Node process was terminated by ${result.signal ?? "an unknown signal"}`);
  return result;
}

function requirePackagedFile(packageRoot, relativePath) {
  const path = join(packageRoot, relativePath);
  assert.equal(lstatSync(path).isFile(), true, `packed package must include ${relativePath}`);
  assert.notEqual(readFileSync(path, "utf8").length, 0, `packed package file must not be empty: ${relativePath}`);
}

/** The JSON contracts are covered by the unit tests; here we only assert the wire shape survives packing. */
function parseOneLineJson(output, schemaVersion = 3) {
  const parsed = JSON.parse(output);
  assert.equal(parsed.schemaVersion, schemaVersion, "response must carry its contract schema version");
  return parsed;
}

try {
  execFileSync("npm", ["pack", "--silent", "--pack-destination", temporaryRoot], {
    cwd: projectRoot,
    env: npmEnvironment,
    stdio: "pipe",
  });
  const tarballs = readdirSync(temporaryRoot).filter((name) => name.endsWith(".tgz"));
  assert.equal(tarballs.length, 1, "npm pack must create exactly one tarball");
  const tarball = join(temporaryRoot, tarballs[0]);

  const extractedRoot = join(temporaryRoot, "extracted");
  mkdirSync(extractedRoot);
  execFileSync("tar", ["-xzf", tarball, "-C", extractedRoot], { stdio: "pipe" });
  const extractedPackage = join(extractedRoot, "package");
  assert.equal(existsSync(join(extractedPackage, "node_modules")), false);
  assert.equal(existsSync(join(extractedRoot, "node_modules")), false);
  assert.equal(existsSync(join(temporaryRoot, "node_modules")), false);

  for (const relativePath of [
    "dist/cli/index.mjs",
    "scripts/postinstall.mjs",
    "dist/contracts/index.mjs",
    "dist/contracts/index.d.mts",
    "skills/context-tree-cleanup/references/editorial.md",
  ]) {
    requirePackagedFile(extractedPackage, relativePath);
  }
  assert.deepEqual(readdirSync(join(extractedPackage, "skills")).sort(), SKILLS);
  for (const skill of SKILLS) {
    requirePackagedFile(extractedPackage, `skills/${skill}/SKILL.md`);
    requirePackagedFile(extractedPackage, `skills/${skill}/agents/openai.yaml`);
    assert.equal(
      readFileSync(join(extractedPackage, `skills/${skill}/agents/openai.yaml`), "utf8"),
      readFileSync(join(projectRoot, `skills/${skill}/agents/openai.yaml`), "utf8"),
      `packed OpenAI metadata must remain byte-identical for ${skill}`,
    );
  }

  // `files` is an allowlist, so these guard the regressions that could plausibly
  // re-add an entry: shipping the repo docs, emitting a library entry point again,
  // or reintroducing a per-skill launcher script.
  for (const relativePath of [
    "docs",
    "templates",
    "skills/context-tree-setup",
    "skills/context-tree-create",
    "skills/context-tree-publish",
    "dist/index.mjs",
    "dist/schemas.mjs",
    "skills/context-tree-read/scripts",
  ]) {
    assert.equal(
      existsSync(join(extractedPackage, relativePath)),
      false,
      `packed package must not include ${relativePath}`,
    );
  }

  const manifest = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(manifest.exports).sort(), ["./contracts", "./package.json"]);
  const extractedVersion = runNode(join(extractedPackage, "dist/cli/index.mjs"), extractedPackage, ["--version"]);
  assert.equal(extractedVersion.status, 0);
  assert.equal(extractedVersion.stdout, `${manifest.version}\n`);

  // A host directory the user already has, so postinstall has somewhere to install.
  mkdirSync(join(temporaryRoot, ".claude"));

  const consumerRoot = join(temporaryRoot, "consumer");
  mkdirSync(consumerRoot);
  writeFileSync(
    join(consumerRoot, "package.json"),
    '{"name":"context-tree-package-e2e","private":true,"type":"module"}\n',
  );
  execFileSync("npm", ["install", "--no-audit", "--no-fund", tarball], {
    cwd: consumerRoot,
    env: npmEnvironment,
    stdio: "pipe",
  });

  const installedPackage = join(consumerRoot, "node_modules/@first-tree-ai/context-tree");

  // A local dependency install must never silently write to the home directory.
  assert.equal(
    existsSync(join(temporaryRoot, ".claude", "skills")),
    false,
    "a local install must not write skills to the home directory",
  );

  // Nor does a global install of a package that depends on this one: npm sets npm_config_global
  // for its dependencies too, and this copy is nested inside the consumer, which is that layout.
  const nestedPostinstall = spawnSync(process.execPath, [join(installedPackage, "scripts/postinstall.mjs")], {
    cwd: consumerRoot,
    encoding: "utf8",
    env: { ...npmEnvironment, npm_config_global: "true" },
  });
  assert.equal(nestedPostinstall.status, 0, "postinstall must never fail an install");
  assert.equal(
    existsSync(join(temporaryRoot, ".claude", "skills")),
    false,
    "a global install of a dependent package must not write skills to the home directory",
  );

  // A direct global install does. Installing for real is what proves it, because the layout npm
  // produces is the whole basis of the distinction.
  const globalPrefix = join(temporaryRoot, "global-prefix");
  execFileSync("npm", ["install", "-g", "--prefix", globalPrefix, "--no-audit", "--no-fund", tarball], {
    cwd: temporaryRoot,
    env: npmEnvironment,
    stdio: "pipe",
  });
  const globallyInstalled = join(globalPrefix, "lib/node_modules/@first-tree-ai/context-tree");
  const globalPostinstall = spawnSync(process.execPath, [join(globallyInstalled, "scripts/postinstall.mjs")], {
    cwd: temporaryRoot,
    encoding: "utf8",
    env: { ...npmEnvironment, npm_config_global: "true" },
  });
  assert.equal(globalPostinstall.status, 0, "postinstall must never fail an install");
  requirePackagedFile(temporaryRoot, ".claude/skills/context-tree-cleanup/references/editorial.md");
  for (const skill of SKILLS) {
    const installedSkill = join(temporaryRoot, ".claude", "skills", skill, "SKILL.md");
    assert.equal(lstatSync(installedSkill).isFile(), true, `postinstall must install ${skill}`);
    assert.equal(lstatSync(installedSkill).mode & 0o777, 0o644, `${skill} must be installed non-executable`);
    assert.equal(existsSync(join(temporaryRoot, ".claude", "skills", skill, "scripts")), false);
  }
  assert.equal(
    existsSync(join(temporaryRoot, ".codex")),
    false,
    "postinstall must not create an absent host directory",
  );
  assert.equal(
    existsSync(join(temporaryRoot, ".agents")),
    false,
    "postinstall must not create an absent host directory",
  );

  const foreignSkill = join(temporaryRoot, ".claude", "skills", "foreign-skill");
  mkdirSync(foreignSkill);
  const contextTreeState = join(temporaryRoot, ".context-tree", "trees", "preserved");
  mkdirSync(contextTreeState, { recursive: true });
  const uninstall = runCli(join(globalPrefix, "bin/context-tree"), temporaryRoot, ["skills", "uninstall"]);
  assert.equal(uninstall.status, 0);
  assert.equal(uninstall.stdout.trim().split("\n").length, 1, "uninstall must print one JSON line");
  const uninstallResult = parseOneLineJson(uninstall.stdout);
  assert.deepEqual(uninstallResult.removed[0].skills, SKILLS);
  for (const skill of SKILLS) {
    assert.equal(existsSync(join(temporaryRoot, ".claude", "skills", skill)), false);
  }
  assert.equal(existsSync(foreignSkill), true, "uninstall must preserve foreign skills");
  assert.equal(existsSync(contextTreeState), true, "uninstall must preserve Context Tree state");
  assert.equal(existsSync(join(temporaryRoot, ".codex")), false, "uninstall must not create absent hosts");
  assert.equal(existsSync(join(temporaryRoot, ".agents")), false, "uninstall must not create absent hosts");

  const cliPath = join(consumerRoot, "node_modules/.bin/context-tree");

  const help = runCli(cliPath, consumerRoot, ["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /context-tree \[options\] \[command\]/u);

  const version = runCli(cliPath, consumerRoot, ["--version"]);
  assert.equal(version.status, 0);
  assert.equal(version.stdout, `${manifest.version}\n`);

  const created = runCli(cliPath, consumerRoot, ["init", "docs", "--json"]);
  assert.equal(created.status, 0, created.stdout + created.stderr);
  const createdResult = parseOneLineJson(created.stdout);
  const treePath = createdResult.treeRoot;
  assert.equal(treePath, join(consumerRoot, "docs"));
  for (const name of ["AGENTS.md", "CLAUDE.md", ".git"]) {
    assert.equal(existsSync(join(consumerRoot, name)), false);
    assert.equal(existsSync(join(treePath, name)), false);
  }
  const resolved = runCli(cliPath, consumerRoot, ["sync", "--offline"]);
  assert.equal(resolved.status, 0);
  assert.equal(parseOneLineJson(resolved.stdout).connections[0].treeRoot, treePath);
  writeFileSync(join(treePath, "decision.md"), "---\ntitle: Decision\n---\nUse a directory.\n");
  const verified = runCli(cliPath, consumerRoot, ["verify", "--json"]);
  assert.equal(verified.status, 0);
  assert.equal(parseOneLineJson(verified.stdout).ok, true);

  const contractsConsumer = join(consumerRoot, "contracts.mjs");
  writeFileSync(
    contractsConsumer,
    `import { projectConfigSchema, SCHEMA_VERSION } from "@first-tree-ai/context-tree/contracts";
if (SCHEMA_VERSION !== 3) throw new Error("wrong version");
projectConfigSchema.parse({schemaVersion: 3, trees: [{kind: "directory", path: "docs"}]});
`,
  );
  const imported = runNode(contractsConsumer, consumerRoot, []);
  assert.equal(imported.status, 0, imported.stderr);

  const added = runCli(cliPath, consumerRoot, ["init", "additional", "--json"]);
  assert.equal(added.status, 0);
  const multiple = parseOneLineJson(runCli(cliPath, consumerRoot, ["sync", "--offline"]).stdout);
  assert.equal(multiple.connections.length, 2);
  const selected = parseOneLineJson(runCli(cliPath, consumerRoot, ["sync", "--tree", "additional"]).stdout);
  assert.equal(selected.connections.length, 1);
  assert.equal(selected.connections[0].connection.source.path, "additional");
  assert.equal(selected.connections[0].ok, true);
  const detached = runCli(cliPath, consumerRoot, ["disconnect", "--tree", "additional", "--json"]);
  assert.equal(detached.status, 0);
  assert.equal(parseOneLineJson(detached.stdout).disconnected, true);

  // A project-scoped install is the re-run path, and must not need a host directory to exist.
  const projectInstall = runCli(cliPath, consumerRoot, ["skills", "install", "--host", "codex", "--project", "."]);
  assert.equal(projectInstall.status, 0);
  const projectInstallResult = parseOneLineJson(projectInstall.stdout);
  assert.equal(projectInstallResult.version, manifest.version);
  assert.deepEqual(
    projectInstallResult.installed.map((entry) => entry.host),
    ["codex"],
  );
  for (const skill of SKILLS) {
    requirePackagedFile(consumerRoot, `.agents/skills/${skill}/SKILL.md`);
    requirePackagedFile(consumerRoot, `.agents/skills/${skill}/agents/openai.yaml`);
  }

  requirePackagedFile(consumerRoot, ".agents/skills/context-tree-cleanup/references/editorial.md");
  assert.equal(
    existsSync(join(consumerRoot, ".codex")),
    false,
    "a codex install must use the shared .agents directory, not .codex",
  );
  const cleanupHelp = runCli(cliPath, consumerRoot, ["cleanup", "--help"]);
  assert.equal(cleanupHelp.status, 0);
  for (const operation of ["schedule", "run", "status", "remove", "logs"])
    assert.ok(cleanupHelp.stdout.includes(operation));

  const validVerify = runCli(cliPath, consumerRoot, ["verify", "--tree-path", treePath, "--json"]);
  assert.equal(validVerify.status, 0);
  assert.equal(parseOneLineJson(validVerify.stdout).ok, true);

  const read = runCli(cliPath, consumerRoot, ["read", "--tree-path", treePath, "--json"]);
  assert.equal(read.status, 0);
  assert.equal(parseOneLineJson(read.stdout).target, ".");

  rmSync(join(treePath, "NODE.md"));
  const invalidVerify = runCli(cliPath, consumerRoot, ["verify", "--tree-path", treePath, "--json"]);
  assert.equal(invalidVerify.status, 1);
  assert.equal(parseOneLineJson(invalidVerify.stdout).ok, false);
} finally {
  rmSync(temporaryRoot, { force: true, recursive: true });
}
