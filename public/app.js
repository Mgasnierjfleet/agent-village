/**
 * Render loop.
 *
 * Reconciliation is by id and elements are reused, never rebuilt: recreating
 * the DOM would restart every CSS animation on every tick, so a working agent
 * would stutter once a second instead of moving (RFC §3.10).
 */
import { createCharacter, updateCharacter } from './character.js';
import { createTerminalPanel } from './terminal.js';

/**
 * Token handling.
 *
 * The page itself is served without a token — it has to be, since the browser
 * navigates to it before it can prove anything. Only the API is guarded. That
 * asymmetry made opening the URL without `?token=` produce a fully rendered
 * interface that silently did nothing: empty village, no error, 401 on the
 * first click.
 *
 * So the token is remembered for the tab, stripped from the address bar once
 * stored (it has no business sitting in history or in a screenshot), and its
 * absence is reported loudly rather than left to look like an empty village.
 */
const urlToken = new URLSearchParams(location.search).get('token');
if (urlToken) {
	sessionStorage.setItem('av-token', urlToken);
	history.replaceState(null, '', location.pathname);
}
const TOKEN = urlToken ?? sessionStorage.getItem('av-token') ?? '';

const village = document.getElementById('village');
const countsEl = document.getElementById('counts');
const linkEl = document.getElementById('link');
const notifyBtn = document.getElementById('notify');

/** id → element, for every level of the tree. */
const societies = new Map();
const teams = new Map();
const chars = new Map();

// ------------------------------------------------------------------ notifications

if ('Notification' in window && Notification.permission === 'default') {
	notifyBtn.hidden = false;
	notifyBtn.addEventListener('click', async () => {
		await Notification.requestPermission();
		notifyBtn.hidden = Notification.permission !== 'default';
	});
}

function notify(alert) {
	const title = `${alert.agent} attend une réponse`;
	const body = `${alert.society} — ${alert.blocker.label}`;
	if ('Notification' in window && Notification.permission === 'granted') {
		try {
			new Notification(title, { body, tag: alert.blocker.hash, renotify: false });
		} catch {
			/* some platforms refuse without a service worker */
		}
	}
	beep(alert.blocker.kind);
}

/** Two tones, so a permission and a question are distinguishable by ear. */
let audio;
function beep(kind) {
	try {
		audio ??= new (window.AudioContext ?? window.webkitAudioContext)();
		if (audio.state === 'suspended') audio.resume();
		const t = audio.currentTime;
		const osc = audio.createOscillator();
		const gain = audio.createGain();
		osc.type = 'sine';
		osc.frequency.setValueAtTime(kind === 'permission' ? 520 : 780, t);
		osc.frequency.setValueAtTime(kind === 'permission' ? 390 : 980, t + 0.11);
		gain.gain.setValueAtTime(0.0001, t);
		gain.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
		gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
		osc.connect(gain).connect(audio.destination);
		osc.start(t);
		osc.stop(t + 0.34);
	} catch {
		/* audio is a nicety, never a failure */
	}
}

// ------------------------------------------------------------------------ render

function renderCounts(c) {
	const spec = [
		['au travail', c.working, false],
		['bloqués', c.blocked, true],
		['terminés', c.done, false],
		['inactifs', c.idle, false],
		['total', c.total, false],
	];
	for (const [label, n, alarm] of spec) {
		const id = `count-${label}`;
		let el = countsEl.querySelector(`[data-k="${id}"]`);
		if (!el) {
			el = document.createElement('span');
			el.dataset.k = id;
			el.className = 'pill';
			el.innerHTML = `<b></b><span></span>`;
			countsEl.append(el);
		}
		el.querySelector('b').textContent = n ?? 0;
		el.querySelector('span').textContent = label;
		el.classList.toggle('alarm', Boolean(alarm && n));
		el.hidden = !n && label !== 'total';
	}
}

function ensureSociety(s) {
	let el = societies.get(s.id);
	if (!el) {
		el = document.createElement('section');
		el.className = 'society';
		el.innerHTML = `
			<header>
				<h2></h2>
				<span class="ro" hidden>lecture seule</span>
				<span class="meta"></span>
				<button class="soc-hire" type="button" title="embaucher un manager" hidden>+ manager</button>
				<button class="soc-remove" type="button" title="retirer du village" hidden>×</button>
			</header>
			<form class="hire" hidden>
				<input type="text" autocomplete="off" placeholder="Quelle mission ?" />
				<button type="submit">Embaucher</button>
			</form>
			<div class="teams"></div>`;
		el._h2 = el.querySelector('h2');
		el._ro = el.querySelector('.ro');
		el._meta = el.querySelector('.meta');
		el._rm = el.querySelector('.soc-remove');
		el._hireBtn = el.querySelector('.soc-hire');
		el._hireForm = el.querySelector('.hire');
		el._teams = el.querySelector('.teams');

		el._hireBtn.addEventListener('click', () => {
			el._hireForm.hidden = !el._hireForm.hidden;
			if (!el._hireForm.hidden) el._hireForm.querySelector('input').focus();
		});
		el._hireForm.addEventListener('submit', async (e) => {
			e.preventDefault();
			const input = el._hireForm.querySelector('input');
			const mission = input.value.trim();
			if (!mission) return;
			const btn = el._hireForm.querySelector('button');
			btn.disabled = true;
			btn.textContent = 'préparation…';
			const r = await send({ type: 'manager:hire', societyId: el.dataset.sid, mission });
			btn.disabled = false;
			btn.textContent = 'Embaucher';
			if (r.ok) {
				input.value = '';
				el._hireForm.hidden = true;
			} else {
				btn.textContent = 'Embaucher';
				alert(r.error ?? 'échec de l’embauche');
			}
		});
		societies.set(s.id, el);
	}
	el.dataset.sid = s.id;
	el._rm.hidden = !s.managed;
	el._rm.dataset.id = s.id;
	el._hireBtn.hidden = !s.managed;
	if (el._h2.textContent !== s.name) el._h2.textContent = s.name;
	el._ro.hidden = s.managed;
	const meta = [s.defaultBranch, `${s.managers.length} manager${s.managers.length > 1 ? 's' : ''}`]
		.filter(Boolean)
		.join(' · ');
	if (el._meta.textContent !== meta) el._meta.textContent = meta;
	el.classList.toggle(
		'has-blocked',
		s.managers.some((m) => m.blocker || m.subagents.some((a) => a.blocker)),
	);
	return el;
}

function ensureTeam(m) {
	let el = teams.get(m.id);
	if (!el) {
		el = document.createElement('div');
		el.className = 'team';
		el.innerHTML = `<div class="team-mgr"></div><div class="team-subs"></div>`;
		el._mgr = el.querySelector('.team-mgr');
		el._subs = el.querySelector('.team-subs');
		teams.set(m.id, el);
	}
	return el;
}

function ensureChar(key, host, big) {
	let el = chars.get(key);
	if (!el) {
		el = createCharacter({ big });
		chars.set(key, el);
	}
	if (el.parentElement !== host) host.append(el);
	return el;
}

function render(world) {
	lastWorld = world;
	renderCounts(world.counts ?? {});

	const liveSoc = new Set();
	const liveTeam = new Set();
	const liveChar = new Set();

	if (!world.societies?.length) {
		village.replaceChildren(document.getElementById('tpl-empty').content.cloneNode(true));
		societies.clear();
		teams.clear();
		chars.clear();
		return;
	}
	village.querySelector('.empty')?.remove();

	world.societies.forEach((s, si) => {
		liveSoc.add(s.id);
		const sEl = ensureSociety(s);
		if (village.children[si] !== sEl) village.insertBefore(sEl, village.children[si] ?? null);

		s.managers.forEach((m, mi) => {
			liveTeam.add(m.id);
			const tEl = ensureTeam(m);
			if (sEl._teams.children[mi] !== tEl) {
				sEl._teams.insertBefore(tEl, sEl._teams.children[mi] ?? null);
			}

			const mKey = `m:${m.id}`;
			liveChar.add(mKey);
			const mgrEl = ensureChar(mKey, tEl._mgr, true);
			mgrEl.dataset.manager = m.id;
			mgrEl.classList.toggle('clickable', Boolean(m.driveable));
			updateCharacter(mgrEl, {
				...m,
				name: m.title ?? m.mission ?? m.sessionId.slice(0, 8),
			});

			m.subagents.forEach((a) => {
				const aKey = `a:${m.id}:${a.id}`;
				liveChar.add(aKey);
				updateCharacter(ensureChar(aKey, tEl._subs, false), a);
			});
		});
	});

	for (const [k, el] of chars) if (!liveChar.has(k)) (el.remove(), chars.delete(k));
	for (const [k, el] of teams) if (!liveTeam.has(k)) (el.remove(), teams.delete(k));
	for (const [k, el] of societies) if (!liveSoc.has(k)) (el.remove(), societies.delete(k));
}

// ------------------------------------------------------------------ commands

/** Every action goes through here, so the token is attached in one place. */
async function send(message) {
	const res = await fetch(`/api/send?token=${encodeURIComponent(TOKEN)}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(message),
	});
	if (res.status === 401 || res.status === 403) {
		// "HTTP 401" tells the user nothing they can act on.
		showAuthBanner();
		return { ok: false, error: 'jeton invalide — rouvre la page via « node server.mjs url »' };
	}
	if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
	return res.json();
}

const addToggle = document.getElementById('add-toggle');
const addForm = document.getElementById('add-form');
const addInput = document.getElementById('add-input');
const addMsg = document.getElementById('add-msg');

addToggle.addEventListener('click', () => {
	addForm.hidden = !addForm.hidden;
	if (!addForm.hidden) addInput.focus();
});

addForm.addEventListener('submit', async (e) => {
	e.preventDefault();
	const target = addInput.value.trim();
	if (!target) return;
	const submit = addForm.querySelector('button');
	submit.disabled = true;
	// A clone can take minutes; say so rather than looking frozen.
	addMsg.className = 'busy';
	addMsg.textContent = target.includes('://') ? 'clonage en cours…' : 'lecture du dépôt…';

	const r = await send({ type: 'society:add', target });
	submit.disabled = false;
	if (r.ok) {
		addMsg.className = 'ok';
		addMsg.textContent = r.cloned ? `cloné : ${r.name}` : `ajouté : ${r.name}`;
		addInput.value = '';
		setTimeout(() => {
			addForm.hidden = true;
			addMsg.textContent = '';
		}, 1600);
	} else {
		addMsg.className = 'err';
		addMsg.textContent = r.error ?? 'échec';
	}
});

const terminal = createTerminalPanel({ send });

/** Latest world, so a click can find the manager it refers to. */
let lastWorld = { societies: [] };
const findManager = (id) => {
	for (const s of lastWorld.societies) for (const m of s.managers) if (m.id === id) return m;
	return null;
};

village.addEventListener('click', async (e) => {
	const rm = e.target.closest('.soc-remove');
	if (rm) {
		if (!confirm('Retirer cette société du village ?\n\nLe dépôt reste sur le disque.')) return;
		await send({ type: 'society:remove', id: rm.dataset.id });
		return;
	}

	// Clicking a manager opens its real terminal. Only managers the daemon
	// started have one: it owns no session it did not spawn.
	const chr = e.target.closest('.chr[data-manager]');
	if (!chr) return;
	const m = findManager(chr.dataset.manager);
	if (!m) return;

	// An orphan has no terminal to open: its process died with a previous
	// daemon. But its worktree, branch and transcript survived, so `--resume`
	// picks the conversation up where it stopped.
	if (m.state === 'orphan') {
		if (!confirm(`Réveiller « ${m.mission ?? m.title ?? m.id} » ?\n\nLa session reprend où elle s’était arrêtée.`))
			return;
		const r = await send({ type: 'manager:wake', managerId: m.id });
		if (!r.ok) alert(r.error ?? 'réveil impossible');
		return;
	}

	if (!m.driveable) {
		addMsg.className = 'err';
		addMsg.textContent = 'session externe : lisible, mais non pilotable depuis l’app';
		addForm.hidden = false;
		setTimeout(() => (addMsg.textContent = ''), 3000);
		return;
	}
	terminal.open(m);
});

// ------------------------------------------------------------------------ stream

/**
 * Check credentials before opening the stream.
 *
 * EventSource does not expose the HTTP status: a 401 surfaces as a generic
 * `error` and it retries forever, which is indistinguishable from a daemon
 * that is merely down. One plain fetch first tells us which it is.
 */
async function checkAuth() {
	try {
		const r = await fetch(`/api/world?token=${encodeURIComponent(TOKEN)}`);
		if (r.status === 401 || r.status === 403) return false;
		return true;
	} catch {
		return true; // daemon unreachable is a different problem; let the stream report it
	}
}

function showAuthBanner() {
	linkEl.textContent = 'non authentifié';
	linkEl.className = '';
	const box = document.createElement('div');
	box.className = 'authwall';
	box.innerHTML = `
		<h2>Jeton manquant ou invalide</h2>
		<p>
			Cette page se charge sans jeton, mais l’API le refuse — d’où un village
			vide et des actions sans effet.
		</p>
		<p>Récupère l’URL complète :</p>
		<pre>node server.mjs url</pre>
		<p class="dim">Le jeton est aussi lisible dans <code>~/.agent-village/token</code>.</p>`;
	village.replaceChildren(box);
	document.getElementById('add-toggle').disabled = true;
}

function connect() {
	const es = new EventSource(`/api/stream?token=${encodeURIComponent(TOKEN)}`);
	es.addEventListener('open', () => {
		linkEl.textContent = 'en ligne';
		linkEl.className = 'on';
	});
	es.addEventListener('world', (e) => {
		try {
			render(JSON.parse(e.data));
		} catch {
			/* a malformed frame must not stop the loop */
		}
	});
	es.addEventListener('pty', (e) => {
		try {
			const { managerId, chunk } = JSON.parse(e.data);
			terminal.write(managerId, chunk);
		} catch {
			/* a malformed frame must not stop the stream */
		}
	});
	es.addEventListener('alert', (e) => {
		try {
			notify(JSON.parse(e.data));
		} catch {
			/* ignore */
		}
	});
	es.addEventListener('backlog', (e) => {
		// What piled up while no page was open. One summary, not a burst of
		// stale notifications.
		try {
			const waiting = JSON.parse(e.data);
			if (!waiting.length) return;
			const who = waiting.slice(0, 3).map((w) => w.agent).join(', ');
			addMsg.className = 'err';
			addMsg.textContent =
				waiting.length === 1
					? `${who} t’attend`
					: `${waiting.length} agents t’attendent — ${who}${waiting.length > 3 ? '…' : ''}`;
			addForm.hidden = false;
			beep(waiting[0]?.blocker?.kind ?? 'question');
		} catch {
			/* ignore */
		}
	});
	es.addEventListener('error', () => {
		linkEl.textContent = 'reconnexion…';
		linkEl.className = '';
		// EventSource reconnects on its own; nothing to do but say so.
	});
}

checkAuth().then((ok) => (ok ? connect() : showAuthBanner()));
