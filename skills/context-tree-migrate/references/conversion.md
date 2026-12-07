# Conversion rules

Apply in this order. Each rule checks its target state first and changes nothing when it already holds, so a rerun is safe. Paths are relative to the tree root.

## Format differences

| Area | First Tree format | Context Tree format |
| --- | --- | --- |
| Root `NODE.md` | `title`, `owners`, optional `description` | `schemaVersion: 1`, nonempty `title`, nonempty body, at most 16 KiB |
| Other nodes | `title` and `owners` required | `title` required; `description` and nonempty `soft_links` optional; other fields preserved |
| `schemaVersion` | sometimes in non-root files such as `SCOPE.md` | root `NODE.md` only |
| `members/` | special class; member nodes need `type`, `role`, `domains` | ordinary content |
| `raw-context/` | archive class, exempt from checks | ordinary content |
| Directories | some may lack `NODE.md` | every indexed directory needs a regular `NODE.md` |
| Symlinks | `README.md`, `CLAUDE.md`, `WHITEPAPER.md` links tolerated | content symlinks rejected, including `.md` instruction files |
| Tool state | `.first-tree/` (`VERSION`, `tree.json`, `bindings/`, `progress.md`, `hooks/`) | none in the tree; hidden paths are not indexed |
| Project binding | `.first-tree/source.json` and `FIRST-TREE-*` managed blocks | `.context-tree.json` written by `context-tree connect` |
| CI | `npx -p first-tree first-tree tree verify` | `npx -y @first-tree-ai/context-tree verify` |

Hidden files and directories (including `.archive/`), `node_modules`, `dist`, `build`, a top-level `scripts/`, and files named `AGENTS.md` or `CLAUDE.md` are not indexed.

## Detection checklist

`verify` reports format errors but not First Tree leftovers that are still valid. Check these directly:

- Root `NODE.md` frontmatter without `schemaVersion`.
- `owners:` in frontmatter (`grep -rln '^owners:' --include='*.md' .`).
- `members/` whose nodes carry `type`, `role`, `domains`; a `raw-context/` directory.
- A `.first-tree/` directory (`git ls-files .first-tree` for tracked files) and a `.first-tree` stanza in `.gitignore`.
- `git config core.hooksPath` pointing into `.first-tree/hooks`.
- `FIRST-TREE-` or `BEGIN CONTEXT-TREE FRAMEWORK` markers in `AGENTS.md` or `CLAUDE.md` (`grep -rlnE 'FIRST-TREE-|BEGIN CONTEXT-TREE FRAMEWORK' --include='*.md' .`).
- Workflows running `first-tree tree verify` (`grep -rln 'first-tree' .github`).
- Content symlinks (`find . -type l -not -path './.git/*'`).

## 1. Owner decisions

Apply the choices from the plan first, so later rules see the final layout:

- Move to archive: `git mv raw-context .archive/raw-context` (create `.archive/` if needed). Hidden content is kept but not read or verified.
- Remove: `git rm -r <path>`.
- Keep: leave in place; later rules make it valid.

After moving or removing, search for references to the old location (`grep -rn 'raw-context/' --include='*.md' .`). Links and `soft_links` follow rule 7. Prose that describes the old location (for example "intake lives under `raw-context/`") is now false: propose a one-line rewrite or removal to the owner rather than leaving it.

## 2. Root `NODE.md`

- Add `schemaVersion: 1` as the first frontmatter key when missing. Keep `title`, `description`, and other fields.
- If the body is empty, add one short paragraph stating what the tree covers, taken from `description` or the title.
- If the file exceeds 16 KiB, split long sections into child nodes as agreed with the owner, leaving a one-line summary and link in the root.

## 3. `schemaVersion` outside the root

Remove the `schemaVersion` key from every other file. If such a file has no `title` (a First Tree scope file such as `SCOPE.md`), add a `title` (rule 5). Fold scope text that only restates the root into the root body, after asking.

## 4. Frontmatter that no longer parses

The parser is strict YAML. Fix the value, not the meaning. The common case is an unquoted wildcard: `owners: [*]` becomes `owners: ["*"]`. Quote other values containing `*`, `&`, `!`, `@`, a leading `%`, or `: `.

## 5. Missing frontmatter or `title`

Add frontmatter with `title` taken from the first `# ` heading, otherwise from the file or directory name in plain words. Do not invent a `description`.

## 6. Directories without `NODE.md`

Create `NODE.md` with a `title` naming the area and a short body that lists the children with one Markdown link each. Do not move or rename the children.

## 7. Broken `soft_links` and links

`soft_links` entries resolve from the tree root (a leading `/` is allowed); a directory target needs its own `NODE.md`. For each broken entry:

1. If exactly one existing node matches its file name or final directory, point the entry there.
2. Otherwise remove the entry. When the list becomes empty, remove the `soft_links` key; an empty list is invalid.

Markdown body links only need to stay inside the tree; rewrite or unlink those that escape it.

## 8. Symlinks

List each content symlink with its target. As agreed: remove `README.md -> NODE.md` style links (`git rm`), and let the owner replace instruction-file symlinks such as `CLAUDE.md -> AGENTS.md` with a regular file or remove them.

## 9. First Tree tool state

- Remove tracked `.first-tree/` content with `git rm -r .first-tree` and drop the `.first-tree` stanza from `.gitignore`.
- If `git config core.hooksPath` points into `.first-tree/hooks`, the hook it ran is gone: tell the owner to run `git config --unset core.hooksPath` in each clone. The setting is local, so the migration commit cannot change it.
- Leave `package.json`, `.obsidian/`, and other host files alone unless the owner asks.

## 10. CI

In workflows that run `first-tree tree verify`, replace that command with `npx -y @first-tree-ai/context-tree verify --tree-path <subtree>`, where `<subtree>` is the tree root relative to the repository (`.` for the root). Leave the triggers unchanged. Ask before editing when the workflow does more than verification.

## 11. Managed instruction blocks

`AGENTS.md`/`CLAUDE.md` in the tree or a source project may hold `FIRST-TREE-TREE-IDENTITY` or `FIRST-TREE-SOURCE-INTEGRATION` blocks between `<!-- BEGIN ... -->` and `<!-- END ... -->` markers, or an older `BEGIN CONTEXT-TREE FRAMEWORK` section. `context-tree` neither reads nor writes them. Report their paths and leave removal to the owner.
