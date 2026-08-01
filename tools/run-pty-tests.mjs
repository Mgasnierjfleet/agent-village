/**
 * Runner for the PTY suite.
 *
 * node-pty cannot terminate cleanly on Windows: the ConPTY teardown wedges so
 * hard that even `process.exit()` inside the suite does not end the process.
 * `--test-force-exit` does not help, and waiting for the test runner's summary
 * cannot work either — node prints it only once the child has exited, which is
 * exactly what never happens.
 *
 * So the suite prints its own verdict marker when every test has run, and this
 * wrapper waits for that marker and then kills the tree. The verdict comes
 * from the suite, never from the exit code of a process that cannot exit.
 */
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';

const MARKER = /\[pty\] (suite verte|ECHEC)/;
const TIMEOUT_MS = 180_000;

const child = spawn(process.execPath, ['--test', 'tests/pty.test.mjs'], {
	stdio: ['ignore', 'pipe', 'pipe'],
	windowsHide: true,
});

let out = '';
let settled = false;

function killTree(pid) {
	try {
		if (process.platform === 'win32') {
			execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
				windowsHide: true,
				stdio: 'ignore',
			});
		} else {
			process.kill(pid, 'SIGKILL');
		}
	} catch {
		/* already gone */
	}
}

function finish(code, why) {
	if (settled) return;
	settled = true;
	clearTimeout(watchdog);
	killTree(child.pid);
	process.stdout.write(`\n[run-pty] ${why}\n`);
	// Our own exit is safe: this process never touched a PTY.
	process.exit(code);
}

for (const stream of [child.stdout, child.stderr]) {
	stream.on('data', (d) => {
		const s = String(d);
		out += s;
		process.stdout.write(s);
		const m = MARKER.exec(out);
		if (m) {
			const green = m[1] === 'suite verte';
			finish(green ? 0 : 1, green ? 'suite PTY verte' : 'suite PTY en échec');
		}
	});
}

child.on('exit', (code) => finish(code ?? 0, 'le processus est sorti seul'));

const watchdog = setTimeout(
	() => finish(1, 'délai dépassé — aucun verdict, la suite est réellement bloquée'),
	TIMEOUT_MS,
);
