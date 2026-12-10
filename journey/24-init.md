# 24. An onboarding pull request in one command

The fourth part of Now 4, adopter trust ([design](../docs/superpowers/specs/2026-12-10-ctxlock-init-design.md), [plan](../docs/superpowers/plans/2026-12-10-ctxlock-init.md)).

Adopting ctxlock meant copying a workflow from the README and writing a `ctxlock.yaml` from the configuration guide. The risk report's answer was a generated config where every value says where it came from, offered as one pull request to review, as Renovate does. Satyam chose that the pull request carries both the config and the workflow (B), and that it is built with git plumbing and opened with `gh` (A), both on 2026-12-10. The rest were my calls, D137 to D139.

## What exists now

- **`ctxlock init [dir]`** writes `ctxlock.yaml` and `.github/workflows/ctxlock.yml`, never over a file that exists, and prints what `lint` finds today.
  - The config holds only what ctxlock cannot derive: `harnesses` when one agent's files are present, `lint.ignore` for test, fixture, example and vendored folders, and owner suggestions, commented out, from GitHub noreply emails in the git log.
  - Each value has a comment naming its source, such as `# only Codex files here (AGENTS.md)` or `# from git log: 14 of 17 commits`.
  - The workflow is the README's, with `sarif: 'false'`.
- **`ctxlock init --pr`** commits the two files on top of what `origin` calls its default branch, in a temporary index, pushes `ctxlock/onboarding` and runs `gh pr create`. The description carries the findings summary, since the pull request's own check shows only new findings and adding config makes none.
  - The checkout, the index and the current branch never change; a test commits local work and leaves an uncommitted file, and checks all three after.
  - Without a working `gh`, the branch is still pushed, and ctxlock prints a compare link. Exit 0: the branch is the deliverable.
  - It refuses, with exit 2, a default branch that already has `ctxlock.yaml` and an `origin` that already has the branch.

## Live

- **`init` on scratch clones of the three live repositories.** plano got only `version: 1`: it has both Claude Code and Codex files, no fixture folders, and no noreply authors in a shallow clone's history. That is right, and it is what D137 asks for: nothing guessed. openai-agents-python and vercel-labs/skills each got `harnesses: [codex]`. On openai-agents-python, the next run's info findings went from 15 to 1, the 14 `L11-coverage` notes on skills Claude Code would not load.
- **`init --pr` against a local bare repository standing in for `origin`, with the stand-in `gh`.** The branch held exactly the two new files on top of `main`, the working tree had no changes, `gh` got `--base main --head ctxlock/onboarding` and the description, and a second run stopped with exit 2. No GitHub pull request was opened.

## What went wrong, and was caught

- **A relative `--gh` path pointed into the repository.** `gh` runs with the repository as its folder, so `--gh tests/helpers/fake-gh.mjs` named a file that is not there, and `init --pr` fell back to "branch pushed". The tests gave an absolute path, as their own helper resolves it; the live run typed what a person would. It is now resolved from where ctxlock runs, as `eval --claude` already did, with a test that failed first.
- **Two mutations survived Task 2's first tests.** Committing on top of the local `HEAD` instead of origin's branch, and scanning the working tree instead of that branch, both passed, because the test repository's `main` and its origin were the same commit. The test now commits local work, with a fixture folder origin lacks, and checks that the config does not name it.
- **The final review reproduced four more**, each now fixed with a test that failed first:
  - plain `init` from a subfolder wrote files there, where GitHub and ctxlock never read them;
  - `init` in a repository with no commits yet stopped on `git log`;
  - a skill folder named `test` or `spec` was lint-ignored as a test folder;
  - and in a fork's clone, `gh` was not pinned to `origin`, so it could have opened the pull request on the upstream project.
- **Task 1's code went in before its tests ran.** It is in [mistakes](mistakes.md); a mutation run stood in for the missing red runs.
- **Live on GitHub, after the 0.2.0 release moved `v0` (2026-12-10).** On a public scratch repository, [ctxlock-live-check](https://github.com/SatyamSingh-Git/ctxlock-live-check), `init --pr` with the real `gh` opened [pull request #1](https://github.com/SatyamSingh-Git/ctxlock-live-check/pull/1) and left the checkout clean. Its config inferred `harnesses: [codex]`, the `tests/**` ignore and an owner from noreply commits. Its own check passed and commented. Two things showed up there that no test had:
  - GitHub folded the description's closing line into the last finding's bullet, because a markdown line right after a list continues its last item. It is fixed, with a test.
  - Adding the config makes two new "no owner" findings, one on the fixture file the new ignore covers, because the pull request is judged with the base's settings. It is by design, and it is the first thing an adopter sees.
- **Not checked live:** owner suggestions on a repository with a long history and several noreply authors.
