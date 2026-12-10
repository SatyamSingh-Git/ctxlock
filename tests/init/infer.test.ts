import { describe, expect, it } from 'vitest';
import { summary } from '../../src/init/files.js';
import { type AuthorsOf, inferConfig } from '../../src/init/infer.js';
import type { Finding } from '../../src/model.js';
import { loadRegistry } from '../../src/registry/registry.js';
import { scanRepo } from '../../src/scan.js';
import { memReader } from '../helpers/mem-reader.js';

const infer = async (files: Record<string, string>, authorsOf: AuthorsOf | null = async () => []) => inferConfig(await scanRepo(memReader(files)), authorsOf, '2026-12-10');
const parsed = (text: string) => loadRegistry(memReader({ 'ctxlock.yaml': text }));

describe('inferConfig', () => {
  it("writes harnesses only when one agent's files are here, with the files named", async () => {
    const claude = await infer({ 'CLAUDE.md': 'x', '.claude/rules/api.md': 'y' });

    expect(claude).toContain('harnesses: [claude-code]');
    expect(claude).toMatch(/# only Claude Code files here \(.*CLAUDE\.md/);
    expect(await infer({ 'AGENTS.md': 'x' })).toContain('harnesses: [codex]');
    expect(await infer({ 'AGENTS.md': 'x', 'CLAUDE.md': 'y' })).not.toContain('harnesses:');
    expect(await infer({ 'README.md': 'x' })).not.toContain('harnesses:');
  });

  it('ignores fixture, example and vendor folders, once each, with a count and an example', async () => {
    const text = await infer({
      'AGENTS.md': 'root',
      'tests/fixtures/okf/AGENTS.md': 'a',
      'tests/fixtures/okf/b/AGENTS.md': 'b',
      'Examples/demo/CLAUDE.md': 'c',
    });

    expect((await parsed(text)).lint.ignore).toEqual(['Examples/**', 'tests/**']);
    expect(text).toContain('# 2 context files, e.g. tests/fixtures/okf/AGENTS.md');
    expect(text).toContain('# 1 context file, e.g. Examples/demo/CLAUDE.md');
  });

  it('with every context file in a fixture folder, only the ignore is written, and it parses', async () => {
    const text = await infer({ 'tests/fixtures/AGENTS.md': 'a', 'tests/fixtures/app/CLAUDE.md': 'b' });

    expect((await parsed(text)).lint.ignore).toEqual(['tests/**']);
    expect(text).not.toContain('harnesses:');
  });

  it('an owner suggestion for a path with spaces and a # parses once uncommented', async () => {
    const path = 'docs/My Rules #1/AGENTS.md';
    const text = await infer({ 'AGENTS.md': 'x', [path]: 'y' }, async ([p]) => (p === path ? ['12+sam@users.noreply.github.com'] : []));
    const uncommented = text.replace(/^# units:$/m, 'units:').replace(/^# {3}/gm, '  ');

    expect((await parsed(uncommented)).units[path]?.owner).toBe('@sam');
  });

  it('a line break in a path cannot end a comment and become YAML', async () => {
    const ignored = await infer({ 'AGENTS.md': 'x', 'tests/fixtures/.claude/rules/a\rversion: 2.md': 'y' });
    const harness = await infer({ '.claude/rules/a\rversion: 2.md': 'x' });

    expect(ignored).toContain('e.g. tests/fixtures/.claude/rules/a?version: 2.md');
    expect((await parsed(ignored)).lint.ignore).toEqual(['tests/**']);
    expect(harness).toContain('.claude/rules/a?version: 2.md');
    expect((await parsed(harness)).harnesses).toEqual(['claude-code']);
  });

  it("a skill named like a test folder is the repository's own, not ignored", async () => {
    const text = await infer({ '.claude/skills/test/SKILL.md': '---\nname: test\ndescription: Runs the tests.\n---\nRun them.\n' });

    expect(text).not.toContain('lint:');
    expect(text).toContain('harnesses: [claude-code]');
  });

  it('suggests owners only from GitHub noreply addresses with a majority, commented out', async () => {
    // docs/AGENTS.md has a clear noreply majority too, so only CODEOWNERS keeps it out.
    const authors: AuthorsOf = async ([path]) =>
      path === 'AGENTS.md'
        ? ['12+sam@users.noreply.github.com', '12+sam@users.noreply.github.com', 'a@b.com']
        : path === 'docs/AGENTS.md'
          ? ['9+kim@users.noreply.github.com']
          : ['a@b.com', 'a@b.com'];
    const files = { 'AGENTS.md': 'x', 'CLAUDE.md': 'y', 'docs/AGENTS.md': 'z', '.github/CODEOWNERS': 'docs/ @docs-team\n' };
    const text = await infer(files, authors);

    expect(text).toContain('#     owner: "@sam"   # from git log: 2 of 3 commits');
    expect(text).not.toMatch(/owner: .*CLAUDE|docs-team|@kim/);
    expect(text.match(/owner:/g)).toHaveLength(1);
    expect(await infer(files, null)).not.toContain('owner:');
    expect((await parsed(text)).units).toEqual({});
  });

  it('a noreply address without the id prefix is read too, and a tie is no majority', async () => {
    expect(await infer({ 'AGENTS.md': 'x' }, async () => ['sam@users.noreply.github.com'])).toContain('owner: "@sam"');
    expect(await infer({ 'AGENTS.md': 'x' }, async () => ['sam@users.noreply.github.com', 'kim@users.noreply.github.com'])).not.toContain('owner:');
  });

  it('every generated file parses back through loadRegistry, paths with spaces included', async () => {
    const text = await infer({ 'AGENTS.md': 'x', 'spec/My Rules/AGENTS.md': 'y' }, async () => ['12+sam@users.noreply.github.com']);

    expect((await parsed(text)).lint.ignore).toEqual(['spec/**']);
    expect(text).toMatch(/^# Generated by ctxlock init on 2026-12-10\./);
    expect(text).toContain('\nversion: 1\n');
  });
});

describe('summary', () => {
  const must = (i: number, message = `problem ${i}`): Finding => ({ rule: 'L1-hidden-unicode', severity: 'must', path: `f${i}.md`, line: i, message });

  it('counts findings and lists up to 10 musts, escaped for each format', () => {
    const findings = [...Array.from({ length: 11 }, (_, i) => must(i + 1)), must(12, `esc ${String.fromCodePoint(0x1b)}[2J`)];
    const text = summary(findings, 'text');

    expect(text).toContain('12 must, 0 should, 0 info');
    expect(text.match(/L1-hidden-unicode/g)).toHaveLength(10);
    expect(summary([must(1, `esc ${String.fromCodePoint(0x1b)}[2J`)], 'text')).toContain('esc ?[2J');
    expect(summary([must(1, 'a | b `c`')], 'markdown')).toMatch(/`` a \| b `c` ``|`a \| b/);
    expect(summary([], 'text')).toContain('0 must, 0 should, 0 info');
  });

  it('in markdown, the lines after the list are paragraphs, not part of its last item', () => {
    const markdown = summary(Array.from({ length: 11 }, (_, i) => must(i + 1)), 'markdown');

    expect(markdown).toMatch(/— `problem 10`\n\nand 1 more must findings\n\nFrom the next pull request/);
    expect(summary([must(1)], 'markdown')).toMatch(/— `problem 1`\n\nFrom the next pull request/);
  });
});
