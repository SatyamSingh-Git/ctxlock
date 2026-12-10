# The GitHub Action

Runs [`ctxlock diff`](commands.md#ctxlock-diff) on every pull request, and, when you give it Claude credentials, [`ctxlock eval`](evals.md) too. It shows the result in the job summary and in one pull request comment, which is updated on each push. The check fails when the pull request adds a `must` finding or an execution-affecting change. The behavioral check is advisory unless you ask it to fail on a regression.

> **Status:** the Action is built, and has run on [a live pull request](https://github.com/SatyamSingh-Git/ctxlock/pull/1). There it:
> - passed a harmless change;
> - posted one comment, and updated that same comment on the next push;
> - said the behavioral section was skipped, as there were no credentials;
> - failed the check on a hidden character.

## Add it to a repository

```yaml
# .github/workflows/ctxlock.yml
name: ctxlock
on: pull_request

permissions:
  contents: read
  pull-requests: write

jobs:
  context:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: SatyamSingh-Git/ctxlock@v0
```

Two lines matter:
- **`fetch-depth: 0`.** `actions/checkout` clones only the latest commit by default, and ctxlock needs the base commit to compare against. Without the history, the check stops with `base ref <sha> not found — in GitHub Actions use actions/checkout with fetch-depth: 0`.
- **`pull-requests: write`.** This lets the Action post its comment. Without it, the result appears in the job summary only.

`@v0` moves to each 0.x release. To take updates only when you choose, use `@v0.2.0`, or a commit SHA, which no one can move.

The Action builds ctxlock from its own source on the runner (Node 22, `npm ci`, `npm run build`), then reads your checkout. Node 22 stays on the `PATH` for later steps in the same job; a step that needs another version should set it up again. It never writes to your repository, and nothing it reads is sent anywhere. The pull request comment is the only thing it posts.

## Inputs and output

| Input | Default | Meaning |
|---|---|---|
| `base` | `github.event.pull_request.base.sha` | The ref to compare against. On events other than `pull_request`, pass one, for example `origin/main` |
| `fail-on-must` | `'true'` | `'false'` reports without failing the check |
| `comment` | `'true'` | `'false'` skips the pull request comment |
| `claude_code_oauth_token` | none | A token from `claude setup-token`, from a secret. Turns on the behavioral check |
| `anthropic_api_key` | none | An Anthropic API key, from a secret. Used instead of the token when both are set |
| `eval` | `auto` | `false` never runs the behavioral check, even with credentials |
| `fail-on-regression` | `'false'` | `'true'` fails the check on a gated regression (see [evals](evals.md#reading-the-result)) |
| `claude-code-version` | `2.1.292` | The Claude Code version installed for the behavioral check |
| `sarif` | `'false'` | `'true'` uploads `lint`'s findings to GitHub code scanning. The workflow needs `security-events: write`. See [Code scanning](#code-scanning) |

| Output | Meaning |
|---|---|
| `exit-code` | `0` clean, `1` must-fix issues, `2` could not run, including a crash. Empty on a push that only uploads SARIF, where no diff runs ([code scanning](#code-scanning)) |
| `eval-exit-code` | The behavioral check: `0` done, `1` a gated regression, `2` could not run. Empty when it did not run |

## The behavioral check

With a credential, the Action installs Claude Code at `claude-code-version` and runs `ctxlock eval` against the same base. Probes run only when the pull request changes a unit a probe names, so most pull requests start no run at all.

```yaml
      - uses: SatyamSingh-Git/ctxlock@v0
        with:
          claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

- **Which credential.** `claude setup-token` makes a one-year token tied to the subscription of whoever ran it, and runs then count against that person's usage. For a secret shared across repositories, Claude Code's documentation recommends an API key from the Claude Console. Only the credential you set is passed on: an empty `ANTHROPIC_API_KEY` would otherwise override the token.
- **What it costs.** By default, 3 runs per arm, at most 24 runs and 20 minutes per check. One probe is 6 runs, and a short probe takes a few seconds each. The comment ends with the runs, the time, the cost Claude Code reports, and the 7-day usage window before and after.
- **The cache.** Base results are cached with `actions/cache` under the base commit, so pushing to a pull request again does not re-run its base arm while the base stays the same. GitHub keeps each pull request's caches to that pull request, so two pull requests do not share them.
- **What is sent to Anthropic.** The repository's context, the files the agent reads, and the probe prompts, through Claude Code. What the agent tried to do never reaches the comment, the summary or the log.
- **When it cannot run,** for example with an expired token, the comment says so, and the job shows a warning, not a failure.

## What fails the check

- **A new `must` finding:** hidden Unicode, a hidden HTML comment, a skill whose frontmatter agents cannot load. See [rules.md](rules.md).
- **An execution-affecting change:** a hook, MCP server, command setting, environment variable, auto-approval or plugin in agent config, or a hook or `allowed-tools` entry in a skill's frontmatter, that is new or changed. Reordering or reformatting a settings file is not a change. Subagent and command files (`.claude/agents/`, `.claude/commands/`) are not read yet.
  - This covers the other agents ctxlock finds: Copilot's hooks and `copilot-setup-steps.yml`, Cursor's and Kiro's MCP servers, OpenCode plugins, and so on ([other agents' files](other-agents.md)).
  - In those, any edit to a file ctxlock does not read field by field is a change, reformatting included.
- **ctxlock could not run:** a missing base ref, an invalid `ctxlock.yaml`, or a crash. Any exit code other than 0 and 1 fails the check. The job summary says which.

A `must` finding that was already on the base branch is counted in the comment but does not fail the check.

The pull request is checked with the **base branch's** `ctxlock.yaml` settings. A pull request that adds `L1-hidden-unicode: "off"` next to hidden text is still checked with the rule on, and the setting takes effect once it is merged. To accept execution-affecting changes without failing, set this on the base branch:

```yaml
lint:
  severity:
    L2-exec-config-changed: should
```

## The comment

The comment starts with `### ctxlock · context check` and a status line (`❌ 2 must-fix` or `✅ no must-fix issues`). Then it has:
- the changed units;
- what they reach, when `ctxlock.yaml` declares it ([the graph](graph.md)): the units that depend on them, the consumers that use those units, and the owners whose approval the change needs. It never fails the check;
- a before → after budget table;
- the new findings by severity;
- the execution-affecting changes;
- a count of resolved findings;
- the behavioral section, `### ctxlock · behavioral check`, when it ran: a table of probes with base and head results, whether the agent loaded the changed unit, the tokens per run, and the cost. Without credentials, a line saying it was skipped.

Every path, name, owner and message from your repository is shown as code, so a file cannot use the comment to notify someone with `@name` (not even an owner the change needs), hide text, or load images. Line breaks in that text become spaces, so it cannot end the code early. When ctxlock cannot run, the comment gives the reason the same way. If it crashed before writing anything, the comment says so and the reason is in the job log; ctxlock's error output never goes into the comment.

## Code scanning

With `sarif: 'true'`, the Action also runs `ctxlock lint --format sarif` and uploads the result with `github/codeql-action/upload-sarif@v4`, category `ctxlock`. Findings then appear as code-scanning alerts in the repository's Security tab, and as annotations on the lines a pull request changes.

```yaml
on:
  pull_request:
  push:
    branches: [main]   # code scanning compares pull requests with this analysis

permissions:
  contents: read
  pull-requests: write
  security-events: write   # for the upload
  actions: read            # private repositories only, for the upload

jobs:
  context:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: SatyamSingh-Git/ctxlock@v0
        with:
          sarif: 'true'
```

- **The push to main matters.** Code scanning tells what a pull request introduces by comparing it with an analysis of the base branch. On a `push` event with `sarif` on and no base, the Action uploads only the SARIF: there is no diff, comment or behavioral check, and the job passes unless the SARIF could not be written. Any other event without a base, such as `workflow_dispatch` or `merge_group`, still could not run, so a misconfigured check stays red.
- **Pull requests still pass or fail on `diff`, judged from the base branch.** The SARIF comes from `lint` on the pull request's own head, so the head's `ctxlock.yaml` decides which alerts show, never whether ctxlock's check passes.
- **Code scanning adds a check of its own, "Code scanning results".** By default it fails on new `error` results. A `must` is an `error`, a `should` a `warning`, and an `info` a `note`.
  - That usually agrees with ctxlock's check. It differs in four cases:
    - **`fail-on-must` is `'false'`.**
    - **The pull request changes `ctxlock.yaml`.** The SARIF uses the head's settings, while ctxlock's check uses the base's.
    - **The pull request adds or changes a hook, MCP server or other execution config.** ctxlock's check fails on that (`L2-exec-config-changed`), but in `lint`'s SARIF each such item is an `L2-exec-config` note, so code scanning does not fail on it.
    - **The base branch has no `ctxlock` analysis yet.** This is the case before the first push upload, or for a pull request into a branch that never runs the workflow on push. Code scanning then has nothing to compare the pull request with.
  - The threshold, and whether that check is required, are set in the repository's code-scanning settings and rulesets.
- **A finding stays one alert when it moves.** Each result's fingerprint is built from the key `diff` uses to decide what is new, plus the file:
  - the rule;
  - the unit, or the file when there is no unit;
  - the hidden text's own fingerprint for L1, or else the message without numbers;
  - then the file itself, so a finding in one file of a skill never takes over another file's alert.

  Two identical findings in one file stay two alerts.
- **Findings with no file in the repository are left out**, such as "no owners" when there is no `ctxlock.yaml`, or a generated file that is missing. They still appear in `lint`'s output and in the pull request comment.
- **Where the upload cannot work, the Action warns instead of failing.** That covers pull requests from forks, which get a read-only token, private repositories without GitHub Code Security, and private repositories whose workflow leaves out `actions: read`.
- **The upload step warns once per result**, "Calculated fingerprint of … but found existing inconsistent fingerprint value …". `upload-sarif` computes its own line hash, finds ctxlock's in the field it would fill, and keeps ctxlock's, which is what lets an alert survive a move. The warnings are noise, not a failure.
- **In VS Code**, write the file with `npx ctxlock lint --format sarif > ctxlock.sarif` and open it with Microsoft's SARIF Viewer extension.

This repository's own `self-test` workflow uploads this way. Its first upload, from a push to main on 2026-11-28, made an analysis with tool `ctxlock`, category `ctxlock` and 0 results, because `ctxlock lint .` is clean here. The pull-request side was checked on 2026-12-10, on a public scratch repository, [ctxlock-live-check](https://github.com/SatyamSingh-Git/ctxlock-live-check), set up as above:
- a push to main gave an analysis with 2 results, an `L1-hidden-unicode` error and an `L10-owner` warning;
- a pull request that added a U+202E on a new line failed ctxlock's check, and code scanning's "ctxlock" check failed with "1 new alert including 1 error", annotated on that line;
- the two findings already on main were not counted as new.

## Pull requests from forks

GitHub gives workflows on fork pull requests a read-only token, so the comment cannot be posted. That step is allowed to fail, and the result is still in the job summary and the check status. Fork pull requests get no secrets either, so the behavioral check is skipped, and the summary says so. `pull_request_target` would give the job a write token, but it also gives it your repository's secrets next to the fork's files. GitHub's security guidance advises against combining it with a checkout of the pull request. ctxlock never runs the files it reads, but other steps in the same job might. With the behavioral check it is worse: the fork's context would steer an agent holding your Claude credential. Use `pull_request`.
