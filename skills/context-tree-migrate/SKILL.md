---
name: context-tree-migrate
description: Convert a tree created by the First Tree CLI (owners frontmatter, members/, raw-context/, .first-tree/ state) to the current Context Tree format on a review branch, verify it, and connect it. Use when the user asks to migrate or upgrade such a tree, or when verify rejects its root NODE.md for a missing schemaVersion.
---

# Context Tree Migrate

Convert a First Tree format tree on an isolated branch, prove it with `context-tree verify`, and connect it only after the owner accepts the result. Never change the owner's current Git checkout, never push or merge without explicit authorization, and never delete content without listing it first. The format differences and conversion rules are in [references/conversion.md](references/conversion.md); read it before converting.

## 1. Detect

Locate the tree root: the directory whose `NODE.md` is the tree index (a repository root or a subtree). Run `context-tree verify --tree-path <root> --json`.

- `ok: true` and the root frontmatter has `schemaVersion: 1`: the tree is already current. Report that and change nothing; continue at step 6 only if the owner wants a project connected to it.
- Otherwise look for the First Tree markers listed in the reference's detection checklist. With none present, this is not a First Tree tree: report the findings and stop; do not guess a conversion.

## 2. Isolate

- Git: if a branch named `context-tree/migrate` exists, reuse its worktree (`git worktree list` shows it) and continue from there. Otherwise run `git -C <repo> worktree add <repo>-context-tree-migrate -b context-tree/migrate HEAD`. Record the base commit (`git merge-base HEAD <original-branch>`). The migration starts from the last commit, so uncommitted changes in the owner's checkout are neither included nor touched; if the tree subtree has any, say so and ask whether to commit them first.
- Not a Git repository: there is no branch to isolate on, so back up and convert in place. If `<dir>.pre-migration-<YYYYMMDD>` already exists, an earlier run made it: keep it and do not copy again. Otherwise run `cp -a <dir> <dir>.pre-migration-<YYYYMMDD>` and confirm the copy. Use plain `mv`/`rm` where the reference says `git mv`/`git rm`, and skip commits.

All later steps operate in the migration worktree (or the original directory when not in Git).

## 3. Plan and confirm

Run `context-tree verify --tree-path <tree-root> --json`; it checks every indexed file, so its findings plus the reference's detection checklist give the full picture. If verify is `ok: true` with `schemaVersion: 1` and the checklist finds nothing left to act on (preserved `owners` and member fields do not count), the work is done: go to step 5's review. Otherwise present one short plan: counts per rule in the reference, the default action for each, and the decisions that belong to the owner. Ask before:

- `members/` and `raw-context/`: keep as ordinary nodes (fix them like any content), move under a hidden `.archive/` directory (kept in the repository, never read or verified), or remove (still in Git history). Recommend `.archive/` for `raw-context/`, and keeping `members/` only when its nodes describe current ownership; flag member nodes that still hold template placeholder text.
- Content symlinks such as `README.md -> NODE.md` or `CLAUDE.md -> AGENTS.md`.
- A root `NODE.md` over 16 KiB that must be split into child nodes.
- Prose that names a moved or removed path, and anything else beyond the mechanical rules in the reference.

## 4. Convert

Apply the reference's rules in order, each one idempotent: check before changing, and skip what is already in the target form. Edit frontmatter with a file editor rather than ad hoc `sed`. Preserve unknown frontmatter fields (including `owners`, `type`, `role`, `domains`) and every body unless the owner chose otherwise. Do not write project instruction files: report `FIRST-TREE-` managed blocks in `AGENTS.md`/`CLAUDE.md` and leave their removal to the owner.

## 5. Verify and review

Repeat `context-tree verify --tree-path <tree-root> --json` until it returns `ok: true`; fix each remaining finding by its rule, or ask when no rule covers it. Run `context-tree read --tree-path <tree-root> --json` and read each top-level child to confirm they load. In Git, commit on `context-tree/migrate` with a message summarizing the changes, and show the owner `git diff --stat <base>..context-tree/migrate` plus the decisions made. Push and open a pull request only when authorized.

## 6. Connect

After the migrated content is on the branch the project should follow, run from each project that uses the tree:

- GitHub tree: `context-tree connect owner/repo --path <subtree> --ref <branch> --json`, then `context-tree sync` (it always prints JSON) and `context-tree read --json`.
- Local directory: `context-tree connect --path <dir> --json`, then `context-tree read --json`.

To try the result before merging, connect a scratch project to the migration worktree with `context-tree connect --path <tree-root> --json`, read it, then run `context-tree disconnect --json` (add `--tree <directory-name>` when several trees are connected) and delete the scratch project.

Old First Tree bindings in a source project (`.first-tree/source.json`, `FIRST-TREE-SOURCE-INTEGRATION` blocks in its instruction files) are not read by `context-tree`. List them and let the owner remove them. When the First Tree CLI manages the project, change its own Context Tree setting instead of editing its files.

## Rollback

Before merge: `git worktree remove <repo>-context-tree-migrate` and `git branch -D context-tree/migrate`; the original branch was never changed. After merge: revert the migration commit. Connections: `context-tree disconnect --tree <directory-or-repository-name> --json`; content is retained. Without Git: replace the directory with its `.pre-migration-` copy.

Invoke `context-tree` on PATH. If missing, install with `npm install --global @first-tree-ai/context-tree`. If a result carries `update` or prints an update notice, tell the owner once per task; offer `context-tree upgrade` when it names that command, otherwise relay which host manages the version.
