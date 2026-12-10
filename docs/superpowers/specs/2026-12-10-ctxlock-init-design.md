# `ctxlock init` and `init --pr`: design

Status: approved by Satyam on 2026-12-10. He chose:
- B: the pull request carries `ctxlock.yaml` and the workflow;
- A: git plumbing plus `gh`.

He then said to start the work. Everything marked "my call" is the author's. The builder check was a self-read, not a fresh reviewer, at Satyam's request for speed.

## Why

A new team should get value before learning `ctxlock.yaml`. The risk report's answer, from Renovate's onboarding pattern, is one reviewable pull request that changes nothing until merged. In it, every value ctxlock inferred carries a comment saying where it came from. Google found per-user configuration led to declining use, so all of this is project-level and committed.

## Goals

- **`ctxlock init [dir]`** writes `ctxlock.yaml` and `.github/workflows/ctxlock.yml` into the working tree. It never writes over an existing file: one that exists is left alone and reported. It then prints what it wrote, and the findings summary.
- **`ctxlock init --pr [dir]`** puts the same two files on a new branch, `ctxlock/onboarding`, off the remote's default branch, pushes it, and opens a pull request with `gh`. The working tree, the index and the current branch are never touched.
- **Only what ctxlock cannot already work out goes in the config**, each value with a comment saying where it came from. Anything not certain is a commented-out suggestion.
- **The pull request description says what ctxlock finds today.** The pull request's own check shows only new findings, and adding config creates none.

## Non-goals

- Updating an existing onboarding branch or pull request. A second run refuses and names it.
- Hosts other than GitHub for the pull request itself. The branch still pushes anywhere, and the link to open a pull request is printed only for GitHub remotes.
- Writing CODEOWNERS, or `consumers`, `eval`, `limits` or `upstream` sections.
- Skipping the pull request comment when no context changed. The risk report pairs this with init, but it is a separate change to the Action.

## Anti-goals

- **Copying what ctxlock already derives**, such as owners from CODEOWNERS, OKF bundles or default agents. A second copy drifts, which is the upkeep cost this exists to remove.
- **Touching the user's checkout**: the working tree, the index, `HEAD` or the current branch.
- **Writing over a file**, or writing a live value whose origin the comment does not state.

## Approaches

- **A. Git plumbing plus `gh` (chosen).** `read-tree`, `hash-object` and `update-index` into a temporary index, then `write-tree`, `commit-tree` and `push`, so nothing is checked out. `gh pr create` opens the pull request. Without `gh`, the branch still pushes and a link is printed.
- B. A temporary worktree plus `gh`. Rejected: it runs the repository's checkout hooks and leaves more to clean up on failure.
- C. GitHub's REST API with a token. Rejected: token handling and HTTP code, for GitHub only anyway.

## Design

### What gets inferred (`src/init/infer.ts`), each with its comment

- **`harnesses`.** Claude Code's files are `CLAUDE.md`, `CLAUDE.local.md` or anything under `.claude/`; Codex's are `AGENTS.md` or anything under `.codex/`.
  - When the repository has files for exactly one of the two, write that one, with a comment like `# only Claude Code files here (CLAUDE.md, .claude/rules/api.md)`.
  - When it has both or neither, write nothing, because the default is both.
  - The comment names up to three files.
- **`lint.ignore`.** Find unit paths with a folder segment from `test`, `tests`, `__tests__`, `fixture`, `fixtures`, `spec`, `spikes`, `example`, `examples`, `vendor` or `third_party`; compare without regard to case (my call).
  - Each such top folder, up to and including that segment, becomes `"<folder>/**"`, with a comment like `# 3 context files, e.g. tests/fixtures/okf/AGENTS.md`.
  - The folders are sorted, and a folder inside one already listed is dropped.
- **Owner suggestions.** For each unit with no owner in CODEOWNERS (`unitOwners` comes back empty):
  - read `git log --format=%ae -- <unit's files>`;
  - when one email has more than half the commits and is a GitHub noreply address, write a commented `# owner: "@<handle>"   # from git log: 14 of 17 commits`. A noreply address is `<id>+<handle>@users.noreply.github.com` or `<handle>@users.noreply.github.com`.
  - Otherwise, add nothing for that unit. Names and plain emails are not handles (my call: a wrong handle is worse than none).
  - All suggestions are commented out under a `units:` block that is itself commented, so the file stays valid YAML whatever is uncommented by hand. At most 20 units, sorted by path.
  - Outside git there are no suggestions.
- **The header:** `version: 1`, a line saying ctxlock generated this file on that date, and a link to `the-guide/configuration.md`.

The YAML is written as text, not through the yaml library, so the comments stay. A test parses every generated file back through `loadRegistry`.

### The workflow (`src/init/files.ts`)

It is exactly the README's workflow, at `.github/workflows/ctxlock.yml`, plus `sarif: 'false'` with a comment pointing at the code-scanning section. My call: SARIF stays off, because it needs permissions a new repository may not grant.

### The summary

Both commands print it, and the pull request description carries it:
- the counts of `must`, `should` and `info` from `lint` on the scanned tree;
- up to 10 `must` findings as `rule  path:line  message`, every cell through `printable` in text and through the same code-span escaping as the `diff` markdown in the description;
- a line on what merging changes: "From the next pull request, a new must finding fails ctxlock's check."

### `--pr`

1. **The repository.** `dir` must be inside a git repository with an `origin` remote. Otherwise ctxlock stops with an `InitError` and exit 2.
2. **The base.** `git fetch origin` (no other side effects), then the base is `refs/remotes/origin/HEAD`. If that is not set, ctxlock tries `git remote set-head origin --auto`, and then `main` and `master`. My call: the pull request targets what the remote calls default.
3. **The scan.** The scan, inference and summary use `gitReader` at the base commit, not the working tree, so the pull request matches what it targets.
4. **The refusals.** ctxlock stops if the base already has `ctxlock.yaml`, or if `origin` already has `ctxlock/onboarding` (`git ls-remote --heads origin ctxlock/onboarding`). An existing workflow file is left out of the commit and named in the description.
5. **The commit.** A temporary `GIT_INDEX_FILE` under the OS temp folder, then `read-tree <base>`, then `hash-object -w --stdin` and `update-index --add --cacheinfo 100644,<sha>,<path>` for each file, then `write-tree`, then `commit-tree -p <base> -m "ctxlock: onboarding"`. It uses the user's git identity; if there is none, git's own error is reported with exit 2.
6. **The push.** `git push origin <commit>:refs/heads/ctxlock/onboarding`, with the user's own credentials, since this is their repository.
7. **The pull request.** `gh pr create --base <default> --head ctxlock/onboarding --title "Add ctxlock: context CI for agent files" --body-file <tmp>`.
   - The `gh` command comes from a `--gh <path>` option, default `gh`, as `eval`'s `--claude` does.
   - If `gh` fails or is missing, ctxlock prints "Branch ctxlock/onboarding pushed. Open the pull request: <url>". The URL is `https://github.com/<owner>/<repo>/compare/<base>...ctxlock/onboarding?expand=1` for GitHub remotes, and just "branch pushed" otherwise. It exits 0: the branch is the deliverable.
8. **The exit codes:** 0 done, 2 could not run. Init never exits 1.

## Left to the builder

- Module layout inside `src/init/`.
- The exact comment wording, within the facts listed.
- The docs:
  - a `ctxlock init` section in `the-guide/commands.md`;
  - the README's "On pull requests" gains "or run `npx ctxlock init --pr`";
  - decisions and a journey chapter.
- A live check:
  - `init` on this repository, where it should infer nothing new, since it has a config;
  - `init --pr` against a local bare repository standing in for origin, with a fake `gh`.

  No real GitHub pull request is opened without Satyam asking.
