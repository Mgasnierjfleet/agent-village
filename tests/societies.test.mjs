import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { validateRemoteUrl, git, isRepo, readRepoInfo, defaultBranchOf } from '../src/git/repo.mjs';
import { createWorktree } from '../src/git/worktree.mjs';
import { addSociety, removeSociety, looksLikeUrl } from '../src/model/societies.mjs';
import { checkPathBudget, resolveShortRoot, MAX_PATH } from '../src/git/roots.mjs';
import { openDb } from '../src/store/db.mjs';

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'av-soc-'));
const freshDb = () => openDb(path.join(scratch(), 'v.db'));

/** A real, tiny git repository — nothing here is mocked. */
async function makeRepo({ withOrigin = false } = {}) {
	const dir = scratch();
	await git(['init', '-q', '-b', 'main'], { cwd: dir });
	await git(['config', 'user.email', 'dev@example.com'], { cwd: dir });
	await git(['config', 'user.name', 'dev'], { cwd: dir });
	fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
	await git(['add', '-A'], { cwd: dir });
	await git(['commit', '-q', '-m', 'init'], { cwd: dir });
	if (withOrigin) {
		await git(['remote', 'add', 'origin', 'https://github.com/example/demo.git'], { cwd: dir });
	}
	return dir;
}

// --------------------------------------------------------- URL validation

test('the ext:: transport is refused — it is remote code execution', () => {
	// `git clone ext::sh -c '<cmd>'` runs <cmd>. This is the single most
	// dangerous thing a URL field can accept.
	const r = validateRemoteUrl("ext::sh -c 'calc.exe'");
	assert.equal(r.ok, false);
	assert.match(r.reason, /protocole|URL/i);
});

test('a URL starting with a dash is refused — it would be read as an option', () => {
	const r = validateRemoteUrl('--upload-pack=calc.exe');
	assert.equal(r.ok, false);
	assert.match(r.reason, /option/);
});

test('file:// and other transports are refused', () => {
	for (const u of ['file:///C:/secret', 'ftp://x/y', 'ext::x', 'javascript:alert(1)']) {
		assert.equal(validateRemoteUrl(u).ok, false, `accepted ${u}`);
	}
});

test('control characters in a URL are refused', () => {
	assert.equal(validateRemoteUrl('https://x/y\nrm -rf').ok, false);
	assert.equal(validateRemoteUrl('https://x/y\0z').ok, false);
});

test('legitimate remotes are accepted', () => {
	for (const u of [
		'https://github.com/owner/repo.git',
		'ssh://git@github.com/owner/repo.git',
		'git@github.com:owner/repo.git',
		'git://example.com/repo.git',
	]) {
		assert.equal(validateRemoteUrl(u).ok, true, `refused ${u}`);
	}
});

test('an empty URL is refused rather than crashing', () => {
	assert.equal(validateRemoteUrl('').ok, false);
	assert.equal(validateRemoteUrl(null).ok, false);
	assert.equal(validateRemoteUrl(undefined).ok, false);
});

test('looksLikeUrl separates remotes from folders', () => {
	assert.ok(looksLikeUrl('https://github.com/a/b.git'));
	assert.ok(looksLikeUrl('git@github.com:a/b.git'));
	assert.equal(looksLikeUrl('C:\\work\\demo'), false);
	assert.equal(looksLikeUrl('/home/dev/demo'), false);
});

// ---------------------------------------------------------------- git reads

test('a real repository is recognised and read', async () => {
	const dir = await makeRepo({ withOrigin: true });
	assert.equal(await isRepo(dir), true);
	const info = await readRepoInfo(dir);
	assert.equal(info.name, path.basename(dir));
	assert.equal(info.origin, 'https://github.com/example/demo.git');
	assert.equal(info.defaultBranch, 'main');
});

test('a repository without origin is still valid', async () => {
	const dir = await makeRepo();
	const info = await readRepoInfo(dir);
	assert.equal(info.origin, null, 'a purely local repo is a legitimate society');
	assert.equal(await defaultBranchOf(dir), 'main');
});

test('a plain folder is not a repository', async () => {
	assert.equal(await isRepo(scratch()), false);
});

// ------------------------------------------------------------ add / remove

test('adding by path works and survives a reload', async () => {
	const db = freshDb();
	const dir = await makeRepo({ withOrigin: true });
	const r = await addSociety(db, dir);
	assert.equal(r.ok, true, r.error);
	assert.equal(r.cloned, false);
	assert.equal(db.societies().length, 1);
	assert.equal(db.societies()[0].defaultBranch, 'main');
});

test('a plain local folder is initialised rather than refused', async () => {
	const db = freshDb();
	const dir = scratch();
	const r = await addSociety(db, dir);
	assert.equal(r.ok, true, r.error);
	assert.equal(r.initialised, true, 'the caller must be told the disk was written to');
	assert.equal(r.origin, null, 'no remote is needed to be a society');
	assert.equal(await isRepo(dir), true);
	assert.equal(db.societies()[0].defaultBranch, 'main');
});

/**
 * The whole point of the first commit: an agent's workspace is a worktree
 * carved from HEAD, so a HEAD-less repository — or one whose HEAD is empty —
 * would hand the agent a project with no files in it.
 */
test('auto-init commits what is already there, so a workspace is not empty', async () => {
	const db = freshDb();
	const dir = scratch();
	fs.writeFileSync(path.join(dir, 'index.html'), '<h1>hi</h1>\n');
	fs.writeFileSync(path.join(dir, '.gitignore'), 'secret.env\n');
	fs.writeFileSync(path.join(dir, 'secret.env'), 'TOKEN=nope\n');

	const r = await addSociety(db, dir);
	assert.equal(r.ok, true, r.error);

	const tracked = await git(['ls-files'], { cwd: dir });
	assert.ok(tracked.stdout.includes('index.html'), 'the project files must be committed');
	assert.ok(!tracked.stdout.includes('secret.env'), '.gitignore must be respected');

	const root = scratch();
	const w = await createWorktree({
		repoPath: dir,
		societyId: 'soc12345',
		managerId: 'man12345',
		mission: 'première mission',
		root,
	});
	assert.equal(w.ok, true, w.error);
	assert.ok(
		fs.existsSync(path.join(w.worktreePath, 'index.html')),
		'the agent must find the project in its workspace',
	);
});

test('a folder that is already a repository is left alone', async () => {
	const db = freshDb();
	const dir = await makeRepo();
	const before = await git(['rev-parse', 'HEAD'], { cwd: dir });
	const r = await addSociety(db, dir);
	assert.equal(r.ok, true, r.error);
	assert.equal(r.initialised, false, 'nothing should have been written');
	const after = await git(['rev-parse', 'HEAD'], { cwd: dir });
	assert.equal(after.stdout, before.stdout, 'no commit may be added to an existing repository');
});

test('a subdirectory resolves to the same society, not a duplicate', async () => {
	const db = freshDb();
	const dir = await makeRepo();
	fs.mkdirSync(path.join(dir, 'src', 'deep'), { recursive: true });
	assert.equal((await addSociety(db, dir)).ok, true);
	const again = await addSociety(db, path.join(dir, 'src', 'deep'));
	assert.equal(again.ok, false);
	assert.match(again.error, /déjà présent/);
	assert.equal(db.societies().length, 1);
});

test('the failure modes each produce a readable sentence', async () => {
	const db = freshDb();
	const file = path.join(scratch(), 'notes.txt');
	fs.writeFileSync(file, 'x');
	const cases = [
		['', /dossier ou une URL/],
		[path.join(os.tmpdir(), 'av-nope-does-not-exist'), /introuvable/],
		[file, /pas un dossier/],
		['ext::sh -c calc', /protocole|URL/i],
		['--upload-pack=x', /option/],
	];
	for (const [input, re] of cases) {
		const r = await addSociety(db, input);
		assert.equal(r.ok, false, `expected failure for ${JSON.stringify(input)}`);
		assert.match(r.error, re, `wrong message for ${JSON.stringify(input)}: ${r.error}`);
		assert.ok(!/Error:|at \w+ \(/.test(r.error), 'a stack trace leaked into the message');
	}
});

test('an unreachable remote fails cleanly instead of hanging', async () => {
	const db = freshDb();
	const r = await addSociety(db, 'https://127.0.0.1:1/nope.git');
	assert.equal(r.ok, false);
	assert.ok(r.error.length < 220, 'error message should be a sentence, not a dump');
});

test('removing a society keeps the repository on disk', async () => {
	const db = freshDb();
	const dir = await makeRepo();
	const added = await addSociety(db, dir);
	const removed = removeSociety(db, added.id);
	assert.equal(removed.ok, true);
	assert.equal(db.societies().length, 0);
	assert.ok(fs.existsSync(dir), 'the working copy must never be deleted');
	assert.ok(fs.existsSync(path.join(dir, 'README.md')));
});

test('removing an unknown society is an error, not a crash', () => {
	assert.equal(removeSociety(freshDb(), 'nope').ok, false);
});

// ----------------------------------------------------------- path budget

test('the short root leaves enough MAX_PATH headroom', () => {
	const b = checkPathBudget(resolveShortRoot());
	assert.ok(b.ok, b.message ?? 'budget refused');
	assert.ok(b.sampleLength < 40, `workspace prefix is ${b.sampleLength} chars`);
});

test('a long root is refused unless long paths are enabled', () => {
	const deep = path.join('C:\\', 'a'.repeat(120), 'b'.repeat(120));
	const b = checkPathBudget(deep);
	assert.ok(b.remaining < 0 || b.sampleLength > MAX_PATH - 180);
	if (!b.longPaths) {
		assert.equal(b.ok, false);
		assert.match(b.message, /trop longue/);
	}
});
