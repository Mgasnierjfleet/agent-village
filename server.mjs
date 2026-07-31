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
import { start, stop, status, DEFAULT_PORT } from './src/daemon/daemon.mjs';
import { HOME } from './src/store/db.mjs';

const argv = process.argv.slice(2);
const cmd = argv.find((a) => !a.startsWith('-')) ?? 'start';
const portArg = argv.indexOf('--port');
const port = portArg >= 0 ? Number(argv[portArg + 1]) : DEFAULT_PORT;

switch (cmd) {
	case 'start': {
		try {
			const d = await start({ port });
			process.stdout.write(`agent-village en écoute\n\n  ${d.url}\n\n`);
			process.stdout.write('Ctrl+C pour arrêter. Le jeton est dans ~/.agent-village/token\n');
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
		const r = stop();
		process.stdout.write(r.stopped ? `arrêté (pid ${r.pid})\n` : `${r.reason}\n`);
		break;
	}
	default:
		process.stderr.write(`commande inconnue: ${cmd}\n`);
		process.exit(1);
}
