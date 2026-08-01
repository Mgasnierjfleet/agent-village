/**
 * One command for the whole thing.
 *
 * The daemon and the interface are two processes, and running them by hand is
 * how you end up staring at an empty village: a stale `dist/`, or a dev server
 * faithfully forwarding to a port with nothing behind it. Both happened. So
 * this starts both, waits for the first build before opening anything, and —
 * the part that actually matters — takes both down together.
 *
 * ORDERING, WHICH IS LOAD-BEARING.
 *
 * `start()` installs its own SIGINT handler that ends with `process.exit(0)`.
 * Node runs signal handlers in registration order, so ours has to be installed
 * BEFORE the daemon starts, and it has to kill the child synchronously — once
 * the daemon's handler runs, the process is gone and anything asynchronous we
 * had queued never happens. That is exactly how you orphan an `ng` process
 * that then holds port 4200 against the next run.
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const NG = path.join(ROOT, 'ui', 'node_modules', '@angular', 'cli', 'bin', 'ng.js');
/** Same convention as the daemon's own lock, and the same reason. */
const PID_FILE = path.join(os.homedir(), '.agent-village', 'ui-build.pid');

const argv = process.argv.slice(2);
const useDevServer = argv.includes('--serve');
const noOpen = argv.includes('--no-open');
const portArg = argv.indexOf('--port');
const port = portArg >= 0 ? Number(argv[portArg + 1]) : undefined;

/**
 * `ng build --watch` by default, not `ng serve`.
 *
 * The watcher rebuilds into `dist/` and the daemon serves it, so everything
 * stays on one port and no proxy exists to be misconfigured. `--serve` opts
 * into the dev server for hot reload, which needs `ui/proxy.conf.json` and a
 * second port.
 */
const ngArgs = useDevServer
	? ['serve']
	: ['build', '--watch', '--configuration', 'development'];

function alive(pid) {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return e?.code === 'EPERM';
	}
}

/** A pid alone is not proof: numbers get reused. */
function isNode(pid) {
	try {
		if (process.platform === 'win32') {
			const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], {
				encoding: 'utf8',
				windowsHide: true,
				stdio: ['ignore', 'pipe', 'ignore'],
			});
			return /node\.exe/i.test(out);
		}
		return /node/.test(execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' }));
	} catch {
		return false;
	}
}

/**
 * Reclaim a build left behind by a previous run.
 *
 * Ctrl+C in a real console reaches the whole process group, so the child
 * normally dies with us twice over — its own signal, and our handler. What
 * neither covers is being killed outright: a `taskkill /F`, a crash, a
 * terminal closed the hard way. Measured on this machine, a signal delivered
 * with `process.kill` does not run a JS handler on Windows AT ALL, for SIGINT
 * as much as SIGTERM — so anything arriving that way leaves the build running,
 * holding a port in `--serve` mode.
 *
 * THE OWNER FIELD IS NOT DECORATION. A first version recorded only the child
 * pid, and a second `npm start` cheerfully killed the build belonging to a
 * perfectly healthy first one — it could not tell "left behind" from "someone
 * else's". Recording who owns the child is what makes that distinguishable.
 */
function reclaimPreviousBuild() {
	let record;
	try {
		record = JSON.parse(fs.readFileSync(PID_FILE, 'utf8'));
	} catch {
		return; // no previous run, or a file from before this format
	}
	const { owner, child: previousChild } = record ?? {};

	if (alive(owner) && owner !== process.pid) {
		// Not an orphan: another orchestrator owns it. Leave it alone entirely —
		// the daemon lock check above has already refused this start.
		return;
	}
	if (previousChild && isNode(previousChild)) {
		process.stdout.write(
			`build orphelin d'une session précédente récupéré (pid ${previousChild})\n`,
		);
		killTree(previousChild);
	}
	fs.rmSync(PID_FILE, { force: true });
}

function killTree(pid) {
	if (!pid || pid <= 0) return;
	try {
		if (process.platform === 'win32') {
			execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
				windowsHide: true,
				stdio: 'ignore',
			});
		} else {
			process.kill(-pid, 'SIGKILL');
		}
	} catch {
		/* already gone */
	}
}

/*
 * Refuse before building anything.
 *
 * The daemon would refuse a second instance anyway, but only after we had
 * spawned a build and waited out its first pass — so the failure arrived a
 * dozen seconds late, behind output that looked like success. Reading the
 * lock is cheap; importing `daemon.mjs` here is safe because only `start()`
 * installs signal handlers, never the import.
 */
const { readLock, start } = await import('../src/daemon/daemon.mjs');

const running = readLock();
if (running) {
	process.stderr.write(
		`un agent-village tourne déjà (pid ${running.pid}, port ${running.port}).\n` +
			`Arrête-le d'abord — Ctrl+C dans son terminal, ou « npm run stop ».\n`,
	);
	process.exit(1);
}

reclaimPreviousBuild();

const child = spawn(process.execPath, [NG, ...ngArgs], {
	cwd: path.join(ROOT, 'ui'),
	stdio: ['ignore', 'pipe', 'pipe'],
	windowsHide: true,
});

try {
	fs.mkdirSync(path.dirname(PID_FILE), { recursive: true });
	fs.writeFileSync(PID_FILE, JSON.stringify({ owner: process.pid, child: child.pid }));
} catch {
	/* the reclaim is a convenience, never a reason to fail to start */
}

let killed = false;
function killChild() {
	if (killed || !child.pid) return;
	killed = true;
	// Synchronous, and /T because ng spawns workers of its own.
	killTree(child.pid);
	try {
		fs.rmSync(PID_FILE, { force: true });
	} catch {
		/* nothing to clean */
	}
}

// Installed before start(), and synchronous, for the reason at the top.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, killChild);
process.on('exit', killChild);

/** Resolves on the first successful build, so nothing opens onto a 503. */
const firstBuild = new Promise((resolve) => {
	const ready = useDevServer ? /Local:\s*http/ : /bundle generation complete/i;
	let settled = false;
	const watch = (chunk) => {
		const s = String(chunk);
		process.stdout.write(s.replace(/^/gm, '  │ '));
		if (!settled && ready.test(s)) {
			settled = true;
			resolve();
		}
	};
	child.stdout.on('data', watch);
	child.stderr.on('data', watch);
});

child.on('exit', (code) => {
	// A failed build is not a reason to take the daemon down: the village keeps
	// serving whatever was last built, and the error is already on screen.
	if (!killed) process.stdout.write(`\n⚠ le build de l'interface s'est arrêté (code ${code})\n`);
});

process.stdout.write(
	useDevServer
		? "démarrage : serveur de dev Angular + daemon\n"
		: "démarrage : build de l'interface (watch) + daemon\n",
);

await firstBuild;
process.stdout.write('\ninterface prête.\n');

let daemon;
try {
	daemon = await start(port ? { port } : {});
} catch (e) {
	process.stderr.write(`${e.message}\n`);
	killChild();
	process.exit(1);
}

const url = useDevServer ? 'http://localhost:4200/' : daemon.url;
process.stdout.write(`\nagent-village en écoute\n\n  ${url}\n\n`);
process.stdout.write('Ctrl+C arrête le daemon ET le build.\n');

if (!noOpen) {
	const [cmd, args] =
		process.platform === 'win32'
			? ['cmd', ['/c', 'start', '', url]]
			: process.platform === 'darwin'
				? ['open', [url]]
				: ['xdg-open', [url]];
	try {
		spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
	} catch {
		/* the URL is printed above anyway */
	}
}
