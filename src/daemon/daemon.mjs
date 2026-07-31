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

	let world = buildWorld({ db, sinceMs, ptyBlocks });
	let fingerprint = worldFingerprint(world);
	/** blocker hash → true, so an alert fires once per blocker, not per tick. */
	const alerted = new Map();

	const http = createServer({
		port,
		token,
		getWorld: () => world,
		onMessage: (msg) => handleMessage(msg, { db, root }),
	});

	await http.listen();
	fs.writeFileSync(PID_FILE, JSON.stringify({ pid: process.pid, port, startedAt: Date.now() }));

	const tick = setInterval(() => {
		try {
			const next = buildWorld({ db, sinceMs, ptyBlocks });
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
	const shutdown = async () => {
		clearInterval(tick);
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

	return { url, port, token, db, http, root, shutdown, getWorld: () => world, ptyBlocks };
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

async function handleMessage(msg, { db, root }) {
	try {
		switch (msg?.type) {
			case 'ping':
				return { ok: true, pong: Date.now() };
			case 'society:list':
				return { ok: true, societies: db.societies() };
			case 'society:add':
				return await addSociety(db, msg.target, { root });
			case 'society:remove':
				return removeSociety(db, msg.id);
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
