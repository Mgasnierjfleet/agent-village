/**
 * The daemon owns the fleet. The browser page is only a window onto it —
 * closing the window stops nothing (RFC §3.1, §3.12).
 */
import fs from 'node:fs';
import path from 'node:path';
import { openDb, HOME } from '../store/db.mjs';
import { createServer } from './http.mjs';
import { loadOrCreateToken } from './security.mjs';
import { buildWorld, worldFingerprint } from '../model/world.mjs';
import { addSociety, removeSociety } from '../model/societies.mjs';
import { resolveShortRoot, checkPathBudget } from '../git/roots.mjs';
import { createReaper, removeWorktree, summarise } from '../git/worktree.mjs';
import { createPtyPool } from '../claude/pty.mjs';
import { createPool, hire, stopManager, dismissManager, wakeManager } from '../model/hiring.mjs';
import { environmentReport } from '../claude/session.mjs';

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

	const token = loadOrCreateToken(HOME);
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
		token,
		getWorld: () => world,
		getBacklog: () => backlog(world),
		onMessage: (msg) => handleMessage(msg, { db, root, ptys, pool, reaper }),
	});

	await http.listen();
	fs.writeFileSync(PID_FILE, JSON.stringify({ pid: process.pid, port, startedAt: Date.now() }));

	const tick = setInterval(() => {
		try {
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

	const url = `http://127.0.0.1:${port}/?token=${token}`;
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

	return { url, port, token, db, http, root, ptys, pool, reaper, shutdown, getWorld: () => world, ptyBlocks };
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

async function handleMessage(msg, { db, root, ptys, pool, reaper }) {
	const societyOf = (id) => db.societies().find((s) => s.id === id) ?? null;
	try {
		switch (msg?.type) {
			case 'ping':
				return { ok: true, pong: Date.now() };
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

			case 'manager:hire':
				return await hire({
					db,
					pool,
					ptys,
					society: societyOf(msg.societyId),
					mission: msg.mission,
					root,
					log: (m) => process.stdout.write(`${m}\n`),
				});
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

export function stop() {
	const lock = readLock();
	if (!lock) return { stopped: false, reason: 'aucun daemon en cours' };
	try {
		process.kill(lock.pid, 'SIGTERM');
	} catch {
		/* already gone */
	}
	fs.rmSync(PID_FILE, { force: true });
	return { stopped: true, pid: lock.pid };
}
