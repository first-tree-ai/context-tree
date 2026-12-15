import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { installSkills, uninstallSkills } from "../src/adapters/install.js";

const SKILL_ROOT = resolve(import.meta.dirname, "../skills");
const SKILLS = readdirSync(SKILL_ROOT).sort();
const roots = new Set<string>();

function workspace(): string {
  const root = mkdtempSync(resolve(tmpdir(), "context-tree-install-"));
  roots.add(root);
  return root;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots) rmSync(root, { force: true, recursive: true });
  roots.clear();
});

describe("skill installation", () => {
  it.each([".codex", "codex-home"])("detects custom CODEX_HOME %s but installs into account HOME", (name) => {
    const home = realpathSync(workspace());
    const customRoot = workspace();
    const codexHome = join(customRoot, name);
    mkdirSync(codexHome);
    vi.stubEnv("HOME", home);
    vi.stubEnv("CODEX_HOME", codexHome);

    const result = installSkills({ hosts: ["codex"] });

    expect(result.installed).toEqual([{ host: "codex", path: join(home, ".agents", "skills"), skills: SKILLS }]);
    expect(result.skipped).toEqual([]);
    expect(existsSync(join(home, ".codex"))).toBe(false);
    expect(existsSync(join(customRoot, ".agents"))).toBe(false);
    expect(existsSync(join(codexHome, "skills"))).toBe(false);
    expect(existsSync(join(home, ".agents", "skills", "context-tree-read", "SKILL.md"))).toBe(true);
  });

  it.each(["missing", "file", "symlink"])("skips a %s CODEX_HOME even when the default exists", (kind) => {
    const home = workspace();
    const codexHome = join(home, "custom-codex");
    mkdirSync(join(home, ".codex"));
    if (kind === "file") writeFileSync(codexHome, "not a directory");
    if (kind === "symlink") symlinkSync(join(home, ".codex"), codexHome, "dir");
    vi.stubEnv("HOME", home);
    vi.stubEnv("CODEX_HOME", codexHome);

    const result = installSkills({ hosts: ["codex"] });

    expect(result.installed).toEqual([]);
    expect(result.skipped).toEqual([{ host: "codex", reason: expect.stringContaining(codexHome) }]);
    expect(existsSync(join(home, ".agents"))).toBe(false);
  });

  it("installs opencode skills below ~/.config/opencode/skills when the host exists", () => {
    const home = realpathSync(workspace());
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    vi.stubEnv("HOME", home);
    vi.stubEnv("OPENCODE_CONFIG_DIR", "");

    const result = installSkills({ hosts: ["opencode"] });

    expect(result.installed).toEqual([
      { host: "opencode", path: join(home, ".config", "opencode", "skills"), skills: SKILLS },
    ]);
    expect(result.skipped).toEqual([]);
    expect(existsSync(join(home, ".config", "opencode", "skills", "context-tree-read", "SKILL.md"))).toBe(true);
  });

  it("skips opencode when ~/.config/opencode is missing without creating it", () => {
    const home = realpathSync(workspace());
    vi.stubEnv("HOME", home);
    vi.stubEnv("OPENCODE_CONFIG_DIR", "");

    const result = installSkills({ hosts: ["opencode"] });

    expect(result.installed).toEqual([]);
    expect(result.skipped).toEqual([
      {
        host: "opencode",
        reason: `${join(home, ".config", "opencode")} does not exist; install opencode first, then run context-tree skills install.`,
      },
    ]);
    expect(existsSync(join(home, ".config"))).toBe(false);
    expect(existsSync(join(home, ".config", "opencode"))).toBe(false);
  });

  it("installs opencode skills under OPENCODE_CONFIG_DIR when it exists", () => {
    const home = realpathSync(workspace());
    const override = realpathSync(workspace());
    vi.stubEnv("HOME", home);
    vi.stubEnv("OPENCODE_CONFIG_DIR", ` ${override} `);

    const result = installSkills({ hosts: ["opencode"] });

    expect(result.installed).toEqual([{ host: "opencode", path: join(override, "skills"), skills: SKILLS }]);
    expect(result.skipped).toEqual([]);
    expect(existsSync(join(override, "skills", "context-tree-read", "SKILL.md"))).toBe(true);
    expect(existsSync(join(home, ".config", "opencode"))).toBe(false);
  });

  it.each(["missing", "file", "symlink"])("skips a %s OPENCODE_CONFIG_DIR even when the default exists", (kind) => {
    const home = realpathSync(workspace());
    const defaultRoot = join(home, ".config", "opencode");
    mkdirSync(defaultRoot, { recursive: true });
    const override = join(home, "custom-opencode");
    if (kind === "file") writeFileSync(override, "not a directory");
    if (kind === "symlink") symlinkSync(defaultRoot, override, "dir");
    vi.stubEnv("HOME", home);
    vi.stubEnv("OPENCODE_CONFIG_DIR", override);

    const result = installSkills({ hosts: ["opencode"] });

    expect(result.installed).toEqual([]);
    expect(result.skipped).toEqual([{ host: "opencode", reason: expect.stringContaining(override) }]);
    if (kind === "missing") {
      expect(result.skipped[0]?.reason).toContain("does not exist; install opencode first");
    } else {
      expect(result.skipped[0]?.reason).toContain("is not a real directory.");
    }
    expect(existsSync(join(defaultRoot, "skills"))).toBe(false);
    expect(existsSync(join(override, "skills"))).toBe(false);
  });

  it.each(["", "   "])("falls back to ~/.dsh when DSH_HOME is %j", (dshHome) => {
    const home = realpathSync(workspace());
    mkdirSync(join(home, ".dsh"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("DSH_HOME", dshHome);

    const result = installSkills({ hosts: ["dsh"] });

    expect(result.installed).toEqual([{ host: "dsh", path: join(home, ".dsh", "skills"), skills: SKILLS }]);
    expect(result.skipped).toEqual([]);
    expect(existsSync(join(home, ".dsh", "skills", "context-tree-read", "SKILL.md"))).toBe(true);
  });

  it("installs dsh skills under DSH_HOME when configured", () => {
    const home = realpathSync(workspace());
    mkdirSync(join(home, ".dsh"));
    const dshHome = realpathSync(workspace());
    vi.stubEnv("HOME", home);
    vi.stubEnv("DSH_HOME", ` ${dshHome} `);

    const result = installSkills({ hosts: ["dsh"] });

    expect(result.installed).toEqual([{ host: "dsh", path: join(dshHome, "skills"), skills: SKILLS }]);
    expect(result.skipped).toEqual([]);
    expect(existsSync(join(home, ".dsh", "skills"))).toBe(false);
  });

  it("skips dsh when its home config root is missing without creating it", () => {
    const home = realpathSync(workspace());
    vi.stubEnv("HOME", home);
    vi.stubEnv("DSH_HOME", "");

    const result = installSkills({ hosts: ["dsh"] });

    expect(result.installed).toEqual([]);
    expect(result.skipped).toEqual([
      {
        host: "dsh",
        reason: `${join(home, ".dsh")} does not exist; install dsh first, then run context-tree skills install.`,
      },
    ]);
    expect(existsSync(join(home, ".dsh"))).toBe(false);
  });

  it.each([
    ["opencode", ".opencode"],
    ["dsh", ".dsh"],
  ] as const)("installs %s skills below a project root", (host, directory) => {
    const root = workspace();

    const result = installSkills({ hosts: [host], projectPath: root });

    expect(result.installed).toHaveLength(1);
    expect(result.installed[0]?.host).toBe(host);
    expect(result.installed[0]?.path).toBe(join(root, directory, "skills"));
    expect(result.skipped).toEqual([]);
    for (const skill of SKILLS) {
      const target = join(root, directory, "skills", skill, "SKILL.md");
      expect(existsSync(target), skill).toBe(true);
      expect(lstatSync(target).isFile()).toBe(true);
    }
  });

  it("installs every packaged skill for a named host below a project root", () => {
    const root = workspace();
    const result = installSkills({ hosts: ["claude"], projectPath: root });
    expect(result.installed).toHaveLength(1);
    expect(result.installed[0]?.host).toBe("claude");
    expect(result.installed[0]?.skills).toEqual(SKILLS);
    expect(result.skipped).toEqual([]);
    for (const skill of SKILLS) {
      const target = join(root, ".claude", "skills", skill, "SKILL.md");
      expect(existsSync(target), skill).toBe(true);
      expect(lstatSync(target).isFile()).toBe(true);
      expect(lstatSync(target).mode & 0o777).toBe(0o644);
    }
  });

  it("installs the shared .agents directory once for codex and pi", () => {
    const root = workspace();
    const result = installSkills({ hosts: ["codex", "pi"], projectPath: root });
    expect(result.installed.map((entry) => entry.host)).toEqual(["codex", "pi"]);
    expect(result.installed.map((entry) => entry.path)).toEqual([
      join(root, ".agents", "skills"),
      join(root, ".agents", "skills"),
    ]);
    expect(existsSync(join(root, ".codex"))).toBe(false);
    for (const skill of SKILLS)
      expect(readFileSync(join(root, ".agents/skills", skill, "agents/openai.yaml"), "utf8")).toBe(
        readFileSync(join(SKILL_ROOT, skill, "agents/openai.yaml"), "utf8"),
      );
    for (const skill of SKILLS) {
      expect(existsSync(join(root, ".agents", "skills", skill, "SKILL.md")), skill).toBe(true);
    }
  });

  it("replaces an earlier installation in place, which is the upgrade path", () => {
    const root = workspace();
    installSkills({ hosts: ["claude"], projectPath: root });
    const target = join(root, ".claude", "skills", "context-tree-read", "SKILL.md");
    writeFileSync(target, "stale\n");
    const stray = join(root, ".claude", "skills", "context-tree-read", "stray.md");
    writeFileSync(stray, "stale\n");

    installSkills({ hosts: ["claude"], projectPath: root });
    expect(readFileSync(target, "utf8")).toBe(readFileSync(join(SKILL_ROOT, "context-tree-read/SKILL.md"), "utf8"));
    expect(existsSync(stray)).toBe(false);
  });

  it("never touches a skill directory the package does not own", () => {
    const root = workspace();
    const foreign = join(root, ".claude", "skills", "someone-elses-skill");
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, "SKILL.md"), "mine\n");

    installSkills({ hosts: ["claude"], projectPath: root });
    expect(readFileSync(join(foreign, "SKILL.md"), "utf8")).toBe("mine\n");
  });

  it("defaults to every host for a project install", () => {
    const root = workspace();
    const result = installSkills({ projectPath: root });
    expect(result.installed.map((entry) => entry.host).sort()).toEqual(["claude", "codex", "dsh", "opencode", "pi"]);
  });

  it("refuses to install through a symlinked skill directory", () => {
    const root = workspace();
    const outside = join(root, "outside");
    mkdirSync(outside);
    mkdirSync(join(root, ".claude"));
    symlinkSync(outside, join(root, ".claude", "skills"), "dir");
    expect(() => installSkills({ hosts: ["claude"], projectPath: root })).toThrow(/real directory/u);
  });
});

describe("skill removal", () => {
  it("removes owned skills while preserving foreign skills and state", () => {
    const root = workspace();
    const owned = join(root, ".claude", "skills", "context-tree-custom");
    mkdirSync(owned, { recursive: true });
    const foreign = join(root, ".claude/skills/foreign");
    mkdirSync(foreign);
    writeFileSync(join(foreign, "SKILL.md"), "keep");
    const state = join(root, ".context-tree");
    mkdirSync(state);

    const result = uninstallSkills({ hosts: ["claude"], projectPath: root });

    expect(result.removed[0]?.skills).toEqual(["context-tree-custom"]);
    expect(existsSync(owned)).toBe(false);
    expect(readFileSync(join(foreign, "SKILL.md"), "utf8")).toBe("keep");
    expect(existsSync(state)).toBe(true);
  });

  it("reports nothing to remove for a host that is not installed", () => {
    const root = workspace();
    const result = uninstallSkills({ hosts: ["claude"], projectPath: root });
    expect(result.removed).toEqual([]);
    expect(result.skipped).toEqual([expect.objectContaining({ host: "claude" })]);
    expect(existsSync(join(root, ".claude"))).toBe(false);
  });

  it("is idempotent", () => {
    const root = workspace();
    installSkills({ hosts: ["claude"], projectPath: root });
    uninstallSkills({ hosts: ["claude"], projectPath: root });

    expect(() => uninstallSkills({ hosts: ["claude"], projectPath: root })).not.toThrow();
    expect(uninstallSkills({ hosts: ["claude"], projectPath: root }).removed[0]?.skills).toEqual([]);
  });

  it("removes the shared .agents directory once for codex and pi", () => {
    const root = workspace();
    installSkills({ hosts: ["codex", "pi"], projectPath: root });

    const result = uninstallSkills({ hosts: ["codex", "pi"], projectPath: root });

    expect(result.removed).toEqual([
      { host: "codex", path: join(root, ".agents", "skills"), skills: SKILLS },
      { host: "pi", path: join(root, ".agents", "skills"), skills: SKILLS },
    ]);
    for (const skill of SKILLS) expect(existsSync(join(root, ".agents", "skills", skill))).toBe(false);
  });

  it.each([
    ["opencode", ".opencode"],
    ["dsh", ".dsh"],
  ] as const)("removes only owned %s skills from a project", (host, directory) => {
    const root = workspace();
    const owned = join(root, directory, "skills", "context-tree-custom");
    mkdirSync(owned, { recursive: true });
    const foreign = join(root, directory, "skills", "foreign");
    mkdirSync(foreign);
    writeFileSync(join(foreign, "SKILL.md"), "keep");

    const result = uninstallSkills({ hosts: [host], projectPath: root });

    expect(result.removed).toEqual([{ host, path: join(root, directory, "skills"), skills: ["context-tree-custom"] }]);
    expect(result.skipped).toEqual([]);
    expect(existsSync(owned)).toBe(false);
    expect(readFileSync(join(foreign, "SKILL.md"), "utf8")).toBe("keep");
  });

  it.each([
    { host: "opencode", env: "OPENCODE_CONFIG_DIR" },
    { host: "dsh", env: "DSH_HOME" },
  ] as const)("removes owned $host skills from an overridden home config root", ({ host, env }) => {
    const home = realpathSync(workspace());
    const configRoot = join(home, "custom-config");
    const owned = join(configRoot, "skills", "context-tree-custom");
    mkdirSync(owned, { recursive: true });
    const foreign = join(configRoot, "skills", "foreign");
    mkdirSync(foreign);
    writeFileSync(join(foreign, "SKILL.md"), "keep");
    vi.stubEnv("HOME", home);
    vi.stubEnv("OPENCODE_CONFIG_DIR", "");
    vi.stubEnv("DSH_HOME", "");
    vi.stubEnv(env, configRoot);

    const result = uninstallSkills({ hosts: [host] });

    expect(result.removed).toEqual([{ host, path: join(configRoot, "skills"), skills: ["context-tree-custom"] }]);
    expect(result.skipped).toEqual([]);
    expect(existsSync(owned)).toBe(false);
    expect(readFileSync(join(foreign, "SKILL.md"), "utf8")).toBe("keep");
  });

  it.each([
    ["opencode", ".opencode"],
    ["dsh", ".dsh"],
  ] as const)("skips %s uninstall when the skills root is missing", (host, directory) => {
    const root = workspace();
    mkdirSync(join(root, directory));

    const result = uninstallSkills({ hosts: [host], projectPath: root });

    expect(result.removed).toEqual([]);
    expect(result.skipped).toEqual([
      { host, reason: `${join(root, directory, "skills")} does not exist; nothing to remove.` },
    ]);
    expect(existsSync(join(root, directory, "skills"))).toBe(false);
  });

  it("refuses to remove through a symlinked skills directory", () => {
    const root = workspace();
    const outside = join(root, "outside");
    const owned = join(outside, "context-tree-read");
    mkdirSync(owned, { recursive: true });
    mkdirSync(join(root, ".claude"));
    symlinkSync(outside, join(root, ".claude", "skills"), "dir");

    const result = uninstallSkills({ hosts: ["claude"], projectPath: root });

    expect(result.removed).toEqual([]);
    expect(result.skipped[0]?.reason).toContain("is not a real directory");
    expect(existsSync(owned)).toBe(true);
  });
});

it("removes obsolete owned skills without traversing symlink targets", () => {
  const root = workspace();
  const skills = join(root, ".claude/skills");
  mkdirSync(join(skills, "context-tree-setup"), { recursive: true });
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep"), "keep");
  symlinkSync(outside, join(skills, "context-tree-obsolete"));
  installSkills({ hosts: ["claude"], projectPath: root });
  expect(existsSync(join(skills, "context-tree-setup"))).toBe(false);
  expect(existsSync(join(skills, "context-tree-obsolete"))).toBe(false);
  expect(readFileSync(join(outside, "keep"), "utf8")).toBe("keep");
});
