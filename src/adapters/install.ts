import { chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import {
  type InstallSkillsResult,
  SCHEMA_VERSION,
  SKILL_HOSTS,
  type SkillHost,
  type SkillInstallation,
  type SkillInstallSkip,
  type UninstallSkillsResult,
} from "../contracts/index.js";
import { readPackageVersion, resolvePackagedResource } from "./package.js";
import { mkdirUnlessExists } from "./state.js";

/** Subdirectory below each skills destination. */
const SKILLS_DIRECTORY = "skills";

type HostLayout = {
  config: readonly string[];
  configEnv?: readonly string[];
  homeSkills?: readonly string[];
  projectSkills: readonly string[];
};

/** Home configuration paths detect hosts independently of their skills destinations. */
const HOST_LAYOUTS: Record<SkillHost, HostLayout> = {
  claude: {
    config: [".claude"],
    homeSkills: [".claude", SKILLS_DIRECTORY],
    projectSkills: [".claude", SKILLS_DIRECTORY],
  },
  codex: {
    config: [".codex"],
    configEnv: ["CODEX_HOME"],
    homeSkills: [".agents", SKILLS_DIRECTORY],
    projectSkills: [".agents", SKILLS_DIRECTORY],
  },
  pi: {
    config: [".pi", "agent"],
    homeSkills: [".agents", SKILLS_DIRECTORY],
    projectSkills: [".agents", SKILLS_DIRECTORY],
  },
  opencode: {
    config: [".config", "opencode"],
    configEnv: ["OPENCODE_CONFIG_DIR"],
    projectSkills: [".opencode", SKILLS_DIRECTORY],
  },
  dsh: {
    config: [".dsh"],
    configEnv: ["DSH_HOME"],
    projectSkills: [".dsh", SKILLS_DIRECTORY],
  },
};

/** Only directories carrying this prefix are ever replaced or removed. */
const OWNED_SKILL_PREFIX = "context-tree-";

type SkillOptions = { hosts?: readonly SkillHost[]; projectPath?: string };

function configOverride(host: SkillHost): string | undefined {
  for (const name of HOST_LAYOUTS[host].configEnv ?? []) {
    const value = process.env[name]?.trim();
    if (value) return resolve(value);
  }
  return undefined;
}

function pathSegments(base: string, segments: readonly string[]): string[] {
  const paths: string[] = [];
  let current = base;
  for (const segment of segments) {
    current = resolve(current, segment);
    paths.push(current);
  }
  return paths;
}

function realHome(): string {
  try {
    return realpathSync(homedir());
  } catch {
    return homedir();
  }
}

/** Create a directory below `root`, failing closed on symlinks and non-directories. */
function ensureRealDirectory(root: string, segments: readonly string[]): string {
  let current = root;
  for (const segment of segments) {
    current = join(current, segment);
    if (lstatSync(current, { throwIfNoEntry: false }) === undefined) mkdirUnlessExists(current);
    const entry = lstatSync(current);
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error(`Context Tree skill directory must be a real directory: ${current}`);
    }
  }
  return current;
}

/** Resolve one host's config root for home detection, failing closed on missing or non-real paths. */
function hostConfigRoot(host: SkillHost, root: string): { path: string } | { reason: string } {
  const override = configOverride(host);
  if (override !== undefined) {
    const entry = lstatSync(override, { throwIfNoEntry: false });
    if (entry === undefined) {
      return { reason: `${override} does not exist; install ${host} first, then run context-tree skills install.` };
    }
    if (entry.isSymbolicLink() || !entry.isDirectory()) return { reason: `${override} is not a real directory.` };
    return { path: override };
  }

  const configPaths = pathSegments(root, HOST_LAYOUTS[host].config);
  const configRoot = configPaths[configPaths.length - 1];
  if (configRoot === undefined) return { path: root };
  for (const path of configPaths) {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (entry === undefined) {
      return { reason: `${configRoot} does not exist; install ${host} first, then run context-tree skills install.` };
    }
    if (entry.isSymbolicLink() || !entry.isDirectory()) return { reason: `${path} is not a real directory.` };
  }
  return { path: configRoot };
}

function homeSkillsPaths(host: SkillHost, root: string): string[] {
  const layout = HOST_LAYOUTS[host];
  if (layout.homeSkills !== undefined) return pathSegments(root, layout.homeSkills);
  const override = configOverride(host);
  return override === undefined
    ? pathSegments(root, [...layout.config, SKILLS_DIRECTORY])
    : [override, ...pathSegments(override, [SKILLS_DIRECTORY])];
}

/** Copy a packaged skill tree, refusing to read or write through symlinks. Skills are never executable. */
function copyRealTree(source: string, destination: string): void {
  const entry = lstatSync(source);
  if (entry.isSymbolicLink()) throw new Error(`Refusing to install a symlinked skill entry: ${source}`);
  if (entry.isDirectory()) {
    mkdirSync(destination, { mode: 0o700, recursive: true });
    for (const child of readdirSync(source)) copyRealTree(join(source, child), join(destination, child));
    return;
  }
  if (!entry.isFile()) throw new Error(`Refusing to install a non-regular skill entry: ${source}`);
  copyFileSync(source, destination);
  chmodSync(destination, 0o644);
}

/** Packaged skill directory names, e.g. `context-tree-read`. */
function packagedSkillNames(skillsRoot: string): string[] {
  return readdirSync(skillsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(OWNED_SKILL_PREFIX))
    .map((entry) => entry.name)
    .sort();
}

/** Resolve one host's destination, or the reason it was skipped. */
function hostDestination(
  host: SkillHost,
  root: string,
  isProjectInstall: boolean,
): { destination: string } | { reason: string } {
  const layout = HOST_LAYOUTS[host];
  if (isProjectInstall) return { destination: ensureRealDirectory(root, layout.projectSkills) };

  // Home installs only target hosts the user already has, so installing the CLI never
  // creates a configuration directory for an agent that is not present.
  const config = hostConfigRoot(host, root);
  if ("reason" in config) return config;
  if (layout.homeSkills !== undefined) return { destination: ensureRealDirectory(root, layout.homeSkills) };
  const override = configOverride(host);
  const base = override ?? root;
  const segments = override === undefined ? [...layout.config, SKILLS_DIRECTORY] : [SKILLS_DIRECTORY];
  return { destination: ensureRealDirectory(base, segments) };
}

/** Resolve one host's existing skills root without creating or following anything. */
function hostSkillsRoot(
  host: SkillHost,
  root: string,
  isProjectInstall: boolean,
): { destination: string } | { reason: string } {
  const paths = isProjectInstall ? pathSegments(root, HOST_LAYOUTS[host].projectSkills) : homeSkillsPaths(host, root);
  let destination = root;
  for (const path of paths) {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (entry === undefined) return { reason: `${path} does not exist; nothing to remove.` };
    if (entry.isSymbolicLink() || !entry.isDirectory()) return { reason: `${path} is not a real directory.` };
    destination = path;
  }
  return { destination };
}

/**
 * Copy the packaged skills into each requested host's skill directory.
 *
 * Existing `context-tree-*` directories are replaced; that is the upgrade path. Skill
 * directories the package does not own are never touched. A project install always
 * creates its target, because the caller named it.
 */
export function installSkills(options: SkillOptions = {}): InstallSkillsResult {
  const skillsRoot = resolvePackagedResource("skills");
  const skills = packagedSkillNames(skillsRoot);
  if (skills.length === 0) throw new Error("Packaged skills are missing; reinstall @first-tree-ai/context-tree.");

  const hosts = options.hosts === undefined || options.hosts.length === 0 ? SKILL_HOSTS : options.hosts;
  const projectRoot = options.projectPath === undefined ? undefined : resolve(options.projectPath);
  const root = projectRoot ?? realHome();

  const installed: SkillInstallation[] = [];
  const skipped: SkillInstallSkip[] = [];
  const written = new Set<string>();

  for (const host of hosts) {
    const resolved = hostDestination(host, root, projectRoot !== undefined);
    if ("reason" in resolved) {
      skipped.push({ host, reason: resolved.reason });
      continue;
    }
    // Codex and Pi share one directory; writing once keeps the install idempotent per directory.
    if (!written.has(resolved.destination)) {
      for (const entry of readdirSync(resolved.destination)) {
        if (entry.startsWith(OWNED_SKILL_PREFIX))
          rmSync(join(resolved.destination, entry), { force: true, recursive: true });
      }
      for (const skill of skills) {
        const target = join(resolved.destination, skill);
        copyRealTree(join(skillsRoot, skill), target);
      }
      written.add(resolved.destination);
    }
    installed.push({ host, path: resolved.destination, skills });
  }

  return { installed, schemaVersion: SCHEMA_VERSION, skipped, version: readPackageVersion() };
}

/** Remove every skill owned by the `context-tree-` prefix from each requested host. */
export function uninstallSkills(options: SkillOptions = {}): UninstallSkillsResult {
  const hosts = options.hosts === undefined || options.hosts.length === 0 ? SKILL_HOSTS : options.hosts;
  const projectRoot = options.projectPath === undefined ? undefined : resolve(options.projectPath);
  const root = projectRoot ?? realHome();
  const removed: SkillInstallation[] = [];
  const skipped: SkillInstallSkip[] = [];
  const removedByDestination = new Map<string, string[]>();

  for (const host of hosts) {
    const resolved = hostSkillsRoot(host, root, projectRoot !== undefined);
    if ("reason" in resolved) {
      skipped.push({ host, reason: resolved.reason });
      continue;
    }

    // Codex and Pi share one directory; remove it once and report the same skills for each host.
    let skills = removedByDestination.get(resolved.destination);
    if (skills === undefined) {
      skills = [];
      for (const entry of readdirSync(resolved.destination, { withFileTypes: true })) {
        if (!entry.name.startsWith(OWNED_SKILL_PREFIX)) continue;
        const target = join(resolved.destination, entry.name);
        const targetEntry = lstatSync(target, { throwIfNoEntry: false });
        if (targetEntry === undefined) continue;
        if (targetEntry.isSymbolicLink() || !targetEntry.isDirectory()) {
          skipped.push({ host, reason: `${target} is not a real directory.` });
          continue;
        }
        rmSync(target, { force: true, recursive: true });
        skills.push(entry.name);
      }
      skills.sort();
      removedByDestination.set(resolved.destination, skills);
    }
    removed.push({ host, path: resolved.destination, skills });
  }

  return { removed, schemaVersion: SCHEMA_VERSION, skipped, version: readPackageVersion() };
}
