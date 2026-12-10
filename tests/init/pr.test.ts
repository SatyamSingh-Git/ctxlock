import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { main } from '../../src/cli.js';
import { cleanup, git, gitRepo, tempDir, writeTree } from '../helpers/repo.js';

afterAll(cleanup);

const GH = resolve('tests/helpers/fake-gh.mjs');

async function cli(...argv: string[]) {
  let stdout = '';
  let stderr = '';
  const code = await main(argv, { stdout: (s) => (stdout += s), stderr: (s) => (stderr += s) });
  return { code, stdout, stderr };
}

// A working repository whose origin is a local bare clone, with main as the remote's default branch.
async function withOrigin(files: Record<string, string> = { 'AGENTS.md': `Use pnpm.${String.fromCodePoint(0x200b)}\n` }) {
  const { dir } = await gitRepo([files]);
  const origin = join(tempDir(), 'origin.git');
  git(dir, 'clone', '-q', '--bare', dir, origin);
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'fetch', '-q', 'origin');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  const log = join(tempDir(), 'gh.log');
  const scenario = join(tempDir(), 'scenario.json');
  writeFileSync(scenario, '{}');
  process.env.FAKE_GH_LOG = log;
  process.env.FAKE_GH_SCENARIO = scenario;
  return { dir, origin, log, scenario };
}

const refs = (origin: string) => git(origin, 'for-each-ref', '--format=%(refname) %(objectname)');

describe('ctxlock init --pr', { timeout: 60_000 }, () => {
  it('pushes ctxlock/onboarding off the default branch and never touches the checkout', async () => {
    const { dir, origin } = await withOrigin();
    git(dir, 'checkout', '-q', '-b', 'work');
    writeTree(dir, { 'tests/fixtures/CLAUDE.md': 'local only\n' });
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'local work');
    writeTree(dir, { 'NOTES.md': 'mine, uncommitted\n' });
    const before = [git(dir, 'status', '--porcelain'), git(dir, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')];

    const { code } = await cli('init', dir, '--pr', '--gh', GH);

    expect(code).toBe(0);
    expect([git(dir, 'status', '--porcelain'), git(dir, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')]).toEqual(before);
    expect(git(origin, 'ls-tree', '-r', '--name-only', 'refs/heads/ctxlock/onboarding').split('\n').sort()).toEqual(['.github/workflows/ctxlock.yml', 'AGENTS.md', 'ctxlock.yaml']);
    expect(git(origin, 'rev-parse', 'refs/heads/ctxlock/onboarding^')).toBe(git(origin, 'rev-parse', 'refs/heads/main'));
    expect(git(origin, 'log', '-1', '--format=%s', 'refs/heads/ctxlock/onboarding')).toBe('ctxlock: onboarding');
    // inferred from origin's main, which lacks the local commit's fixture folder
    expect(git(origin, 'show', 'refs/heads/ctxlock/onboarding:ctxlock.yaml')).not.toContain('tests/');
  });

  it('gh gets the base, the branch, the title and a body with what lint finds today', async () => {
    const { dir, log } = await withOrigin();

    await cli('init', dir, '--pr', '--gh', GH);
    const [call] = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { argv: string[]; stdin: string });

    expect(call!.argv.slice(0, 2)).toEqual(['pr', 'create']);
    expect(call!.argv.join(' ')).toContain('--base main --head ctxlock/onboarding');
    expect(call!.argv).toContain('Add ctxlock: context CI for agent files');
    expect(call!.stdin).toContain('1 must');
    expect(call!.stdin).toContain('L1-hidden-unicode');
  });

  it('a relative --gh path is taken from where ctxlock runs, not from the repository', async () => {
    const { dir, log } = await withOrigin();

    const { stdout } = await cli('init', dir, '--pr', '--gh', 'tests/helpers/fake-gh.mjs');

    expect(stdout).toContain('Opened the onboarding pull request: https://github.com/acme/app/pull/7');
    expect(existsSync(log)).toBe(true);
  });

  it("on a GitHub origin, gh is pinned to origin's repository, and a failing gh leaves the compare link", async () => {
    const { dir, origin, log, scenario } = await withOrigin();
    git(dir, 'config', `url.${origin}.insteadOf`, 'https://github.com/acme/app.git');
    git(dir, 'remote', 'set-url', 'origin', 'https://github.com/acme/app.git');

    await cli('init', dir, '--pr', '--gh', GH);
    expect(readFileSync(log, 'utf8')).toContain('"-R","acme/app"');

    git(origin, 'branch', '-D', 'ctxlock/onboarding');
    writeFileSync(scenario, '{"fail": true}');
    expect((await cli('init', dir, '--pr', '--gh', GH)).stdout).toContain('https://github.com/acme/app/compare/main...ctxlock/onboarding?expand=1');
  });

  it('with gh missing or failing, the branch is still pushed, and the exit is 0', async () => {
    const missing = await withOrigin();
    const gone = await cli('init', missing.dir, '--pr', '--gh', join(tempDir(), 'no-gh'));

    expect(gone.code).toBe(0);
    expect(gone.stdout).toContain('Branch ctxlock/onboarding pushed');
    expect(gone.stdout).toContain('ENOENT');
    expect(refs(missing.origin)).toContain('refs/heads/ctxlock/onboarding');

    const failing = await withOrigin();
    writeFileSync(failing.scenario, '{"fail": true}');
    const failed = await cli('init', failing.dir, '--pr', '--gh', GH);
    expect(failed.stdout).toContain('Branch ctxlock/onboarding pushed');
    expect(failed.stdout).toContain('gh auth login');
  });

  it('a gh that succeeds without printing a URL is still an opened pull request, with no "null"', async () => {
    const { dir, scenario } = await withOrigin();
    writeFileSync(scenario, '{"quiet": true}');

    const { stdout } = await cli('init', dir, '--pr', '--gh', GH);

    expect(stdout).toContain('Opened the onboarding pull request');
    expect(stdout).not.toContain('null');
  });

  it('a second run, or a base that already has ctxlock.yaml, is exit 2 and pushes nothing', async () => {
    const { dir, origin } = await withOrigin();
    await cli('init', dir, '--pr', '--gh', GH);
    const after = refs(origin);

    const again = await cli('init', dir, '--pr', '--gh', GH);
    expect(again.code).toBe(2);
    expect(again.stderr).toContain('ctxlock/onboarding already exists');
    // gh may have failed after the push, leaving the branch with no pull request
    expect(again.stderr).toContain('gh pr create --head ctxlock/onboarding');
    expect(refs(origin)).toBe(after);

    const configured = await withOrigin({ 'AGENTS.md': 'x\n', 'ctxlock.yaml': 'version: 1\n' });
    const before = refs(configured.origin);
    const has = await cli('init', configured.dir, '--pr', '--gh', GH);
    expect(has.code).toBe(2);
    expect(has.stderr).toContain('already has ctxlock.yaml');
    expect(refs(configured.origin)).toBe(before);
  });

  it('a branch whose name only ends in ctxlock/onboarding is not ours', async () => {
    const { dir, origin } = await withOrigin();
    git(origin, 'branch', 'x/ctxlock/onboarding', 'main');

    const { code } = await cli('init', dir, '--pr', '--gh', GH);

    expect(code).toBe(0);
    expect(refs(origin)).toContain('refs/heads/ctxlock/onboarding ');
  });

  it('a workflow already on the base is left out of the commit and named in the body', async () => {
    const { dir, origin, log } = await withOrigin({ 'AGENTS.md': 'x\n', '.github/workflows/ctxlock.yml': 'name: mine\n' });

    await cli('init', dir, '--pr', '--gh', GH);

    expect(git(origin, 'show', 'refs/heads/ctxlock/onboarding:.github/workflows/ctxlock.yml')).toBe('name: mine');
    expect(readFileSync(log, 'utf8')).toContain('already has .github/workflows/ctxlock.yml');
  });

  it('no origin remote is exit 2', async () => {
    const { dir } = await gitRepo([{ 'AGENTS.md': 'x\n' }]);
    const r = await cli('init', dir, '--pr', '--gh', GH);

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('origin');
  });
});

describe('ctxlock init', () => {
  it('writes both files and never writes over one', async () => {
    const dir = tempDir();
    writeTree(dir, { 'AGENTS.md': 'Use pnpm.\n' });

    const first = await cli('init', dir);
    expect(first.code).toBe(0);
    expect(first.stdout).toContain('wrote ctxlock.yaml');
    expect(first.stdout).toContain('wrote .github/workflows/ctxlock.yml');
    const written = [readFileSync(join(dir, 'ctxlock.yaml'), 'utf8'), readFileSync(join(dir, '.github/workflows/ctxlock.yml'), 'utf8')];

    const second = await cli('init', dir);
    expect(second.code).toBe(0);
    expect(second.stdout).toContain('ctxlock.yaml already exists');
    expect([readFileSync(join(dir, 'ctxlock.yaml'), 'utf8'), readFileSync(join(dir, '.github/workflows/ctxlock.yml'), 'utf8')]).toEqual(written);
    expect(existsSync(join(dir, '.github/workflows/ctxlock.yml'))).toBe(true);
  });

  it('run from a subfolder, writes at the top of the repository, where GitHub and ctxlock read them', async () => {
    const { dir } = await gitRepo([{ 'pkg/CLAUDE.md': 'Use pnpm.\n' }]);
    git(dir, 'commit', '-q', '--amend', '--no-edit', '--author', 'Sam <12+sam@users.noreply.github.com>');

    const { code } = await cli('init', join(dir, 'pkg'));

    expect(code).toBe(0);
    expect(existsSync(join(dir, 'pkg', 'ctxlock.yaml'))).toBe(false);
    expect(existsSync(join(dir, '.github/workflows/ctxlock.yml'))).toBe(true);
    expect(readFileSync(join(dir, 'ctxlock.yaml'), 'utf8')).toContain('owner: "@sam"');
  });

  it('reads owners from the last 1,000 commits, so a long history neither stops nor slows it', async () => {
    const dir = tempDir();
    git(dir, 'init', '-q', '-b', 'main');
    const commits = Array.from({ length: 35_000 }, (_, i) => {
      const text = `Rule ${i}\n`;
      return `commit refs/heads/main\ncommitter Sam <12+sam@users.noreply.github.com> ${1_700_000_000 + i} +0000\ndata 0\nM 100644 inline CLAUDE.md\ndata ${text.length}\n${text}\n`;
    });
    execFileSync('git', ['fast-import', '--quiet'], { cwd: dir, input: commits.join('') });
    git(dir, 'reset', '-q', '--hard', 'main');

    const { code, stderr } = await cli('init', dir);

    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(readFileSync(join(dir, 'ctxlock.yaml'), 'utf8')).toContain('owner: "@sam"   # from git log: 1000 of 1000 commits');
  });

  it('reads owners past a commit that touched 10,000 files', async () => {
    const dir = tempDir();
    git(dir, 'init', '-q', '-b', 'main');
    const folder = `generated/${'x'.repeat(100)}`;
    const files = Array.from({ length: 10_000 }, (_, i) => `M 100644 inline ${folder}/file-${i}.txt\ndata 2\nx\n`);
    const stream = `commit refs/heads/main\ncommitter Sam <12+sam@users.noreply.github.com> 1700000000 +0000\ndata 0\nM 100644 inline CLAUDE.md\ndata 5\nRule\n\n${files.join('')}\n`;
    execFileSync('git', ['fast-import', '--quiet'], { cwd: dir, input: stream });
    git(dir, 'config', 'core.sparseCheckout', 'true');
    writeTree(dir, { '.git/info/sparse-checkout': '/CLAUDE.md\n' });
    git(dir, 'checkout', '-q', 'main');

    const { code, stderr } = await cli('init', dir);

    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(readFileSync(join(dir, 'ctxlock.yaml'), 'utf8')).toContain('owner: "@sam"');
  });

  it("counts only the commits that touched a unit's own files", async () => {
    const { dir } = await gitRepo([{ 'CLAUDE.md': 'Use pnpm.\n' }]);
    git(dir, 'commit', '-q', '--amend', '--no-edit', '--author', 'Sam <12+sam@users.noreply.github.com>');
    writeTree(dir, { '.claude/rules/api.md': 'Validate input.\n' });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'rule', '--author', 'Kim <34+kim@users.noreply.github.com>');

    await cli('init', dir);
    const config = readFileSync(join(dir, 'ctxlock.yaml'), 'utf8');

    expect(config).toContain('owner: "@sam"   # from git log: 1 of 1 commits');
    expect(config).toContain('owner: "@kim"   # from git log: 1 of 1 commits');
  });

  it('a gitignored CLAUDE.local.md, only this machine has, decides nothing in the committed config', async () => {
    const { dir } = await gitRepo([{ 'AGENTS.md': 'Use pnpm.\n', '.gitignore': 'CLAUDE.local.md\n' }]);
    writeTree(dir, { 'CLAUDE.local.md': 'My own notes.\n' });

    await cli('init', dir);

    expect(readFileSync(join(dir, 'ctxlock.yaml'), 'utf8')).toContain('harnesses: [codex]');
  });

  it('works in a repository with no commits yet', async () => {
    const { dir } = await gitRepo([]);
    writeTree(dir, { 'CLAUDE.md': 'Use pnpm.\n' });

    const { code, stderr } = await cli('init', dir);

    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(readFileSync(join(dir, 'ctxlock.yaml'), 'utf8')).toContain('harnesses: [claude-code]');
  });
});
