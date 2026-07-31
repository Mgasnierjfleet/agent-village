/**
 * M0 probe — drive a real Claude Code session through a PTY and record it.
 *
 * Records the raw output stream with per-chunk timestamps so the prompt
 * patterns of RFC §3.5 are derived from observation rather than guessed.
 *
 * Usage:
 *   node tools/record-permission-prompt.mjs <workdir> <outfile> "<prompt>"
 */
import * as pty from '@lydell/node-pty';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Resolve the real Claude Code executable.
 *
 * On Windows `claude` on PATH is a .cmd shim that CALLs a native
 * `claude.exe`. Spawning the shim through a PTY fails, and going through
 * `cmd.exe /c` would put a wrapper process between the daemon and the
 * session — kill() would then reach the wrapper, not Claude. So we resolve
 * the binary and spawn it directly.
 */
export function resolveClaudeBin() {
	if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
	if (process.platform === 'win32' && process.env.APPDATA) {
		const exe = path.join(
			process.env.APPDATA,
			'npm',
			'node_modules',
			'@anthropic-ai',
			'claude-code',
			'bin',
			'claude.exe',
		);
		if (fs.existsSync(exe)) return exe;
	}
	return 'claude';
}

/**
 * Strip every CLAUDE_CODE_* variable from the inherited environment.
 *
 * A session spawned with CLAUDE_CODE_CHILD_SESSION set writes NO transcript
 * at all, and fails silently — measured at L0. Since all state reading
 * depends on those files, the whole prefix goes, rather than a blacklist
 * that will rot.
 */
export function sanitizedEnv(base = process.env) {
	const env = {};
	let dropped = 0;
	for (const [k, v] of Object.entries(base)) {
		if (k.toUpperCase().startsWith('CLAUDE_CODE_')) {
			dropped++;
			continue;
		}
		env[k] = v;
	}
	return { env, dropped };
}

const workdir = process.argv[2];
const outfile = process.argv[3];
const prompt =
	process.argv[4] ?? 'Execute the shell command: echo HELLO_FROM_PROBE. Nothing else.';

const MAX_MS = 120_000;
const SILENCE_MS = 1_500; // calibrated at L0: observed gaps were 1612ms and 2554ms
const SCREEN_TAIL = 2_000; // match on the current screen, never the whole buffer

fs.mkdirSync(workdir, { recursive: true });

const sessionId = crypto.randomUUID();
const { env, dropped } = sanitizedEnv();
const claudeBin = resolveClaudeBin();

console.log('--- bin      :', claudeBin);
console.log('--- session  :', sessionId);
console.log('--- env      : dropped', dropped, 'CLAUDE_CODE_* vars');
console.log('--- prompt   :', prompt);

const chunks = [];
const t0 = Date.now();
let lastData = t0;
let settled = false;

const p = pty.spawn(
	claudeBin,
	['--session-id', sessionId, '--permission-mode', 'manual', prompt],
	{ name: 'xterm-256color', cols: 120, rows: 34, cwd: workdir, env },
);

p.onData((d) => {
	const now = Date.now();
	chunks.push({ tMs: now - t0, gapMs: now - lastData, bytes: d.length, raw: d });
	lastData = now;
});

const strip = (s) =>
	s
		.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')
		.replace(/\x1b[@-Z\\-_]/g, '')
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

/** The TUI positions the cursor instead of emitting spaces, so words end up
 *  concatenated. Any pattern match must run on this projection. */
const squash = (s) => strip(s).replace(/\s+/g, '');

const PROMPT_PATTERNS = [
	/Entertoconfirm/,
	/Doyouwant/,
	/❯1\./,
	/Yes,anddon'taskagain/,
	/No,andtellClaude/,
];

function currentScreen() {
	return strip(chunks.map((c) => c.raw).join('')).slice(-SCREEN_TAIL);
}

function finish(reason) {
	if (settled) return;
	settled = true;
	const raw = chunks.map((c) => c.raw).join('');
	fs.writeFileSync(outfile, chunks.map((c) => JSON.stringify(c)).join('\n'), 'utf8');
	fs.writeFileSync(outfile.replace(/\.jsonl$/, '.screen.txt'), strip(raw), 'utf8');
	console.log('\n--- REASON:', reason);
	console.log('--- chunks:', chunks.length, '| duration:', Date.now() - t0, 'ms');
	console.log('--- transcript written?', transcriptExists(sessionId) ? 'YES' : 'NO');
	try {
		p.kill();
	} catch {}
	setTimeout(() => process.exit(0), 300);
}

function transcriptExists(id) {
	const root = path.join(process.env.USERPROFILE ?? process.env.HOME, '.claude', 'projects');
	try {
		for (const d of fs.readdirSync(root)) {
			const f = path.join(root, d, `${id}.jsonl`);
			if (fs.existsSync(f) && fs.statSync(f).size > 0) return true;
		}
	} catch {}
	return false;
}

const stages = [];
let lastSnapshotAt = 0;

const poll = setInterval(() => {
	const idle = Date.now() - lastData;
	const hasNew = chunks.length > 0 && lastData > lastSnapshotAt;

	if (hasNew && idle > SILENCE_MS) {
		lastSnapshotAt = Date.now();
		const screen = currentScreen();
		const flat = squash(screen);
		const hit = PROMPT_PATTERNS.find((re) => re.test(flat));
		stages.push({ atMs: Date.now() - t0, idleMs: idle, hit: hit?.source ?? null });
		console.log(
			`\n=== STAGE ${stages.length} @${Date.now() - t0}ms idle=${idle}ms match=${hit?.source ?? 'none'}`,
		);
		console.log(screen.slice(-900));

		if (hit && stages.length < 4) {
			console.log('>>> ENTER');
			p.write('\r');
			lastData = Date.now();
			return;
		}
		clearInterval(poll);
		finish(`captured ${stages.length} stable screens`);
	}

	if (Date.now() - t0 > MAX_MS) {
		clearInterval(poll);
		finish('max duration reached');
	}
}, 150);

p.onExit(({ exitCode }) => finish(`process exited ${exitCode}`));
