import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { git } from '../src/git/repo.mjs';
import {
	branchNameFor,
	worktreePathFor,
	createWorktree,
	isDirty,
	isMerged,
	summarise,
	removeWorktree,
	listWorktrees,
	createReaper,
} from '../src/git/worktree.mjs';

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'av-wt-'));

/** A short, isolated root per test, mirroring the production layout. */
function testRoot() {
	const r = scratch();
	fs.mkdirSync(path.join(r, 'w'), { recursive: true });
	fs.mkdirSync(path.join(r, 'gc'), { recursive: true });
	return r;
}

async function makeRepo() {
	const dir = scratch();
	await git(['init', '-q', '-b', 'main'], { cwd: dir });
	await git(['config', 'user.email', 'dev@example.com'], { cwd: dir });
	await git(['config', 'user.name', 'dev'], { cwd: dir });
	fs.writeFileSync(path.join(dir, 'app.txt'), 'base\n');
	await git(['add', '-A'], { cwd: dir });
	await git(['commit', '-q', '-m', 'init'], { cwd: dir });
	return dir;
}

// ------------------------------------------------------------ branch naming

test('a mission becomes a readable, valid branch name', () => {
	const b = branchNameFor('Ajouter le support Firestore', { rand: () => 'abc123' });
	assert.equal(b, 'village/ajouter-le-support-firestore-abc123');
});

test('hostile mission text cannot escape the branch name', () => {
	// The mission is user text that ends up next to a command line.
	const cases = [
		'../../etc/passwd',
		'a"; rm -rf /; echo "',
		'--upload-pack=calc.exe',
		'refs/heads/../../evil',
		'x'.repeat(500),
		'accentué éàü ç',
		'',
		'   ',
		'.lock',
		'..',
	];
	for (const m of cases) {
		const b = branchNameFor(m, { rand: () => 'abc123' });
		assert.match(b, /^village\/[a-z0-9-]+$/, `unsafe branch from ${JSON.stringify(m)}: ${b}`);
		assert.ok(!b.includes('..'), b);
		assert.ok(!b.endsWith('.lock'), b);
		assert.ok(b.length < 60, `too long: ${b.length}`);
	}
});

test('accents are folded rather than dropped into nothing', () => {
	assert.equal(branchNameFor('Créer la société', { rand: () => 'x' }), 'village/creer-la-societe-x');
});

test('two identical missions get different branches', () => {
	assert.notEqual(branchNameFor('same mission'), branchNameFor('same mission'));
});

// -------------------------------------------------------------- path budget

test('the workspace path carries no mission text and stays short', () => {
	const p = worktreePathFor('society-id-long', 'manager-id-long', 'C:\\av');
	assert.ok(p.length < 32, `${p} is ${p.length} chars`);
	assert.ok(!p.includes('mission'));
	// Eight characters each, exactly as the layout promises.
	assert.match(p, /[\\/]w[\\/][a-z0-9-]{8}[\\/][a-z0-9-]{8}$/);
});

// ------------------------------------------------------------------ create

test('a worktree is created on its own branch', async () => {
	const repo = await makeRepo();
	const root = testRoot();
	const r = await createWorktree({
		repoPath: repo,
		societyId: 'soc12345',
		managerId: 'mgr12345',
		mission: 'first mission',
		base: 'main',
		root,
	});
	assert.equal(r.ok, true, r.error);
	assert.ok(fs.existsSync(path.join(r.worktreePath, 'app.txt')));
	assert.match(r.branch, /^village\/first-mission-/);
});

test('two managers work side by side on the same file without conflict', async () => {
	const repo = await makeRepo();
	const root = testRoot();
	const a = await createWorktree({
		repoPath: repo, societyId: 'soc00001', managerId: 'mgrAAAAA',
		mission: 'feature a', base: 'main', root,
	});
	const b = await createWorktree({
		repoPath: repo, societyId: 'soc00001', managerId: 'mgrBBBBB',
		mission: 'feature b', base: 'main', root,
	});
	assert.equal(a.ok, true, a.error);
	assert.equal(b.ok, true, b.error);
	assert.notEqual(a.branch, b.branch);

	// The whole point of the design: same file, both writing, no interference.
	fs.writeFileSync(path.join(a.worktreePath, 'app.txt'), 'written by A\n');
	fs.writeFileSync(path.join(b.worktreePath, 'app.txt'), 'written by B\n');
	assert.equal(fs.readFileSync(path.join(a.worktreePath, 'app.txt'), 'utf8'), 'written by A\n');
	assert.equal(fs.readFileSync(path.join(b.worktreePath, 'app.txt'), 'utf8'), 'written by B\n');
	assert.equal(fs.readFileSync(path.join(repo, 'app.txt'), 'utf8'), 'base\n', 'main repo touched');

	const list = await listWorktrees(repo);
	assert.equal(list.length, 3, 'main + two worktrees');
});

test('creating twice in the same slot is refused', async () => {
	const repo = await makeRepo();
	const root = testRoot();
	const args = { repoPath: repo, societyId: 's1', managerId: 'm1', mission: 'x', base: 'main', root };
	assert.equal((await createWorktree(args)).ok, true);
	const again = await createWorktree(args);
	assert.equal(again.ok, false);
	assert.match(again.error, /déjà présent/);
});

// ------------------------------------------------------------------- state

test('dirty and merged states are reported accurately', async () => {
	const repo = await makeRepo();
	const root = testRoot();
	const w = await createWorktree({
		repoPath: repo, societyId: 's1', managerId: 'm1',
		mission: 'work', base: 'main', root,
	});

	assert.equal((await isDirty(w.worktreePath)).dirty, false);
	fs.writeFileSync(path.join(w.worktreePath, 'app.txt'), 'changed\n');
	const d = await isDirty(w.worktreePath);
	assert.equal(d.dirty, true);
	assert.equal(d.count, 1);

	assert.equal((await isMerged({ repoPath: repo, branch: w.branch, base: 'main' })).merged, true);
	await git(['commit', '-qam', 'work done'], { cwd: w.worktreePath });
	const m = await isMerged({ repoPath: repo, branch: w.branch, base: 'main' });
	assert.equal(m.merged, false);
	assert.equal(m.ahead, 1);
});

test('the end-of-mission summary reports what the manager did', async () => {
	const repo = await makeRepo();
	const root = testRoot();
	const w = await createWorktree({
		repoPath: repo, societyId: 's1', managerId: 'm1',
		mission: 'work', base: 'main', root,
	});
	fs.writeFileSync(path.join(w.worktreePath, 'new.txt'), 'hello\n');
	await git(['add', '-A'], { cwd: w.worktreePath });
	await git(['commit', '-qm', 'add new file'], { cwd: w.worktreePath });

	const s = await summarise({ worktreePath: w.worktreePath, base: 'main' });
	assert.deepEqual(s.files, ['new.txt']);
	assert.equal(s.commits.length, 1);
	assert.match(s.commits[0], /add new file/);
	assert.equal(s.dirty, false);
});

/*
 * Asking "what has this agent done" mid-mission is the normal case, and
 * `base...HEAD` cannot answer it: nothing is committed yet. Observed on a real
 * manager — the panel reported "aucun fichier modifié" about a workspace whose
 * only file had just been rewritten.
 */
test('the summary shows work in progress, not only what is committed', async () => {
	const repo = await makeRepo();
	const root = testRoot();
	const w = await createWorktree({
		repoPath: repo,
		societyId: 'soc12345',
		managerId: 'mgr12345',
		mission: 'en cours',
		base: 'main',
		root,
	});

	// Exactly the state of a manager at work: edited, nothing committed.
	fs.writeFileSync(path.join(w.worktreePath, 'app.txt'), 'base\nchangé par l’agent\n');
	fs.writeFileSync(path.join(w.worktreePath, 'brand-new.txt'), 'créé par l’agent\n');

	const s = await summarise({ worktreePath: w.worktreePath, base: 'main' });

	assert.equal(s.commits.length, 0, 'rien de commité, par construction');
	assert.equal(s.stat, '', 'la vue commitée est vide, et c’est correct');
	assert.match(s.workingStat, /app\.txt/, 'le fichier modifié doit apparaître');
	assert.deepEqual(s.untracked, ['brand-new.txt'], 'aucun diff ne montrerait celui-ci');
	assert.equal(s.dirty, true);
});

// ------------------------------------------------------------------ removal

test('removal is refused while work would be lost', async () => {
	const repo = await makeRepo();
	const root = testRoot();
	const w = await createWorktree({
		repoPath: repo, societyId: 's1', managerId: 'm1',
		mission: 'work', base: 'main', root,
	});
	fs.writeFileSync(path.join(w.worktreePath, 'app.txt'), 'uncommitted\n');

	const r = await removeWorktree({
		repoPath: repo, worktreePath: w.worktreePath, branch: w.branch, base: 'main', root,
	});
	assert.equal(r.ok, false);
	assert.equal(r.needsConfirm, true);
	assert.equal(r.reason, 'dirty');
	assert.match(r.error, /non commités/);
	assert.ok(fs.existsSync(w.worktreePath), 'nothing may be removed on a refusal');
});

test('unmerged commits also block removal', async () => {
	const repo = await makeRepo();
	const root = testRoot();
	const w = await createWorktree({
		repoPath: repo, societyId: 's1', managerId: 'm1',
		mission: 'work', base: 'main', root,
	});
	fs.writeFileSync(path.join(w.worktreePath, 'app.txt'), 'committed\n');
	await git(['commit', '-qam', 'real work'], { cwd: w.worktreePath });

	const r = await removeWorktree({
		repoPath: repo, worktreePath: w.worktreePath, branch: w.branch, base: 'main', root,
	});
	assert.equal(r.ok, false);
	assert.equal(r.reason, 'unmerged');
});

test('forced removal deregisters first, so the repository stays coherent', async () => {
	const repo = await makeRepo();
	const root = testRoot();
	const w = await createWorktree({
		repoPath: repo, societyId: 's1', managerId: 'm1',
		mission: 'work', base: 'main', root,
	});
	fs.writeFileSync(path.join(w.worktreePath, 'app.txt'), 'lost work\n');

	const r = await removeWorktree({
		repoPath: repo, worktreePath: w.worktreePath, branch: w.branch,
		base: 'main', force: true, root,
	});
	assert.equal(r.ok, true, r.error);

	// This is the invariant that matters: even if the disk erase fails later,
	// git no longer references the worktree.
	const list = await listWorktrees(repo);
	assert.equal(list.length, 1, `git still tracks ${list.length} worktrees`);
	assert.ok(!list.some((x) => path.resolve(x.path) === path.resolve(w.worktreePath)));
});

test('a clean, merged worktree removes without confirmation', async () => {
	const repo = await makeRepo();
	const root = testRoot();
	const w = await createWorktree({
		repoPath: repo, societyId: 's1', managerId: 'm1',
		mission: 'nothing done', base: 'main', root,
	});
	const r = await removeWorktree({
		repoPath: repo, worktreePath: w.worktreePath, branch: w.branch, base: 'main', root,
	});
	assert.equal(r.ok, true, r.error);
});

test('removing an already-vanished worktree still prunes and succeeds', async () => {
	const repo = await makeRepo();
	const root = testRoot();
	const r = await removeWorktree({
		repoPath: repo, worktreePath: path.join(root, 'w', 'gone', 'gone'), root,
	});
	assert.equal(r.ok, true);
	assert.equal(r.alreadyGone, true);
});

// ------------------------------------------------------------------- reaper

test('the reaper erases in the background and never throws', async () => {
	const root = testRoot();
	const doomed = path.join(root, 'gc', 'deadbeef');
	fs.mkdirSync(path.join(doomed, 'deep', 'deeper'), { recursive: true });
	fs.writeFileSync(path.join(doomed, 'deep', 'deeper', 'f.txt'), 'x');

	const reaper = createReaper({ root });
	reaper.enqueue(doomed);
	for (let i = 0; i < 60 && fs.existsSync(doomed); i++) {
		await new Promise((r) => setTimeout(r, 50));
	}
	assert.equal(fs.existsSync(doomed), false);
});

test('the reaper sweeps leftovers from a previous run', async () => {
	const root = testRoot();
	const leftover = path.join(root, 'gc', 'old-run');
	fs.mkdirSync(leftover, { recursive: true });
	const reaper = createReaper({ root });
	reaper.sweep();
	for (let i = 0; i < 60 && fs.existsSync(leftover); i++) {
		await new Promise((r) => setTimeout(r, 50));
	}
	assert.equal(fs.existsSync(leftover), false);
});

test('enqueuing something unremovable does not break the reaper', async () => {
	const reaper = createReaper({ root: testRoot() });
	assert.doesNotThrow(() => reaper.enqueue(path.join(os.tmpdir(), 'av-not-there-at-all')));
	assert.doesNotThrow(() => reaper.enqueue(null));
});
