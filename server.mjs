#!/usr/bin/env node
/**
 * agent-village — CLI entry point.
 *
 *   agent-village start [--port N]   run the daemon in the foreground
 *   agent-village status             is one running?
 *   agent-village url                print the URL, token included
 *   agent-village stop               stop it
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { start, stop, status, DEFAULT_PORT } from './src/daemon/daemon.mjs';
import { frontendBuilt } from './src/daemon/http.mjs';
import { HOME } from './src/store/db.mjs';

/** Open a URL in the default browser, best effort — never fatal. */
function openBrowser(url) {
	const [cmd, args] =
		process.platform === 'win32'
			? // `start` is a cmd builtin; the empty string is the window title,
				// without which a quoted URL would be taken for one.
				['cmd', ['/c', 'start', '', url]]
			: process.platform === 'darwin'
				? ['open', [url]]
				: ['xdg-open', [url]];
	try {
		spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
	} catch {
		/* the URL is printed above anyway */
	}
}

const argv = process.argv.slice(2);
const cmd = argv.find((a) => !a.startsWith('-')) ?? 'start';
const portArg = argv.indexOf('--port');
const port = portArg >= 0 ? Number(argv[portArg + 1]) : DEFAULT_PORT;

switch (cmd) {
	case 'start': {
		try {
			const d = await start({ port });
			process.stdout.write(`agent-village en écoute\n\n  ${d.url}\n\n`);
			// The daemon works without a frontend build; the browser does not.
			// Saying so here beats a 503 the user has to go and read.
			if (!frontendBuilt()) {
				process.stdout.write(
					"⚠ interface non construite — lance « npm run build:ui », puis recharge la page.\n\n",
				);
			}
			process.stdout.write('Ctrl+C pour arrêter. Le jeton est dans ~/.agent-village/token\n');
			// Open the browser ourselves: the token exists to stop other local
			// processes driving the daemon, but making the user paste 64
			// characters was friction with no security value.
			if (!argv.includes('--no-open')) openBrowser(d.url);
		} catch (e) {
			process.stderr.write(`${e.message}\n`);
			process.exit(1);
		}
		break;
	}
	case 'status': {
		const s = status();
		process.stdout.write(
			s.running ? `en cours — pid ${s.pid}, port ${s.port}\n` : 'arrêté\n',
		);
		process.exit(s.running ? 0 : 1);
		break;
	}
	case 'url': {
		// The page loads without a token but the API refuses one, so a
		// tokenless URL yields a silent, empty village. This command exists so
		// recovering the real URL is never a treasure hunt.
		const s = status();
		let token = '';
		try {
			token = fs.readFileSync(path.join(HOME, 'token'), 'utf8').trim();
		} catch {
			process.stderr.write('aucun jeton — démarre le daemon une première fois\n');
			process.exit(1);
		}
		process.stdout.write(`http://127.0.0.1:${s.port ?? port}/?token=${token}\n`);
		if (!s.running) process.stderr.write('(le daemon n’est pas démarré)\n');
		break;
	}
	case 'stop': {
		const r = await stop();
		process.stdout.write(r.stopped ? `arrêté (pid ${r.pid})\n` : `${r.reason}\n`);
		break;
	}
	default:
		process.stderr.write(`commande inconnue: ${cmd}\n`);
		process.exit(1);
}
