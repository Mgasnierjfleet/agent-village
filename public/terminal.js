/**
 * The real terminal (RFC §3.6).
 *
 * Clicking a character opens its actual session: full history, real keyboard.
 * This is the hard requirement from the PRD — answering a question, granting a
 * permission, or typing any command must be possible without leaving the app.
 *
 * xterm.js is served from disk, never a CDN: transcripts and repository
 * contents do not leave the machine, and neither does a request advertising
 * that this daemon exists.
 */
import { Terminal } from './vendor/xterm.mjs';
import { FitAddon } from './vendor/addon-fit.mjs';

const THEME = {
	background: '#0d1117',
	foreground: '#d7dee8',
	cursor: '#f5a524',
	selectionBackground: '#2a3a4d',
	black: '#0d1117',
	brightBlack: '#7d8798',
};

export function createTerminalPanel({ send, onClose }) {
	const el = document.createElement('div');
	el.className = 'term-panel';
	el.hidden = true;
	el.innerHTML = `
		<header>
			<span class="term-title"></span>
			<span class="term-live"></span>
			<button class="term-diff" type="button" title="ce que ce manager a changé">diff</button>
			<button class="term-dismiss" type="button" title="supprimer le workspace">congédier</button>
			<button class="term-stop" type="button" title="arrêter la session">stop</button>
			<button class="term-close" type="button" title="fermer (la session continue)">×</button>
		</header>
		<div class="term-host"></div>
		<pre class="term-diff-out" hidden></pre>
		<footer class="term-hint">
			La session continue quand tu fermes — ce panneau n’est qu’une fenêtre.
		</footer>`;
	document.body.append(el);

	const host = el.querySelector('.term-host');
	const title = el.querySelector('.term-title');
	const live = el.querySelector('.term-live');

	const term = new Terminal({
		fontSize: 12.5,
		fontFamily: 'Cascadia Mono, Consolas, ui-monospace, monospace',
		theme: THEME,
		cursorBlink: true,
		scrollback: 5000,
		convertEol: false,
	});
	const fit = new FitAddon();
	term.loadAddon(fit);
	term.open(host);

	let current = null;

	// Every keystroke goes straight to the PTY. One HTTP round trip per burst
	// over loopback is not something a human can perceive.
	term.onData((data) => {
		if (current) send({ type: 'pty:input', managerId: current, data });
	});

	const refit = () => {
		if (el.hidden) return;
		try {
			fit.fit();
			if (current) send({ type: 'pty:resize', managerId: current, cols: term.cols, rows: term.rows });
		} catch {
			/* the panel may be mid-layout */
		}
	};
	window.addEventListener('resize', refit);

	const diffOut = el.querySelector('.term-diff-out');

	el.querySelector('.term-diff').addEventListener('click', async () => {
		if (!current) return;
		if (!diffOut.hidden) {
			diffOut.hidden = true;
			return;
		}
		diffOut.hidden = false;
		diffOut.textContent = 'lecture du diff…';
		const r = await send({ type: 'manager:summary', managerId: current });
		if (!r.ok) {
			diffOut.textContent = r.error ?? 'diff indisponible';
			return;
		}
		diffOut.textContent = [
			`branche : ${r.branch}`,
			r.commits.length ? `\ncommits (${r.commits.length}) :\n  ${r.commits.join('\n  ')}` : '\naucun commit',
			r.stat ? `\n${r.stat}` : '\naucun fichier modifié',
			r.dirty ? `\n⚠ ${r.dirtyCount} fichier(s) non commités` : '',
		].join('\n');
	});

	// Dismissing is the only destructive action here, so the guard is explicit
	// and the confirmation carries the count of what would be lost.
	el.querySelector('.term-dismiss').addEventListener('click', async () => {
		if (!current) return;
		if (!confirm('Congédier ce manager ?\n\nSon workspace sera supprimé. La branche reste dans le dépôt.')) return;
		let r = await send({ type: 'manager:dismiss', managerId: current });
		if (r.needsConfirm) {
			const what =
				r.reason === 'dirty'
					? `${r.count} fichier(s) non commités`
					: `${r.count} commit(s) non fusionnés`;
			if (!confirm(`${what} seront définitivement perdus.\n\nConfirmer ?`)) return;
			r = await send({ type: 'manager:dismiss', managerId: current, force: true });
		}
		if (!r.ok) return alert(r.error ?? 'échec');
		panel.close();
	});

	el.querySelector('.term-close').addEventListener('click', () => panel.close());
	el.querySelector('.term-stop').addEventListener('click', () => {
		if (current && confirm('Arrêter cette session ?\n\nLe workspace et la branche sont conservés.')) {
			send({ type: 'manager:stop', managerId: current });
		}
	});

	const panel = {
		el,
		get managerId() {
			return current;
		},
		async open(manager) {
			current = manager.id;
			title.textContent = manager.mission ?? manager.title ?? manager.id;
			el.hidden = false;
			term.reset();

			const r = await send({ type: 'pty:attach', managerId: manager.id });
			// Replay the ring buffer in one go, so opening an hour later still
			// shows the history rather than an empty screen.
			if (r?.buffer) term.write(r.buffer);
			live.textContent = r?.live ? 'session vivante' : 'session terminée';
			live.className = `term-live${r?.live ? ' on' : ''}`;
			refit();
			term.focus();
		},
		/** Closing detaches. It never kills: the daemon owns the session. */
		close() {
			el.hidden = true;
			current = null;
			onClose?.();
		},
		write(managerId, chunk) {
			if (managerId === current) term.write(chunk);
		},
		isOpen: () => !el.hidden,
	};
	return panel;
}
