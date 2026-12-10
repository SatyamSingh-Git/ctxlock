# `ctxlock init` and `init --pr`: Implementation Plan (Plan 18)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `ctxlock init` writes a commented `ctxlock.yaml` and the ctxlock workflow, and `init --pr` offers them as one onboarding pull request without touching the user's checkout.

**Architecture:**
- **`src/init/infer.ts`** turns a scan and git authorship into config text, with a provenance comment on every value.
- **`src/init/files.ts`** holds the workflow text and the findings summary.
- **`src/init/pr.ts`** builds a commit with git plumbing against a temporary index, pushes it, and runs `gh`.
- **`src/cli.ts`** gains the `init` command.

**Tech Stack:** TypeScript ESM, Node 22, vitest, commander, git, gh. No new dependency.

**Spec:** [docs/superpowers/specs/2026-12-10-ctxlock-init-design.md](../specs/2026-12-10-ctxlock-init-design.md). Approved by Satyam on 2026-12-10.

## Global Constraints

- **Files:** `ctxlock.yaml` and `.github/workflows/ctxlock.yml`. Neither is ever written over.
- **The branch** is `ctxlock/onboarding`, the commit message is `ctxlock: onboarding`, and the pull request title is `Add ctxlock: context CI for agent files`.
- **Folder words for `lint.ignore`**, compared without regard to case: `test`, `tests`, `__tests__`, `fixture`, `fixtures`, `spec`, `spikes`, `example`, `examples`, `vendor`, `third_party`.
- **Owner suggestions:** only from GitHub noreply emails (`<id>+<handle>@users.noreply.github.com` or `<handle>@users.noreply.github.com`) with more than half the commits. Always commented out, at most 20, sorted by path.
- **The summary** lists up to 10 `must` findings. Text goes through `printable`, and markdown through `code()` from `src/report/markdown.ts`.
- **Exit codes:** 0 done, 2 could not run (an `InitError`). Init never exits 1.
- **`--pr` never touches** the working tree, the index, `HEAD` or the current branch.

## Review Focus

1. **A repository where every context file sits under `tests/fixtures/`**: the ignore line appears, and the generated file still parses through `loadRegistry`. → Task 1 test.
2. **A unit path with spaces** (`docs/My Rules.md`) in an ignore pattern or a suggestion: the YAML stays valid, because every path is double-quoted with JSON escaping. → Task 1 test.
3. **`--pr` run while the user has uncommitted changes and another branch checked out**: afterwards `git status --porcelain` and `HEAD` are byte-for-byte the same. → Task 2 test.
4. **A second `--pr` after the branch exists on origin**: exit 2, naming the branch, with nothing pushed. → Task 2 test.
5. **`gh` missing**: the branch is still pushed, the compare link is printed, and the exit is 0. → Task 2 test.

---

### Task 1: Inference, the files and the summary

**Files:**
- Create: `src/init/infer.ts`, `src/init/files.ts`, `tests/init/infer.test.ts`

**Interfaces:**
- Produces, in `src/init/infer.ts`:
  - `export type AuthorsOf = (paths: string[]) => Promise<string[]>`, giving one email per commit, newest first;
  - `export async function inferConfig(scan: ScanResult, authorsOf: AuthorsOf | null, today: string): Promise<string>`, returning the `ctxlock.yaml` text. `null` means "not a git repository", so there are no owner suggestions.
- Produces, in `src/init/files.ts`:
  - `export const WORKFLOW: string`, the README's workflow plus `sarif: 'false'` with a comment;
  - `export function summary(findings: Finding[], format: 'text' | 'markdown'): string`.

- [ ] **Step 1: Write the failing tests** in `tests/init/infer.test.ts`, using `scanRepo(memReader(files))` for the scan.
  - `writes harnesses only when one agent's files are here, with the files named`:
    - `{ 'CLAUDE.md': 'x', '.claude/rules/api.md': 'y' }` gives text containing `harnesses: [claude-code]` and a comment naming `CLAUDE.md`;
    - `{ 'AGENTS.md': 'x' }` gives `harnesses: [codex]`;
    - both, or neither, give no `harnesses:` line.
  - `ignores fixture, example and vendor folders, once each, with a count and an example`: units at `tests/fixtures/okf/AGENTS.md`, `tests/fixtures/okf/b/AGENTS.md`, `Examples/demo/CLAUDE.md` and `AGENTS.md` give `lint.ignore` exactly `['Examples/**', 'tests/**']`, each with a comment like `# 2 context files, e.g. tests/fixtures/okf/AGENTS.md`.
  - `suggests owners only from GitHub noreply addresses with a majority, commented out`:
    - with `authorsOf` returning `['12+sam@users.noreply.github.com', '12+sam@users.noreply.github.com', 'a@b.com']` for `AGENTS.md`, the text contains `#     owner: "@sam"   # from git log: 2 of 3 commits`;
    - a unit whose emails are all `a@b.com` gets no line;
    - a unit CODEOWNERS covers gets no line;
    - with `authorsOf` set to `null`, there are no `owner` lines.
  - `every generated file parses back through loadRegistry, paths with spaces included`: for each case above, plus a unit at `docs/My Rules.md` under `spec/`, `loadRegistry(memReader({ 'ctxlock.yaml': text }))` resolves, and its `lint.ignore` equals the inferred list.
  - `summary counts findings and lists up to 10 musts, escaped for each format`:
    - 12 must findings give 10 rows and the counts line `12 must, 0 should, 0 info`;
    - a message with ESC gives `?` in text;
    - in markdown, every path and message is a code span (through `code()`).

- [ ] **Step 2: Run and watch them fail.** Run `npx vitest run tests/init/infer.test.ts`. Expected: FAIL, because the modules don't exist.

- [ ] **Step 3: Implement.**
  - Every path is written with `JSON.stringify`.
  - The header lines are `# Generated by ctxlock init on <today>. Every value says where it came from; see https://github.com/SatyamSingh-Git/ctxlock/blob/main/the-guide/configuration.md` and then `version: 1`.
  - The suggestions are a commented `# units:` block.

- [ ] **Step 4: Run and mutation-check.** The tests must PASS, then run `npx tsc --noEmit -p .`. Mutations to run:
  - accept non-noreply emails;
  - drop the majority rule;
  - drop nested-folder deduplication;
  - make the folder match case-sensitive.

  Each must fail a test.

- [ ] **Step 5: Commit and push.** `feat: init infers a commented ctxlock.yaml: agents present, fixture folders, owner suggestions from git`.

### Task 2: `ctxlock init` and `init --pr`

**Files:**
- Create: `src/init/pr.ts`, `tests/init/pr.test.ts`
- Modify: `src/cli.ts`, which gains the `init [dir]` command with `--pr`, `--gh <path>` and `InitError` among the known errors.
- Test: `tests/cli.test.ts`, a new `describe('ctxlock init')` at the end.

**Interfaces:**
- Consumes: `inferConfig`, `WORKFLOW` and `summary` (Task 1).
- Produces, in `src/init/pr.ts`:
  - `export class InitError extends Error {}`;
  - `export async function openOnboarding(root: string, files: Record<string, string>, body: string, gh: string): Promise<{ branch: string; url: string | null; opened: boolean }>`. It does steps 2 and 4 to 7 of the spec's `--pr` section, from the base onwards. The caller does the scan at the base, using `onboardingBase(root): Promise<{ base: string; branch: string }>`, also exported.

- [ ] **Step 1: Write the failing tests.**

  The fixture: `gitRepo` makes a repository with `AGENTS.md`, and a bare clone of it serves as `origin`. The working repository then gets `git remote add origin <bare>`, `git push origin HEAD:main`, and `git remote set-head origin main`.
  - `init --pr pushes ctxlock/onboarding off the default branch and never touches the checkout`:
    - before the run, check out a new local branch `work` and write an uncommitted `NOTES.md`;
    - afterwards `git status --porcelain` and `git rev-parse HEAD` are unchanged;
    - `git ls-tree -r --name-only refs/heads/ctxlock/onboarding` in the bare repository lists `AGENTS.md`, `ctxlock.yaml` and `.github/workflows/ctxlock.yml`;
    - its parent is `main`.
  - `a fake gh gets the base, the branch, the title and a body with the summary`: `--gh` points at a node script that writes its argv and the body file's contents into a JSON file. Assert `--base main --head ctxlock/onboarding`, the title, and a body containing `must`.
  - `with gh missing, the branch is still pushed and the exit is 0`: `--gh` points at a path that does not exist. stdout contains `Branch ctxlock/onboarding pushed`.
  - `a second run, or a base that already has ctxlock.yaml, is exit 2 and pushes nothing`: both cases check the stderr reason, and the bare repository's refs are unchanged.
  - `no origin remote is exit 2`.

  In `tests/cli.test.ts`:
  - `init writes both files and never writes over one`:
    - a temp folder gets both files, and the stdout lists them;
    - a second run reports both as already present and leaves the contents byte-for-byte the same;
    - the exit is 0 both times.

- [ ] **Step 2: Run and watch them fail.** Run `npx vitest run tests/init tests/cli.test.ts -t "init"`. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - All git calls use `execFile('git', [...], { cwd })`. The commit uses the environment `{ ...process.env, GIT_INDEX_FILE: <tmp>/index }`, from `mkdtemp`, removed in `finally`.
  - The compare URL comes from an `origin` URL that matches `github.com[:/]<owner>/<repo>(.git)?`.
  - `gh` is spawned with `execFile(gh, [...])`. An ENOENT error, or a non-zero exit, falls back to the link.

- [ ] **Step 4: Run, typecheck and mutation-check.** Mutations to run:
  - commit against `HEAD` in place of the base;
  - drop the existing-branch refusal;
  - write the working tree's index in place of the temporary one;
  - exit 1 when `gh` fails.

  Each must fail a test.

- [ ] **Step 5: Commit and push.** `feat: ctxlock init writes the config and workflow, and init --pr opens them as one onboarding pull request`.

### Task 3: Docs and a live run

**Files:**
- Modify: `the-guide/commands.md` (a `ctxlock init` section), `README.md` (an "Or run `npx ctxlock init --pr`" line under "On pull requests"), `journey/decisions.md` (D137–D139), `journey/README.md`
- Create: `journey/24-init.md`

- [ ] **Step 1: Live run.**
  - Run `node dist/cli.js init F:/ctxlock-live/repos/plano` into a scratch copy of that repository, never the original, and paste the real generated `ctxlock.yaml` into the guide.
  - Then run `init --pr` against a local bare clone with a fake `gh`. No GitHub pull request is opened.
- [ ] **Step 2: Docs.**
  - D137: only what ctxlock cannot derive is written.
  - D138: owner suggestions come only from noreply emails and are commented out.
  - D139: `--pr` uses git plumbing off the remote's default branch.

  Then the journey chapter.
- [ ] **Step 3: `npm run ci`, commit and push.** Commit `docs: ctxlock init, an onboarding pull request in one command`.
