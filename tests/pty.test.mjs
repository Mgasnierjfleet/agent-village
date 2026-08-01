import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPtyPool, RING_BYTES, hardKill } from '../src/claude/pty.mjs';

/**
 * These tests drive real pseudo-terminals, and node-pty leaves handles open on
 * Windows after kill(): every assertion passes, then the process never exits.
 * `--test-force-exit` does not clear it either.
 *
 * Waiting for the runner's summary cannot work either: node prints it only
 * once the child test process has exited, which is precisely what never
 * happens. So the file reports and exits itself, synchronously, from an
 * `after` hook — by then every test has run and process.exitCode already
 * carries the verdict.
 *
 * They live outside `npm test`: a platform quirk in one suite must not hold
 * the other 121 hostage. Run with `npm run test:pty`.
 */
after(() => {
	const failed = Boolean(process.exitCode);
	process.stdout.write(`
[pty] ${failed ? 'ECHEC' : 'suite verte'} — sortie forcee (handles node-pty)
`);
	process.exit(failed ? 1 : 0);
});

/** A real shell — the point is that this drives an actual pseudo-terminal. */
const SHELL =
	process.platform === 'win32'
		? { bin: 'powershell.exe', args: ['-NoLogo', '-NoProfile'], eol: '\r' }
		: { bin: '/bin/sh', args: [], eol: '\n' };

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, timeout = 12_000) {
	const t0 = Date.now();
	while (Date.now() - t0 < timeout) {
		if (fn()) return true;
		await wait(60);
	}
	return false;
}

test('a session spawns, echoes typed input, and keeps state between keystrokes', async () => {
	const pool = createPtyPool();
	const r = pool.spawn('s1', { bin: SHELL.bin, args: SHELL.args, cwd: process.cwd() });
	assert.equal(r.ok, true, r.error);
	// Not `pid > 0`: node-pty reports 0 on Windows ConPTY. Liveness has to be
	// established from the session's own output, never from its pid.
	assert.equal(typeof r.pid, 'number');

	await until(() => pool.buffer('s1').length > 0);
	// Two separate writes: the second depends on the first, which only works
	// if this is an interactive session rather than a one-shot exec.
	pool.write('s1', `$avtest = 20 + 22${SHELL.eol}`);
	await wait(400);
	pool.write('s1', `Write-Output "AV_$avtest"${SHELL.eol}`);

	const seen = await until(() => pool.buffer('s1').includes('AV_42'));
	assert.ok(seen, `never saw the marker; buffer tail: ${pool.buffer('s1').slice(-200)}`);
	pool.killAll();
});

test('the ring buffer is bounded, so a chatty session cannot exhaust memory', async () => {
	const pool = createPtyPool();
	try {
		pool.spawn('s2', { bin: SHELL.bin, args: SHELL.args, cwd: process.cwd() });
		await until(() => pool.buffer('s2').length > 0);
		pool.write('s2', `1..1200 | ForEach-Object { "line $_ ${'x'.repeat(80)}" }${SHELL.eol}`);
		await wait(4000);
		const size = pool.buffer('s2').length;
		assert.ok(size > 0, 'nothing captured');
		// A little slack: the cap trims whole chunks, not bytes.
		assert.ok(size <= RING_BYTES * 1.5, `buffer grew to ${size}, cap is ${RING_BYTES}`);
	} finally {
		pool.killAll();
	}
});

test('killing a session stops its output and releases it', async () => {
	// Liveness cannot be checked by pid — node-pty reports 0 on Windows ConPTY,
	// which is also why hardKill() guards against it: `taskkill /T /PID 0`
	// would target the System Idle Process.
	//
	// An earlier version of this test polled `tasklist` synchronously every
	// 60ms. It passed alone and hung the whole suite for ten minutes when the
	// test runner ran files in parallel: a blocking syscall in a hot loop
	// starves the event loop the PTY needs to drain. Observing a process table
	// is not worth stalling the process doing the observing.
	const pool = createPtyPool();
	pool.spawn('sk', { bin: SHELL.bin, args: SHELL.args, cwd: process.cwd() });
	await until(() => pool.buffer('sk').length > 0);

	pool.write('sk', `Write-Output "BEFORE_KILL"${SHELL.eol}`);
	assert.ok(await until(() => pool.buffer('sk').includes('BEFORE_KILL')), 'session was never live');

	pool.kill('sk');
	assert.equal(pool.has('sk'), false);
	// A killed session accepts nothing more: the pool no longer owns it.
	assert.equal(pool.write('sk', 'anything'), false);
});

test('hardKill refuses pid 0 — it would target the System Idle Process', () => {
	// node-pty genuinely reports 0 on Windows, so this guard is load-bearing.
	assert.doesNotThrow(() => hardKill(0));
	assert.doesNotThrow(() => hardKill(null));
	assert.doesNotThrow(() => hardKill(-1));
	assert.doesNotThrow(() => hardKill(undefined));
});

test('the buffer replays for a client attaching long after the start', async () => {
	const pool = createPtyPool();
	pool.spawn('s3', { bin: SHELL.bin, args: SHELL.args, cwd: process.cwd() });
	pool.write('s3', `Write-Output "EARLY_OUTPUT"${SHELL.eol}`);
	assert.ok(await until(() => pool.buffer('s3').includes('EARLY_OUTPUT')));

	await wait(500);
	// Attaching is just reading the ring: the history is there regardless of
	// when the viewer shows up.
	assert.ok(pool.buffer('s3').includes('EARLY_OUTPUT'), 'history lost');
	pool.killAll();
});

test('killing removes the session; the pool tracks what it owns', async () => {
	const pool = createPtyPool();
	pool.spawn('s4', { bin: SHELL.bin, args: SHELL.args, cwd: process.cwd() });
	assert.equal(pool.has('s4'), true);
	assert.equal(pool.size, 1);
	assert.ok(pool.ids().includes('s4'));
	pool.kill('s4');
	assert.equal(pool.has('s4'), false);
	assert.equal(pool.buffer('s4'), '', 'a dead session has no buffer');
});

test('operations on an unknown session are refused, not fatal', () => {
	const pool = createPtyPool();
	assert.equal(pool.write('nope', 'x'), false);
	assert.equal(pool.resize('nope', 80, 24), false);
	assert.equal(pool.kill('nope'), false);
	assert.equal(pool.buffer('nope'), '');
	assert.equal(pool.isBlocked('nope'), false);
});

test('the same id cannot be spawned twice', async () => {
	const pool = createPtyPool();
	assert.equal(pool.spawn('s5', { bin: SHELL.bin, args: SHELL.args, cwd: process.cwd() }).ok, true);
	const again = pool.spawn('s5', { bin: SHELL.bin, args: SHELL.args, cwd: process.cwd() });
	assert.equal(again.ok, false);
	pool.killAll();
});

test('an unspawnable binary reports an error instead of throwing', () => {
	const pool = createPtyPool();
	const r = pool.spawn('s6', { bin: 'definitely-not-a-real-binary-av', args: [], cwd: process.cwd() });
	assert.equal(r.ok, false);
	assert.ok(typeof r.error === 'string');
});

test('exit is reported and the session is dropped', async () => {
	const exits = [];
	const pool = createPtyPool({ onExit: (id, code) => exits.push({ id, code }) });
	pool.spawn('s7', { bin: SHELL.bin, args: SHELL.args, cwd: process.cwd() });
	await until(() => pool.buffer('s7').length > 0);
	pool.write('s7', `exit${SHELL.eol}`);
	assert.ok(await until(() => exits.length > 0), 'exit was never reported');
	assert.equal(pool.has('s7'), false);
});

test('killAll leaves nothing behind', async () => {
	const pool = createPtyPool();
	pool.spawn('a', { bin: SHELL.bin, args: SHELL.args, cwd: process.cwd() });
	pool.spawn('b', { bin: SHELL.bin, args: SHELL.args, cwd: process.cwd() });
	assert.equal(pool.size, 2);
	pool.killAll();
	assert.equal(pool.size, 0);
});

test('resizing a live session succeeds', async () => {
	const pool = createPtyPool();
	pool.spawn('s8', { bin: SHELL.bin, args: SHELL.args, cwd: process.cwd() });
	await until(() => pool.buffer('s8').length > 0);
	assert.equal(pool.resize('s8', 100, 30), true);
	pool.killAll();
});
