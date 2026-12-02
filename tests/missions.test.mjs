/**
 * Missions across several repositories (rfc-societes-multi-projets §3).
 *
 * Real git repositories, real worktrees; only the PTY is faked, since what is
 * under test is where everything lands and what each session is told.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { openDb } from '../src/store/db.mjs';
import { git } from '../src/git/repo.mjs';
import {
	folderFor,
	hireManager,
	hireDev,
	dismissMember,
	memberChanges,
	memberFileDiff,
	memberSummary,
	memberTree,
	roleArgs,
	resolveProject,
	pasteInto,
	MCP_CONFIG_FILE,
} from '../src/model/missions.mjs';
import { buildArgs } from '../src/claude/session.mjs';

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'av-mis-'));

async function makeRepo(file = 'a.txt') {
	const repo = scratch();
	await git(['init', '-q', '-b', 'main'], { cwd: repo });
	await git(['config', 'user.email', 'dev@example.com'], { cwd: repo });
	await git(['config', 'user.name', 'dev'], { cwd: repo });
	fs.writeFileSync(path.join(repo, file), 'x\n');
	await git(['add', '-A'], { cwd: repo });
	await git(['commit', '-q', '-m', 'init'], { cwd: repo });
	return repo;
}

/** A society with a front and a back — the case the feature exists for. */
async function makeCompany() {
	const db = openDb(path.join(scratch(), 'v.db'));
	db.addSociety({ id: 'soc1', name: 'uhike' });
	const front = { id: 'pfront', societyId: 'soc1', name: 'client-fe', repoPath: await makeRepo('app.ts'), defaultBranch: 'main' };
	const back = { id: 'pback', societyId: 'soc1', name: 'api', repoPath: await makeRepo('server.py'), defaultBranch: 'main' };
	db.addProject(front);
	db.addProject(back);
	db.setProjectAgents('pback', []);
	return { db, society: db.society('soc1'), front, back, root: scratch() };
}

function fakePtys() {
	const spawned = [];
	const written = [];
	const live = new Set();
	return {
		spawned,
		written,
		spawn(id, opts) {
			spawned.push({ id, ...opts });
			live.add(id);
			return { ok: true, pid: 1000 + spawned.length };
		},
		kill: (id) => live.delete(id),
		write: (id, d) => (written.push({ id, d }), true),
		resize: () => true,
		buffer: () => '',
		has: (id) => live.has(id),
		isBlocked: () => false,
	};
}

async function until(fn, ms = 8000) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (fn()) return true;
		await new Promise((r) => setTimeout(r, 25));
	}
	return false;
}

async function hireBoth({ db, society, front, back, root, ptys }) {
	const r = await hireManager({
		db, pool: null, ptys, society, projectIds: [front.id, back.id], mission: 'commandes de bout en bout', root, port: 7787,
	});
	assert.equal(r.ok, true, r.error);
	assert.ok(await until(() => ptys.spawned.length === 1), 'the manager never started');
	return r;
}

// ----------------------------------------------------------------- folders

test('a project gets a short, unique folder named after it', () => {
	assert.equal(folderFor('Client-FE'), 'client-fe');
	assert.equal(folderFor('Mon Projet été'), 'mon-projet-ete');
	assert.equal(folderFor('api', new Set(['api'])), 'api-2');
	assert.equal(folderFor('...'), 'projet');
});

// ------------------------------------------------------------------ hiring

test('a manager mission puts one worktree per project, all on one branch', async () => {
	const c = await makeCompany();
	const ptys = fakePtys();
	const r = await hireBoth({ ...c, ptys });

	const mps = c.db.missionProjects(r.missionId);
	assert.deepEqual(mps.map((m) => m.folder).sort(), ['api', 'client-fe']);
	for (const mp of mps) {
		assert.equal(path.dirname(mp.worktreePath), r.dir, 'worktrees live inside the mission directory');
		const head = await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: mp.worktreePath });
		assert.equal(head.stdout, r.branch, 'every project is on the mission branch');
	}
	assert.ok(fs.existsSync(path.join(r.dir, 'client-fe', 'app.ts')));
	assert.ok(fs.existsSync(path.join(r.dir, 'api', 'server.py')));

	const guide = fs.readFileSync(path.join(r.dir, 'CLAUDE.md'), 'utf8');
	assert.match(guide, /`client-fe\/`/);
	assert.match(guide, /`api\/`/);
	// Read by every dev too (CLAUDE.md is loaded up the tree): no role in it.
	assert.doesNotMatch(guide, /Tu es le MANAGER/);
});

test('the manager starts at the mission root, as a coordinator with its tools', async () => {
	const c = await makeCompany();
	const ptys = fakePtys();
	const r = await hireBoth({ ...c, ptys });
	const s = ptys.spawned[0];
	assert.equal(s.cwd, r.dir);

	const args = s.args;
	const i = args.indexOf('--append-system-prompt');
	assert.ok(i > 0);
	assert.match(args[i + 1], /MANAGER/);
	assert.match(args[i + 1], /ne modifies aucun fichier/);
	assert.equal(args[args.indexOf('--allowedTools') + 1], 'mcp__village');

	const cfgPath = args[args.indexOf('--mcp-config') + 1];
	assert.equal(cfgPath, path.join(r.dir, MCP_CONFIG_FILE));
	const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
	assert.equal(cfg.mcpServers.village.env.VILLAGE_MISSION, r.missionId);
	assert.equal(cfg.mcpServers.village.env.VILLAGE_PORT, '7787');
	assert.ok(fs.existsSync(cfg.mcpServers.village.args[0]), 'the MCP server script must exist');

	// Variadic options must be closed before the prompt, or they eat it.
	assert.equal(args.at(-1), 'commandes de bout en bout');
	assert.equal(args.at(-3), '--permission-mode');
});

test('hiring without a project, or with a foreign one, is refused', async () => {
	const c = await makeCompany();
	const none = await hireManager({ db: c.db, ptys: fakePtys(), society: c.society, projectIds: [], mission: 'x', root: c.root });
	assert.equal(none.ok, false);
	assert.match(none.error, /au moins un projet/);

	c.db.addSociety({ id: 'other', name: 'autre' });
	c.db.addProject({ id: 'pext', societyId: 'other', name: 'ext', repoPath: await makeRepo(), defaultBranch: 'main' });
	const foreign = await hireManager({ db: c.db, ptys: fakePtys(), society: c.society, projectIds: ['pext'], mission: 'x', root: c.root });
	assert.equal(foreign.ok, false);
	assert.equal(c.db.missions().length, 0, 'a refused hire leaves nothing behind');
});

// -------------------------------------------------------------------- devs

test('a dev runs in its project folder, told it is the dev and equipped for it', async () => {
	const home = scratch();
	process.env.HOME = home;
	process.env.USERPROFILE = home;
	const agents = await import('../src/model/agents.mjs');
	agents.saveTemplate({ name: 'pythonista', description: 'python', body: 'Tu fais du Python.' });

	const c = await makeCompany();
	c.db.setProjectAgents('pback', ['pythonista']);
	const ptys = fakePtys();
	const r = await hireBoth({ ...c, ptys });

	const d = await hireDev({ db: c.db, ptys, missionId: r.missionId, projectId: 'pback', task: 'ajoute /orders', root: c.root });
	assert.equal(d.ok, true, d.error);
	assert.equal(d.folder, 'api');
	const s = ptys.spawned.find((x) => x.id === d.devId);
	assert.equal(s.cwd, path.join(r.dir, 'api'));
	const prompt = s.args[s.args.indexOf('--append-system-prompt') + 1];
	assert.match(prompt, /DEV du projet « api »/);
	assert.ok(!s.args.includes('--mcp-config'), 'a dev has no orchestration tools');
	assert.equal(s.args.at(-1), 'ajoute /orders');
	assert.ok(
		fs.existsSync(path.join(r.dir, 'api', '.claude', 'agents', 'pythonista.md')),
		'the project’s own subagents are installed before the dev starts',
	);
	assert.equal(c.db.manager(d.devId).role, 'dev');
});

test('one dev per project: a second one is refused and pointed at the first', async () => {
	const c = await makeCompany();
	const ptys = fakePtys();
	const r = await hireBoth({ ...c, ptys });
	const first = await hireDev({ db: c.db, ptys, missionId: r.missionId, projectId: 'pfront', task: 'a', root: c.root });
	const second = await hireDev({ db: c.db, ptys, missionId: r.missionId, projectId: 'pfront', task: 'b', root: c.root });
	assert.equal(second.ok, false);
	assert.equal(second.devId, first.devId);
});

test('a dev on a project outside the mission brings that project in', async () => {
	const c = await makeCompany();
	const ptys = fakePtys();
	const r = await hireManager({
		db: c.db, pool: null, ptys, society: c.society, projectIds: ['pfront'], mission: 'front seul', root: c.root,
	});
	assert.ok(await until(() => ptys.spawned.length === 1));
	assert.equal(c.db.missionProjects(r.missionId).length, 1);

	const d = await hireDev({ db: c.db, ptys, missionId: r.missionId, projectId: 'pback', task: 'le back aussi', root: c.root });
	assert.equal(d.ok, true, d.error);
	assert.equal(d.preparing, true);
	assert.ok(await until(() => ptys.spawned.length === 2), 'the dev never started');
	assert.equal(c.db.missionProjects(r.missionId).length, 2);
	assert.match(fs.readFileSync(path.join(r.dir, 'CLAUDE.md'), 'utf8'), /`api\/`/, 'the guide lists it');
});

test('a project is found by folder, name or id', async () => {
	const c = await makeCompany();
	const ptys = fakePtys();
	const r = await hireBoth({ ...c, ptys });
	const mission = c.db.mission(r.missionId);
	assert.equal(resolveProject(c.db, mission, 'api')?.id, 'pback');
	assert.equal(resolveProject(c.db, mission, 'API/')?.id, undefined, 'folders are exact');
	assert.equal(resolveProject(c.db, mission, 'Client-FE')?.id, 'pfront', 'names ignore case');
	assert.equal(resolveProject(c.db, mission, 'pback')?.id, 'pback');
	assert.equal(resolveProject(c.db, mission, 'nope'), null);
});

test('waking a member gives its role back', async () => {
	const c = await makeCompany();
	const ptys = fakePtys();
	const r = await hireBoth({ ...c, ptys });
	const extra = roleArgs(c.db, c.db.manager(r.managerId), { port: 1234 });
	assert.ok(extra.includes('--mcp-config'));
	assert.ok(extra.includes('--append-system-prompt'));
	// The same extras compose with a resume and keep the variadics closed.
	const args = buildArgs({ sessionId: 's', mission: '', label: 'x', extra });
	assert.equal(args.at(-1), 'manual', 'an empty prompt is omitted, not passed as ""');
});

// ------------------------------------------------------------ what changed

test('a coordinating manager’s diff spans every project, prefixed by folder', async () => {
	const c = await makeCompany();
	const ptys = fakePtys();
	const r = await hireBoth({ ...c, ptys });
	fs.writeFileSync(path.join(r.dir, 'client-fe', 'app.ts'), 'changed\n');
	fs.writeFileSync(path.join(r.dir, 'api', 'orders.py'), 'new\n');

	const manager = c.db.manager(r.managerId);
	const changes = await memberChanges(c.db, manager);
	assert.deepEqual(changes.files.map((f) => f.path), ['api/orders.py', 'client-fe/app.ts']);

	const diff = await memberFileDiff(c.db, manager, 'client-fe/app.ts');
	assert.equal(diff.ok, true, diff.error);
	assert.equal(diff.path, 'client-fe/app.ts');
	assert.match(diff.diff, /\+changed/);
	assert.equal((await memberFileDiff(c.db, manager, 'ailleurs/x')).ok, false);

	const tree = await memberTree(c.db, manager);
	assert.ok(tree.files.some((f) => f.path === 'api/server.py'));

	const summary = await memberSummary(c.db, manager);
	assert.equal(summary.dirty, true);
	assert.ok(summary.untracked.includes('api/orders.py'));
});

test('a dev’s diff is its own project only, unprefixed', async () => {
	const c = await makeCompany();
	const ptys = fakePtys();
	const r = await hireBoth({ ...c, ptys });
	const d = await hireDev({ db: c.db, ptys, missionId: r.missionId, projectId: 'pback', task: 't', root: c.root });
	fs.writeFileSync(path.join(r.dir, 'api', 'server.py'), 'v2\n');
	fs.writeFileSync(path.join(r.dir, 'client-fe', 'app.ts'), 'not mine\n');
	const changes = await memberChanges(c.db, c.db.manager(d.devId));
	assert.deepEqual(changes.files.map((f) => f.path), ['server.py']);
});

// --------------------------------------------------------------- dismissal

test('dismissing the manager alone leaves the devs and the worktrees', async () => {
	const c = await makeCompany();
	const ptys = fakePtys();
	const r = await hireBoth({ ...c, ptys });
	const d = await hireDev({ db: c.db, ptys, missionId: r.missionId, projectId: 'pfront', task: 't', root: c.root });

	const out = await dismissMember({ db: c.db, ptys, managerId: r.managerId, root: c.root });
	assert.equal(out.ok, true, out.error);
	assert.equal(out.missionClosed, false);
	assert.ok(c.db.manager(d.devId), 'the dev keeps working');
	assert.equal(c.db.manager(r.managerId), null);
	assert.ok(fs.existsSync(path.join(r.dir, 'client-fe')));
});

test('dismissing a dev alone keeps the project worktree for the mission', async () => {
	const c = await makeCompany();
	const ptys = fakePtys();
	const r = await hireBoth({ ...c, ptys });
	const d = await hireDev({ db: c.db, ptys, missionId: r.missionId, projectId: 'pfront', task: 't', root: c.root });
	const out = await dismissMember({ db: c.db, ptys, managerId: d.devId, root: c.root });
	assert.equal(out.ok, true);
	assert.ok(fs.existsSync(path.join(r.dir, 'client-fe')));
	assert.equal(c.db.missionProjects(r.missionId).length, 2);
});

test('the manager with its devs closes the mission — behind one grouped guard', async () => {
	const c = await makeCompany();
	const ptys = fakePtys();
	const r = await hireBoth({ ...c, ptys });
	await hireDev({ db: c.db, ptys, missionId: r.missionId, projectId: 'pfront', task: 't', root: c.root });
	await hireDev({ db: c.db, ptys, missionId: r.missionId, projectId: 'pback', task: 't', root: c.root });
	fs.writeFileSync(path.join(r.dir, 'api', 'server.py'), 'unsaved\n');

	const left = [];
	const refused = await dismissMember({
		db: c.db, ptys, managerId: r.managerId, withDevs: true, root: c.root, onLeave: (id) => left.push(id),
	});
	assert.equal(refused.ok, false);
	assert.equal(refused.needsConfirm, true);
	assert.equal(refused.details.length, 1);
	assert.match(refused.details[0], /^api : 1 fichier/);
	assert.equal(left.length, 0, 'nothing is stopped before the user confirms');
	assert.equal(c.db.membersOf(r.missionId).length, 3);

	const queued = [];
	const done = await dismissMember({
		db: c.db, ptys, reaper: { enqueue: (p) => queued.push(p) }, managerId: r.managerId,
		withDevs: true, force: true, root: c.root, onLeave: (id) => left.push(id),
	});
	assert.equal(done.ok, true, done.error);
	assert.equal(done.missionClosed, true);
	assert.equal(left.length, 3, 'every member’s preview and shell is released first');
	assert.equal(c.db.mission(r.missionId), null);
	assert.equal(c.db.managers().length, 0);
	assert.ok(!fs.existsSync(r.dir), 'the mission directory is moved out for deletion');
	// The branches stay in the repositories: only the checkouts go.
	const branches = await git(['branch', '--list', r.branch], { cwd: c.back.repoPath });
	assert.match(branches.stdout, /village\//);
});

// ---------------------------------------------------------------- talking

test('a message is pasted as one block, then submitted', async () => {
	const ptys = fakePtys();
	ptys.spawn('dev1', {});
	assert.equal(pasteInto(ptys, 'dev1', 'ligne 1\r\nligne 2', { delayMs: 5 }), true);
	await new Promise((r) => setTimeout(r, 30));
	assert.equal(ptys.written[0].d, '\x1b[200~ligne 1\nligne 2\x1b[201~');
	assert.equal(ptys.written[1].d, '\r');
	assert.equal(pasteInto(ptys, 'nobody', 'x'), false, 'no session, no paste');
});
