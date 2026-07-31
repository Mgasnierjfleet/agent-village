/**
 * The character.
 *
 * State is encoded by movement, not by text: you must be able to read the
 * fleet from across the desk without reading a word (RFC §3.10).
 *
 * One component for managers and subagents alike — the difference is a size
 * variant, because a manager is not a different kind of thing, just a bigger
 * one with a team around it.
 */

const PALETTE = {
	blue: '#5b9dff',
	green: '#4ec98a',
	orange: '#f5a524',
	purple: '#a78bfa',
	pink: '#f472b6',
	cyan: '#3fc9d4',
	red: '#f4685f',
	yellow: '#e6c34a',
};

export const colorHex = (name) => PALETTE[name] ?? PALETTE.blue;

/**
 * Build the SVG once. Subsequent updates only touch classes and text, never
 * the markup — rebuilding would restart every CSS animation on every tick.
 */
export function createCharacter({ big = false } = {}) {
	const el = document.createElement('div');
	el.className = `chr${big ? ' chr-big' : ''}`;
	el.innerHTML = `
		<div class="chr-stage">
			<div class="bubble" aria-hidden="true"><span class="bubble-txt"></span></div>
			<svg class="body" viewBox="0 0 64 72" role="img">
				<ellipse class="shadow" cx="32" cy="67" rx="15" ry="3.5"/>
				<g class="rig">
					<g class="arm arm-l"><rect x="11" y="35" width="7" height="18" rx="3.5"/></g>
					<g class="arm arm-r"><rect x="46" y="35" width="7" height="18" rx="3.5"/></g>
					<rect class="torso" x="18" y="32" width="28" height="30" rx="11"/>
					<g class="head">
						<circle class="skull" cx="32" cy="18" r="14"/>
						<circle class="eye eye-l" cx="26.5" cy="17" r="2.4"/>
						<circle class="eye eye-r" cx="37.5" cy="17" r="2.4"/>
						<path class="mouth" d="M27 24.5 q5 3.5 10 0" fill="none" stroke-width="1.8"
						      stroke-linecap="round"/>
					</g>
				</g>
			</svg>
			<span class="zzz" aria-hidden="true">z</span>
		</div>
		<span class="chr-name"></span>
		<span class="chr-action"></span>
	`;
	el._parts = {
		bubble: el.querySelector('.bubble'),
		bubbleTxt: el.querySelector('.bubble-txt'),
		name: el.querySelector('.chr-name'),
		action: el.querySelector('.chr-action'),
	};
	return el;
}

/** Update in place. Only ever writes what changed, so animations survive. */
export function updateCharacter(el, agent) {
	const p = el._parts;
	const state = agent.state ?? 'idle';

	if (el.dataset.state !== state) {
		el.dataset.state = state;
		el.className = `chr${el.classList.contains('chr-big') ? ' chr-big' : ''} is-${state}`;
	}
	const hex = colorHex(agent.color);
	if (el.dataset.color !== hex) {
		el.dataset.color = hex;
		el.style.setProperty('--c', hex);
	}

	const name = agent.name ?? agent.title ?? agent.sessionId?.slice(0, 8) ?? '?';
	if (p.name.textContent !== name) p.name.textContent = name;

	const action = agent.blocker?.label ?? agent.action ?? '';
	if (p.action.textContent !== action) p.action.textContent = action;
	p.action.title = action;

	const bubble = agent.blocker ? (agent.blocker.kind === 'permission' ? '!' : '?') : '';
	if (p.bubbleTxt.textContent !== bubble) p.bubbleTxt.textContent = bubble;
	p.bubble.hidden = !bubble;

	el.title = [
		name,
		agent.agentType ? `type : ${agent.agentType}` : null,
		agent.model ? `modèle : ${agent.model}` : null,
		agent.description || null,
		action ? `— ${action}` : null,
	]
		.filter(Boolean)
		.join('\n');
	return el;
}
