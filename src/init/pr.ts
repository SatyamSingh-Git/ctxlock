import { execFile, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { githubRepo } from '../loop/issue.js';
import type { AuthorsOf } from './infer.js';

const run = promisify(execFile);

export class InitError extends Error {}

export const BRANCH = 'ctxlock/onboarding';
const TITLE = 'Add ctxlock: context CI for agent files';
const HISTORY = 1000;

async function git(root: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string } = {}): Promise<string> {
  try {
    if (opts.input !== undefined) {
      const r = spawnSync('git', args, { cwd: root, env: opts.env ?? process.env, input: opts.input, encoding: 'utf8', windowsHide: true });
      if (r.status !== 0) throw Object.assign(new Error(r.stderr), { stderr: r.stderr });
      return r.stdout.trim();
    }
    return (await run('git', args, { cwd: root, env: opts.env ?? process.env, maxBuffer: 256 * 1024 * 1024, windowsHide: true })).stdout.trim();
  } catch (err) {
    const said = String((err as { stderr?: string }).stderr ?? (err as Error).message).trim().split('\n')[0];
    throw new InitError(`git ${args[0]} failed: ${said}`);
  }
}

export async function hasCommits(root: string): Promise<boolean> {
  return (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(() => '')) !== '';
}

// One git log for every unit, over the last commits only: a log per unit, over the whole history, took a
// process per unit and could outgrow the output buffer.
export function gitAuthors(root: string, at?: string): AuthorsOf {
  let commits: Promise<Array<{ email: string; files: Set<string> }>> | undefined;
  return async (paths) => {
    commits ??= git(root, ['log', '-z', '--no-renames', '--name-only', '--format=%x01%ae', `-n${HISTORY}`, ...(at ? [at] : [])]).then((out) =>
      out
        .split('\x01')
        .slice(1)
        .map((record) => {
          const [email, ...files] = record.split('\0');
          return { email: email!, files: new Set(files.map((f) => f.replace(/^\n/, '')).filter(Boolean)) };
        }),
    );
    return (await commits).filter((c) => paths.some((p) => c.files.has(p))).map((c) => c.email);
  };
}

// The remote's default branch, fetched, so the pull request targets what origin calls default rather
// than whatever is checked out here.
export async function onboardingBase(root: string): Promise<{ base: string; branch: string }> {
  const remotes = (await git(root, ['remote'])).split('\n');
  if (!remotes.includes('origin')) throw new InitError('init --pr needs a remote named origin to push the onboarding branch to');
  await git(root, ['fetch', '-q', 'origin']);
  // ls-remote matches a pattern against the end of a ref: the short name would match x/ctxlock/onboarding too.
  if ((await git(root, ['ls-remote', '--heads', 'origin', `refs/heads/${BRANCH}`])) !== '') {
    throw new InitError(
      `origin's branch ${BRANCH} already exists. With no pull request yet, open one from it (gh pr create --head ${BRANCH}); otherwise merge or close that pull request, or delete the branch, and run init --pr again`,
    );
  }
  let head = '';
  try {
    head = await git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  } catch {
    await git(root, ['remote', 'set-head', 'origin', '--auto']).catch(() => '');
    head = await git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => '');
  }
  for (const candidate of [head, 'origin/main', 'origin/master'].filter(Boolean)) {
    const base = await git(root, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`]).catch(() => '');
    if (base) return { base, branch: candidate.replace(/^origin\//, '') };
  }
  throw new InitError("cannot tell origin's default branch; run git remote set-head origin --auto");
}

// The commit is built in a temporary index from the base's tree, so the working tree, the index and
// the checked-out branch are never touched.
export async function openOnboarding(
  root: string,
  at: { base: string; branch: string },
  files: Record<string, string>,
  body: string,
  gh: string[],
): Promise<{ url: string | null; ghError: string | null }> {
  const scratch = await mkdtemp(join(tmpdir(), 'ctxlock-init-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
    await git(root, ['read-tree', at.base], { env });
    for (const [path, text] of Object.entries(files)) {
      const blob = await git(root, ['hash-object', '-w', '--stdin'], { input: text });
      await git(root, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], { env });
    }
    const tree = await git(root, ['write-tree'], { env });
    const commit = await git(root, ['commit-tree', tree, '-p', at.base, '-m', 'ctxlock: onboarding']);
    await git(root, ['push', '-q', 'origin', `${commit}:refs/heads/${BRANCH}`]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }

  // The URL as configured, before insteadOf rewrites it. With -R, gh in a fork's clone cannot pick the
  // upstream repository, which is someone else's, as the pull request's base.
  const repo = githubRepo(await git(root, ['config', '--get', 'remote.origin.url']));
  // gh runs as given, with no shell, and the body goes on stdin; a .js stand-in runs under node.
  const [exe, ...pre] = /\.[cm]?js$/.test(gh[0]!) ? [process.execPath, ...gh] : gh;
  const args = ['pr', 'create', ...(repo ? ['-R', repo] : []), '--base', at.branch, '--head', BRANCH, '--title', TITLE, '--body-file', '-'];
  const r = spawnSync(exe!, [...pre, ...args], { cwd: root, input: body, encoding: 'utf8', windowsHide: true });
  if (!r.error && r.status === 0) return { url: r.stdout.trim().split('\n').at(-1) || null, ghError: null };
  return {
    url: repo ? `https://github.com/${repo}/compare/${at.branch}...${BRANCH}?expand=1` : null,
    ghError: (r.error?.message ?? r.stderr).trim().split('\n')[0] || `exit code ${r.status}`,
  };
}
