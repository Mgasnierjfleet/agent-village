/**
 * The daemon owns the fleet. The browser page is only a window onto it —
 * closing the window stops nothing (RFC §3.1, §3.12).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDb, HOME } from '../store/db.mjs';
import { createServer, buildStamp } from './http.mjs';
import { buildWorld, worldFingerprint } from '../model/world.mjs';
import { addSociety, removeSociety } from '../model/societies.mjs';
import { resolveShortRoot, checkPathBudget } from '../git/roots.mjs';
import {
	createReaper,
	removeWorktree,
	summarise,
	changedFiles,
	fileDiff,
	projectTree,
} from '../git/worktree.mjs';
import { createPtyPool } from '../claude/pty.mjs';
import { createPool, hire, stopManager, dismissManager, wakeManager } from '../model/hiring.mjs';
import { environmentReport } from '../claude/session.mjs';
import {
	listTemplates,
	getTemplate,
	saveTemplate,
	removeTemplate,
	discoverIn,
	importFrom,
	installInto,
	listInWorktree,
	removeFromWorktree,
} from '../model/agents.mjs';

export const DEFAULT_PORT = 7787;
const PID_FILE = path.join(HOME, 'daemon.pid');
const TICK_MS = 1_000;

function isAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return e?.code === 'EPERM';
	}
}

/** Reads the lock, clearing it if the recorded process is gone. */
export function readLock() {
	try {
		const raw = JSON.parse(fs.readFileSync(PID_FILE, 'utf8'));
		if (raw?.pid && isAlive(raw.pid)) return raw;
		fs.rmSync(PID_FILE, { force: true });
	} catch {
		/* no lock, or unreadable — treat as absent */
	}
	return null;
}

export async function start({ port = DEFAULT_PORT, sinceMs } = {}) {
	const existing = readLock();
	if (existing) {
		throw new Error(`un daemon tourne déjà (pid ${existing.pid}, port ${existing.port})`);
	}

	fs.mkdirSync(HOME, { recursive: true });

	// Refuse to start rather than fail later at deletion time. The MAX_PATH
	// failure is silent and late: everything works until a workspace has to be
	// removed, and then it simply cannot be.
	const root = resolveShortRoot();
	const budget = checkPathBudget(root);
	if (!budget.ok) throw new Error(budget.message);

	const db = openDb();

	/** sessionId → blocker label observed on the terminal stream. */
	const ptyBlocks = new Map();

	const sessionOf = (managerId) => db.managers().find((m) => m.id === managerId)?.sessionId ?? null;

	const ptys = createPtyPool({
		log: (m) => process.stdout.write(`${m}\n`),
		onData: (id, chunk) => http.broadcast('pty', { managerId: id, chunk }),
		onBlock: (id, label) => {
			const sid = sessionOf(id);
			// Keyed by session, because that is what the world projection reads.
			if (sid) ptyBlocks.set(sid, label);
		},
		onUnblock: (id) => {
			const sid = sessionOf(id);
			if (sid) ptyBlocks.delete(sid);
		},
		onExit: (id) => {
			const sid = sessionOf(id);
			if (sid) ptyBlocks.delete(sid);
			db.updateManager(id, { state: 'idle', pid: null, endedAt: Date.now() });
		},
	});

	const reaper = createReaper({ root, log: (m) => process.stdout.write(`${m}\n`) });
	reaper.sweep();
	const pool = createPool({ root, log: (m) => process.stdout.write(`${m}\n`) });

	const livePtys = () => new Set(ptys.ids());
	let world = buildWorld({ db, sinceMs, ptyBlocks, livePtys: livePtys() });
	let fingerprint = worldFingerprint(world);
	/** blocker hash → true, so an alert fires once per blocker, not per tick. */
	const alerted = new Map();

	const http = createServer({
		port,
		getWorld: () => world,
		getBacklog: () => backlog(world),
		onMessage: (msg) =>
			handleMessage(msg, {
				db, root, ptys, pool, reaper,
				onStopRequest: () => shutdown().finally(() => process.exit(0)),
			}),
	});

	await http.listen();
	fs.writeFileSync(PID_FILE, JSON.stringify({ pid: process.pid, port, startedAt: Date.now() }));

	/*
	 * Tell open pages when the frontend has been rebuilt.
	 *
	 * `npm start` watches and rebuilds, but nothing reloads the tab, so every
	 * change silently kept running the old bundle — a fixed bug looks exactly
	 * like an unfixed one. The daemon already polls once a second; noticing a
	 * new build costs one stat of a handful of files.
	 */
	let stamp = buildStamp();

	const tick = setInterval(() => {
		try {
			const nextStamp = buildStamp();
			if (stamp && nextStamp && nextStamp !== stamp) {
				stamp = nextStamp;
				http.broadcast('reload', { at: nextStamp });
			}

			const next = buildWorld({ db, sinceMs, ptyBlocks, livePtys: livePtys() });
			const fp = worldFingerprint(next);
			world = next;
			if (fp !== fingerprint) {
				fingerprint = fp;
				http.broadcast('world', next);
			}
			fireAlerts(next, alerted, http);
		} catch (e) {
			// A tick must never kill the daemon: the village degrades, it does
			// not disappear.
			process.stderr.write(`tick error: ${e?.stack ?? e}\n`);
		}
	}, TICK_MS);
	tick.unref?.();

	const url = `http://127.0.0.1:${port}/`;
	// Adopt what a previous run already prepared before building anything new:
	// the pool is in-memory, and without this every restart silently paid for
	// another full dependency install.
	void pool
		.adopt(db.societies(), {
			managers: db.managers(),
			onSurplus: async (society, spare) => {
				const removed = await removeWorktree({
					repoPath: society.repoPath,
					worktreePath: spare.worktreePath,
					force: true,
					root,
				});
				if (removed.queuedForDeletion) reaper.enqueue(removed.queuedForDeletion);
			},
		})
		.then(() => pool.replenish(db.societies()))
		.catch(() => pool.replenish(db.societies()));

	// The transcript failure is silent, so say something while it is still
	// cheap to act on.
	const envReport = environmentReport();
	if (envReport.contaminated) {
		process.stdout.write(
			`environnement assaini : ${envReport.droppedEnvVars} variables CLAUDE_CODE_* retirées ` +
				`(sinon les sessions n'écriraient aucun transcript)\n`,
		);
	}
	if (envReport.binResolved === false) {
		process.stdout.write(`attention : claude introuvable à ${envReport.bin}\n`);
	}

	const shutdown = async () => {
		clearInterval(tick);
		ptys.killAll();
		await http.close();
		try {
			db.close();
		} catch {
			/* ignore */
		}
		fs.rmSync(PID_FILE, { force: true });
	};

	for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
		process.on(sig, () => {
			shutdown().finally(() => process.exit(0));
		});
	}

	return { url, port, db, http, root, ptys, pool, reaper, shutdown, getWorld: () => world, ptyBlocks };
}

/**
 * Blockers waiting right now.
 *
 * With no page open no notification can be shown, so the daemon simply keeps
 * the state and a freshly attached page is told what it missed. Otherwise
 * closing the window for an afternoon means silently losing every alert.
 */
function backlog(world) {
	const waiting = [];
	for (const s of world.societies)
		for (const m of s.managers)
			for (const a of [m, ...m.subagents])
				if (a.blocker) waiting.push({ society: s.name, agent: a.name ?? a.title ?? a.id, blocker: a.blocker });
	return waiting;
}

/**
 * Emit one alert per distinct blocker.
 *
 * Without this an agent blocked for ten minutes would emit six hundred
 * notifications (RFC §3.11).
 */
function fireAlerts(world, alerted, http) {
	const live = new Set();
	for (const s of world.societies)
		for (const m of s.managers)
			for (const a of [m, ...m.subagents]) {
				if (!a.blocker) continue;
				live.add(a.blocker.hash);
				if (alerted.has(a.blocker.hash)) continue;
				alerted.set(a.blocker.hash, Date.now());
				http.broadcast('alert', {
					society: s.name,
					agent: a.name ?? a.title ?? a.sessionId,
					blocker: a.blocker,
				});
			}
	// Forget resolved blockers, so the same question can alert again later.
	for (const h of [...alerted.keys()]) if (!live.has(h)) alerted.delete(h);
}

async function handleMessage(msg, { db, root, ptys, pool, reaper, onStopRequest }) {
	const societyOf = (id) => db.societies().find((s) => s.id === id) ?? null;

	/** Manager + the base its work is measured against, or a readable refusal. */
	const worktreeOf = (managerId) => {
		const m = db.managers().find((x) => x.id === managerId);
		if (!m) return { ok: false, error: 'manager inconnu' };
		const soc = societyOf(m.societyId);
		if (!soc) return { ok: false, error: 'société inconnue' };
		return { ok: true, m, base: soc.defaultBranch };
	};
	try {
		switch (msg?.type) {
			case 'ping':
				return { ok: true, pong: Date.now() };
			case 'daemon:stop':
				// Asked over the API so that shutdown() runs inside the daemon: a
				// signal would terminate it on Windows without running any handler,
				// leaving the database and the server closed by nobody.
				setTimeout(() => {
					void onStopRequest?.();
				}, 50).unref();
				return { ok: true, stopping: true };
			case 'society:list':
				return { ok: true, societies: db.societies() };
			case 'society:add': {
				const r = await addSociety(db, msg.target, { root });
				// Start warming a workspace straight away, so the first hire in a
				// freshly added society is instant rather than 37 seconds.
				if (r.ok) pool?.replenish([societyOf(r.id)].filter(Boolean));
				return r;
			}
			case 'society:remove':
				return removeSociety(db, msg.id);
			case 'society:setAgents': {
				if (!societyOf(msg.societyId)) return { ok: false, error: 'société inconnue' };
				db.setSocietyAgents(msg.societyId, msg.names ?? []);
				return { ok: true, names: db.societyAgents(msg.societyId) };
			}

			case 'manager:hire':
				return await hire({
					db,
					pool,
					ptys,
					society: societyOf(msg.societyId),
					mission: msg.mission,
					agents: msg.agents,
					root,
					log: (m) => process.stdout.write(`${m}\n`),
				});

			/*
			 * A manager's own subagents, changed while it is already at work.
			 *
			 * Claude Code loads `.claude/agents` at session start and does not
			 * watch it, so writing the file changes nothing until the session is
			 * restarted. `manager:reload` exists for exactly that, and the UI says
			 * so rather than letting the change look applied when it is not.
			 */
			case 'manager:agents': {
				const ctx = worktreeOf(msg.managerId);
				if (!ctx.ok) return ctx;
				return {
					ok: true,
					installed: listInWorktree(ctx.m.worktreePath),
					available: listTemplates().map((t) => ({
						name: t.name,
						description: t.description,
						model: t.model,
						color: t.color,
					})),
				};
			}
			case 'manager:agentAdd': {
				const ctx = worktreeOf(msg.managerId);
				if (!ctx.ok) return ctx;
				const r = installInto(ctx.m.worktreePath, [msg.name]);
				if (!r.ok) return r;
				if (!r.installed.length) return { ok: false, error: 'modèle introuvable' };
				return { ok: true, installed: r.installed, needsReload: true };
			}
			case 'manager:agentRemove': {
				const ctx = worktreeOf(msg.managerId);
				if (!ctx.ok) return ctx;
				const r = removeFromWorktree(ctx.m.worktreePath, msg.name);
				return r.ok ? { ok: true, needsReload: true } : r;
			}
			case 'manager:reload': {
				// Stop then resume: a new process, the same conversation, and a
				// fresh read of `.claude/agents`.
				const stopped = stopManager({ db, ptys, managerId: msg.managerId });
				if (!stopped.ok) return stopped;
				return await wakeManager({ db, ptys, managerId: msg.managerId });
			}

			// ------------------------------------------------ subagent templates
			case 'agent:list':
				return { ok: true, agents: listTemplates() };
			case 'agent:get': {
				const t = getTemplate(msg.name);
				return t ? { ok: true, agent: t } : { ok: false, error: 'modèle introuvable' };
			}
			case 'agent:save':
				return saveTemplate(msg.agent ?? {});
			case 'agent:remove':
				return removeTemplate(msg.name);
			case 'agent:discover': {
				// What a repository already carries, so good agents can be adopted
				// rather than retyped.
				const soc = societyOf(msg.societyId);
				if (!soc) return { ok: false, error: 'société inconnue' };
				return { ok: true, agents: discoverIn(soc.repoPath) };
			}
			case 'agent:import': {
				const soc = societyOf(msg.societyId);
				if (!soc) return { ok: false, error: 'société inconnue' };
				return importFrom(soc.repoPath, msg.names);
			}
			case 'manager:stop':
				return stopManager({ db, ptys, managerId: msg.managerId });
			case 'manager:wake':
				return await wakeManager({ db, ptys, managerId: msg.managerId });
			case 'manager:summary': {
				// End of mission: what did this manager actually change?
				const m = db.managers().find((x) => x.id === msg.managerId);
				if (!m) return { ok: false, error: 'manager inconnu' };
				const soc = societyOf(m.societyId);
				if (!soc) return { ok: false, error: 'société inconnue' };
				return {
					ok: true,
					branch: m.branch,
					...(await summarise({ worktreePath: m.worktreePath, base: soc.defaultBranch })),
				};
			}
			case 'manager:tree': {
				// The whole project, with what this manager touched marked.
				const ctx = worktreeOf(msg.managerId);
				if (!ctx.ok) return ctx;
				return {
					...(await projectTree({ worktreePath: ctx.m.worktreePath, base: ctx.base })),
					branch: ctx.m.branch,
				};
			}
			case 'manager:changes': {
				// Every file this manager touched, for the diff explorer's tree.
				const ctx = worktreeOf(msg.managerId);
				if (!ctx.ok) return ctx;
				return {
					...(await changedFiles({ worktreePath: ctx.m.worktreePath, base: ctx.base })),
					branch: ctx.m.branch,
				};
			}
			case 'manager:fileDiff': {
				const ctx = worktreeOf(msg.managerId);
				if (!ctx.ok) return ctx;
				return await fileDiff({
					worktreePath: ctx.m.worktreePath,
					base: ctx.base,
					rel: msg.path,
				});
			}

			case 'manager:dismiss':
				return await dismissManager({
					db,
					ptys,
					reaper,
					managerId: msg.managerId,
					force: Boolean(msg.force),
					root,
				});

			case 'pty:input':
				return { ok: ptys.write(msg.managerId, msg.data) };
			case 'pty:resize':
				return { ok: ptys.resize(msg.managerId, msg.cols, msg.rows) };
			case 'pty:attach':
				return { ok: true, buffer: ptys.buffer(msg.managerId), live: ptys.has(msg.managerId) };

			default:
				return { ok: false, error: `message inconnu : ${msg?.type ?? '(aucun)'}` };
		}
	} catch (e) {
		// A handler that throws must surface as a readable error, not as a 500
		// with a stack trace in the browser console.
		return { ok: false, error: String(e?.message ?? e) };
	}
}

export function status() {
	const lock = readLock();
	return lock ? { running: true, ...lock } : { running: false };
}

/**
 * Stop the daemon, and everything it spawned.
 *
 * On Windows SIGTERM is not a real signal: `process.kill(pid, 'SIGTERM')`
 * terminates the process outright without ever running its JS handler —
 * measured, a child that registers one exits code 1 having printed nothing.
 * So the previous path never executed shutdown(): the database was never
 * closed, the HTTP server never closed, ptys.killAll() never called.
 *
 * What it did NOT do is leak sessions. The claim that a claude.exe outlived
 * `stop` does not reproduce: three faithful runs of the old path, each with a
 * PTY child and a grandchild of its own, left zero survivors, and so did a run
 * driving the real claude.exe. Windows tears ConPTY children down with the
 * pseudoconsole when its owner dies. (`pty.mjs` records the same correction
 * for the same misattributed observation.)
 *
 * So this is not a fix for an orphan leak. It is the difference between
 * cleanup that happens on purpose and cleanup that happens by accident:
 * asking over the API is the only way those three closes run at all. The tree
 * kill below stays for the daemon that cannot be reached or will not go.
 */
export async function stop({ timeoutMs = 8000 } = {}) {
	const lock = readLock();
	if (!lock) return { stopped: false, reason: 'aucun daemon en cours' };

	// Ask the daemon to stop itself. This is not politeness: it is the only way
	// shutdown() runs at all, and with it the PTY kill, the server close and the
	// database close.
	let asked = false;
	try {
		const res = await fetch(`http://127.0.0.1:${lock.port}/api/send`, {
			method: 'POST',
			// A write, so Origin is required — and this caller is not a browser,
			// which is exactly the gap the removed token used to cover.
			headers: {
				'content-type': 'application/json',
				origin: `http://127.0.0.1:${lock.port}`,
			},
			body: JSON.stringify({ type: 'daemon:stop' }),
			signal: AbortSignal.timeout(3000),
		});
		asked = res.ok;
	} catch {
		/* unreachable daemon: fall through to the blunt path */
	}

	const deadline = Date.now() + timeoutMs;
	while (asked && Date.now() < deadline && isAlive(lock.pid)) {
		await new Promise((r) => setTimeout(r, 150));
	}

	if (isAlive(lock.pid)) {
		// It did not go quietly. Sessions may leak, but the daemon must not.
		try {
			if (process.platform === 'win32') {
				execFileSync('taskkill', ['/F', '/T', '/PID', String(lock.pid)], {
					windowsHide: true, stdio: 'ignore',
				});
			} else {
				process.kill(lock.pid, 'SIGKILL');
			}
		} catch {
			/* already gone */
		}
	}

	fs.rmSync(PID_FILE, { force: true });
	return { stopped: true, pid: lock.pid, graceful: asked };
}
