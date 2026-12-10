import type { Finding } from '../model.js';
import { code } from '../report/markdown.js';
import { printable } from '../report/render.js';

export const WORKFLOW_PATH = '.github/workflows/ctxlock.yml';

export const WORKFLOW = `name: ctxlock
on: pull_request

permissions:
  contents: read
  pull-requests: write   # for the pull request comment

jobs:
  context:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0   # ctxlock compares against the base commit, so it needs the history
      - uses: SatyamSingh-Git/ctxlock@v0   # follows 0.x releases; @v0.2.0 or a commit SHA pins exactly
        with:
          # 'true' also uploads findings to GitHub code scanning; it needs security-events: write. See
          # https://github.com/SatyamSingh-Git/ctxlock/blob/main/the-guide/github-action.md#code-scanning
          sarif: 'false'
`;

const MAX_LISTED = 10;

// What lint finds today. The onboarding pull request's own check shows only new findings, and adding
// config creates none, so this is where a reviewer sees what ctxlock would say about the repository.
export function summary(findings: Finding[], format: 'text' | 'markdown'): string {
  const n = (s: Finding['severity']) => findings.filter((f) => f.severity === s).length;
  const counts = `${n('must')} must, ${n('should')} should, ${n('info')} info`;
  const musts = findings.filter((f) => f.severity === 'must').slice(0, MAX_LISTED);
  const where = (f: Finding) => (f.path === undefined ? '' : `${f.path}${f.line ? `:${f.line}` : ''}`);
  const rows =
    format === 'text'
      ? musts.map((f) => `  ${printable(f.rule)}  ${printable(where(f))}  ${printable(f.message)}`)
      : musts.map((f) => `- ${code(f.rule)} ${where(f) ? `${code(where(f))} ` : ''}— ${code(f.message)}`);
  const more = n('must') > musts.length ? [`and ${n('must') - musts.length} more must findings`] : [];
  const closing = "From the next pull request, a new must finding fails ctxlock's check.";
  if (format === 'text') return [counts, ...rows, ...more, closing].join('\n');
  // A line right after a markdown list would continue its last item.
  return [counts, rows.join('\n'), ...more, closing].filter(Boolean).join('\n\n');
}
