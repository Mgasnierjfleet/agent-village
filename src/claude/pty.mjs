/**
 * PTY pool — one pseudo-terminal per manager, owned by the daemon and
 * independent of any browser connection (RFC §3.6).
 *
 * Detection is calibrated from a real capture at L0, not guessed:
 *  - 1500ms of silence, not 800: observed gaps before a stable prompt were
 *    1612ms and 2554ms.
 *  - Patterns are matched on the CURRENT screen, never the accumulated buffer.
 *    Matching the whole buffer made every state after the first prompt look
 *    blocked forever.
 *  - Comparison runs on a whitespace-stripped projection, because the TUI
 *    positions the cursor instead of emitting spaces: the screen really does
 *    read `Entertoconfirm`.
 */
import * as pty from '@lydell/node-pty';
import { execFile } from 'node:child_process';

/**
 * Belt-and-braces tree kill, used after `p.kill()`.
 *
 * `p.kill()` does terminate the session — verified: a completed run leaves no
 * orphan shell behind. An earlier run did leave two, but that was an aborted
 * test series whose cleanup never ran, not a defect in termination. Recorded
 * here because the wrong conclusion is the tempting one.
 *
 * This remains as a second line for the case `p.kill()` cannot cover: a
 * session that ignores its signal, or a POSIX process group with children of
 * its own.
 *
 * The guard on `pid` is not defensive noise. node-pty reports **pid 0** on
 * Windows ConPTY, and `taskkill /F /T /PID 0` targets the System Idle Process.
 */
export function hardKill(pid) {
	if (!pid || pid <= 0) return;
	try {
		if (process.platform === 'win32') {
			// /T walks the tree, /F does not ask.
			execFile('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true }, () => {});
		} else {
			try {
				process.kill(-pid, 'SIGKILL'); // the whole process group
			} catch {
				process.kill(pid, 'SIGKILL');
			}
		}
	} catch {
		/* already gone */
	}
}

export function isAlive(pid) {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return e?.code === 'EPERM';
	}
}

export const SILENCE_MS = 1_500;
export const RING_BYTES = 256 * 1024;
const SCREEN_TAIL = 2_000;

/** Captured verbatim at L0. Note the U+2019 apostrophe — `'` never matches. */
export const TRUST_PATTERNS = [/❯1\.Yes,Itrustthisfolder/, /Entertoconfirm·Esctocancel/];
export const PERMISSION_PATTERNS = [
	/Thiscommandrequiresapproval/,
	/Doyouwanttoproceed\?/,
	/Esctocancel·Tabtoamend/,
	/Yes,anddon’taskagainfor/,
];

export const stripAnsi = (s) =>
	String(s)
		.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')
		.replace(/\x1b[@-Z\\-_]/g, '')
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

export const squash = (s) => stripAnsi(s).replace(/\s+/g, '');

/** Classify a stable screen. Null when it is not waiting for anything. */
export function classifyScreen(screen) {
	const flat = squash(String(screen).slice(-SCREEN_TAIL));
	if (TRUST_PATTERNS.some((re) => re.test(flat))) return 'trust';
	if (PERMISSION_PATTERNS.some((re) => re.test(flat))) return 'permission';
	return null;
}

/** Best-effort label: the command the prompt is asking about. */
export function permissionLabel(screen) {
	const clean = stripAnsi(String(screen)).replace(/\s+/g, ' ');
	const m = /(?:Bash command|Tool)\s+(.{3,80}?)\s+(?:This command|Do you want)/i.exec(clean);
	return m ? m[1].trim().slice(0, 60) : 'demande une autorisation';
}

export function createPtyPool({ onData, onBlock, onUnblock, onExit, log = () => {} } = {}) {
	/** id → session */
	const sessions = new Map();

	function ring(s) {
		return s.chunks.join('');
	}

	function push(s, data) {
		s.chunks.push(data);
		s.size += data.length;
		while (s.size > RING_BYTES && s.chunks.length > 1) {
			s.size -= s.chunks.shift().length;
		}
	}

	function poll(s) {
		if (Date.now() - s.lastData < SILENCE_MS) return;
		if (s.settledAt === s.lastData) return; // already classified this screen
		s.settledAt = s.lastData;

		const kind = classifyScreen(ring(s));
		if (kind === 'trust' && s.autoTrust) {
			// The daemon created this workspace, from a repository the user added
			// and for a mission the user wrote. Trusting it asserts nothing the
			// user has not already asserted, so clearing it silently is honest.
			//
			// A PERMISSION prompt is the opposite: a fresh decision about an
			// action nobody has approved. It is never auto-answered — doing so
			// would delete half the reason this product exists.
			log(`[${s.id}] confiance du dossier levée automatiquement`);
			s.p.write('\r');
			s.lastData = Date.now();
			s.settledAt = 0;
			return;
		}
		if (kind === 'permission') {
			if (!s.blocked) {
				s.blocked = true;
				onBlock?.(s.id, permissionLabel(ring(s)));
			}
			return;
		}
		if (s.blocked) {
			s.blocked = false;
			onUnblock?.(s.id);
		}
	}

	return {
		/** Spawn and take ownership. Never throws; returns {ok}. */
		spawn(id, { bin, args, cwd, env, cols = 120, rows = 34, autoTrust = false }) {
			if (sessions.has(id)) return { ok: false, error: 'session déjà ouverte' };
			let p;
			try {
				p = pty.spawn(bin, args, { name: 'xterm-256color', cols, rows, cwd, env });
			} catch (e) {
				return { ok: false, error: String(e?.message ?? e) };
			}
			const s = {
				id,
				p,
				chunks: [],
				size: 0,
				lastData: Date.now(),
				settledAt: 0,
				blocked: false,
				autoTrust,
				cols,
				rows,
			};
			sessions.set(id, s);

			p.onData((d) => {
				push(s, d);
				s.lastData = Date.now();
				if (s.blocked) {
					// Output resumed: whatever it was waiting for is answered.
					s.blocked = false;
					onUnblock?.(id);
				}
				onData?.(id, d);
			});
			p.onExit(({ exitCode }) => {
				clearInterval(s.timer);
				sessions.delete(id);
				onExit?.(id, exitCode);
			});
			s.timer = setInterval(() => {
				try {
					poll(s);
				} catch {
					/* a detection failure must never kill the session */
				}
			}, 250);
			s.timer.unref?.();

			return { ok: true, pid: p.pid };
		},

		/** Replay buffer, so attaching an hour later still shows the history. */
		buffer: (id) => (sessions.has(id) ? ring(sessions.get(id)) : ''),
		has: (id) => sessions.has(id),
		pidOf: (id) => sessions.get(id)?.p?.pid ?? null,
		isBlocked: (id) => sessions.get(id)?.blocked ?? false,

		write(id, data) {
			const s = sessions.get(id);
			if (!s) return false;
			s.p.write(String(data));
			return true;
		},

		resize(id, cols, rows) {
			const s = sessions.get(id);
			if (!s) return false;
			try {
				s.p.resize(Math.max(20, cols | 0), Math.max(5, rows | 0));
				s.cols = cols;
				s.rows = rows;
				return true;
			} catch {
				return false;
			}
		},

		kill(id) {
			const s = sessions.get(id);
			if (!s) return false;
			const pid = s.p?.pid;
			try {
				s.p.kill();
			} catch {
				/* already dead */
			}
			clearInterval(s.timer);
			sessions.delete(id);
			// Always follow up with a tree kill: p.kill() leaves the children
			// running on Windows, so the session would survive its own removal.
			hardKill(pid);
			return true;
		},

		/** Synchronous enough for shutdown: nothing may outlive the daemon. */
		killAll() {
			const pids = [];
			for (const id of [...sessions.keys()]) {
				pids.push(sessions.get(id)?.p?.pid);
				this.kill(id);
			}
			return pids.filter(Boolean);
		},

		get size() {
			return sessions.size;
		},
		ids: () => [...sessions.keys()],
	};
}
