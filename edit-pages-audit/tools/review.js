// Review mode for the LPD-118570 contact sheet. Decisions live in localStorage and export to CSV.

(() => {
	const KEY = 'lpd-118570-review-v1';
	const HEADER = window.AUDIT_HEADER;
	const PAGES = window.AUDIT_PAGES;
	const LABELS = {
		adopt: 'Adopt',
		capture: 'Needs capture',
		skip: "Don't adopt",
		unsure: 'Unsure',
	};
	const byId = new Map(PAGES.map((page) => [page.id, page]));
	const TEMPLATE = HEADER.indexOf('template');
	const byTemplate = new Map();

	for (const page of PAGES) {
		const template = page.cells[TEMPLATE];

		if (template) {
			byTemplate.set(template, [
				...(byTemplate.get(template) || []),
				page,
			]);
		}
	}

	let state = {};

	try {
		state = JSON.parse(localStorage.getItem(KEY) || '{}');
	}
	catch (error) {
		state = {};
	}

	const $ = (selector, root = document) => root.querySelector(selector);
	const $$ = (selector, root = document) => [
		...root.querySelectorAll(selector),
	];

	const filterSelect = $('#review-filter');
	const searchInput = $('#review-search');
	const progress = $('#review-progress');

	const persist = () => {
		try {
			localStorage.setItem(KEY, JSON.stringify(state));
		}
		catch (error) {
			progress.textContent =
				'Could not save to this browser. Export the CSV before closing.';
		}
	};

	const update = (id, changes) => {
		const next = {
			...(state[id] || {}),
			...changes,
			at: new Date().toISOString(),
		};

		if (!next.decision && !next.note) {
			delete state[id];
		}
		else {
			state[id] = next;
		}

		persist();
		render();
	};

	const setDecision = (id, decision) => {
		const current = (state[id] || {}).decision;

		update(id, {decision: current === decision ? '' : decision});
	};

	function render() {
		const filter = filterSelect.value;
		const query = searchInput.value.trim().toLowerCase();

		for (const element of $$('[data-review-id]')) {
			const id = element.dataset.reviewId;
			const entry = state[id] || {};
			const decision = entry.decision || '';

			element.dataset.decision = decision;

			for (const button of $$('button[data-decision]', element)) {
				button.setAttribute(
					'aria-pressed',
					String(button.dataset.decision === decision)
				);
			}

			const apply = $('button[data-apply-template]', element);

			if (apply) {
				const siblings =
					byTemplate.get(byId.get(id).cells[TEMPLATE]) || [];
				const matching = siblings.filter(
					(page) =>
						decision && (state[page.id] || {}).decision === decision
				).length;
				const done = !!decision && matching === siblings.length;

				apply.disabled = !decision;
				apply.setAttribute('aria-pressed', String(done));
				apply.textContent = !decision
					? `Choose a decision to apply it to all ${siblings.length} with this template`
					: done
						? `✓ All ${siblings.length} with this template: ${LABELS[decision]}`
						: `Apply "${LABELS[decision]}" to all ${siblings.length} with this template (${matching} so far)`;
			}

			const select = $('select.review-select', element);

			if (select) {
				select.value = decision;
			}

			const note = $('.review-note', element);

			if (note && document.activeElement !== note) {
				note.value = entry.note || '';
			}

			const matchesFilter =
				filter === 'all' ||
				(filter === 'pending' ? !decision : decision === filter);
			const matchesQuery =
				!query ||
				`${byId.get(id).cells.join(' ')} ${entry.note || ''}`
					.toLowerCase()
					.includes(query);

			element.hidden = !(matchesFilter && matchesQuery);
		}

		for (const group of $$(
			'.template-group, section.app, details.static-group, details.rejected-landings'
		)) {
			group.hidden = !$$('[data-review-id]', group).some(
				(element) => !element.hidden
			);
		}

		const count = (list, decision) =>
			list.filter((page) => (state[page.id] || {}).decision === decision)
				.length;
		const classification = HEADER.indexOf('classification');
		const rejected = PAGES.filter(
			(page) => page.cells[classification] === 'REJECTED'
		);
		const shots = PAGES.filter(
			(page) =>
				page.screenshot && page.cells[classification] !== 'REJECTED'
		);
		const statics = PAGES.filter((page) => !page.screenshot);
		const reviewed = (list) =>
			list.filter((page) => (state[page.id] || {}).decision).length;

		progress.innerHTML = `<b>${reviewed(shots)} of ${shots.length}</b> screenshots reviewed · Adopt ${count(PAGES, 'adopt')} · Don't adopt ${count(PAGES, 'skip')} · Unsure ${count(PAGES, 'unsure')} · Needs capture ${count(PAGES, 'capture')} · rejected reviewed ${reviewed(rejected)} of ${rejected.length} · static rows reviewed ${reviewed(statics)} of ${statics.length}`;

		if (lightbox.open) {
			renderLightbox();
		}
	}

	// Events on cards and rows.

	document.addEventListener('click', (event) => {
		const button = event.target.closest('button[data-decision]');

		if (button) {
			const holder = button.closest('[data-review-id]') || lightbox;

			setDecision(holder.dataset.reviewId, button.dataset.decision);

			return;
		}

		const apply = event.target.closest('button[data-apply-template]');

		if (apply) {
			const id = apply.closest('[data-review-id]').dataset.reviewId;
			const decision = (state[id] || {}).decision;
			const template = byId.get(id).cells[TEMPLATE];

			if (!decision) {
				alert(
					'Choose a decision on this page first. It is then copied to every page with the same template.'
				);

				return;
			}

			for (const page of byTemplate.get(template) || []) {
				if (page.id !== id) {
					state[page.id] = {
						...(state[page.id] || {}),
						at: new Date().toISOString(),
						decision,
					};
				}
			}

			const group = apply.closest('.template-group');

			if (group) {
				for (const details of $$('details', group)) {
					details.open = true;
				}
			}

			persist();
			render();

			return;
		}

		const thumb = event.target.closest('a.thumb');

		if (thumb && !event.ctrlKey && !event.metaKey) {
			event.preventDefault();
			openLightbox(thumb.closest('[data-review-id]').dataset.reviewId);
		}
	});

	document.addEventListener('change', (event) => {
		if (event.target.matches('select.review-select')) {
			update(event.target.closest('[data-review-id]').dataset.reviewId, {
				decision: event.target.value,
			});
		}
		else if (event.target.matches('.review-note')) {
			const holder = event.target.closest('[data-review-id]') || lightbox;

			update(holder.dataset.reviewId, {note: event.target.value.trim()});
		}
	});

	filterSelect.addEventListener('change', render);
	searchInput.addEventListener('input', render);

	// Lightbox: one screenshot at a time, with keyboard shortcuts.

	const lightbox = $('#review-lightbox');

	const visibleCards = () =>
		$$('article[data-review-id]').filter((card) => !card.hidden);

	function renderLightbox() {
		const id = lightbox.dataset.reviewId;
		const page = byId.get(id);
		const entry = state[id] || {};
		const cell = (name) => page.cells[HEADER.indexOf(name)];
		const cards = visibleCards().map((card) => card.dataset.reviewId);

		$('#lightbox-image').src = page.screenshot;
		$('#lightbox-image').alt = cell('page name');
		$('#lightbox-title').textContent =
			`${cell('app')}: ${cell('page name')}`;
		$('#lightbox-position').textContent = cards.includes(id)
			? `${cards.indexOf(id) + 1} of ${cards.length}`
			: '';
		$('#lightbox-meta').textContent =
			`${cell('type')} · ${cell('classification')} · ${cell('area')} · found by ${cell('found by')}`;
		$('#lightbox-how').textContent =
			cell('how to reach it').split(' || ')[0];
		$('#lightbox-evidence').textContent = cell('evidence');

		for (const button of $$('button[data-decision]', lightbox)) {
			button.setAttribute(
				'aria-pressed',
				String(button.dataset.decision === (entry.decision || ''))
			);
		}

		const note = $('.review-note', lightbox);

		if (document.activeElement !== note) {
			note.value = entry.note || '';
		}
	}

	function openLightbox(id) {
		lightbox.dataset.reviewId = id;
		renderLightbox();

		if (!lightbox.open) {
			lightbox.showModal();
		}
	}

	const step = (delta) => {
		const cards = visibleCards().map((card) => card.dataset.reviewId);

		if (!cards.length) {
			lightbox.close();

			return;
		}

		const index = cards.indexOf(lightbox.dataset.reviewId);
		const next = Math.min(
			cards.length - 1,
			Math.max(0, (index < 0 ? 0 : index) + delta)
		);

		openLightbox(cards[next]);
	};

	$('#lightbox-prev').addEventListener('click', () => step(-1));
	$('#lightbox-next').addEventListener('click', () => step(1));
	$('#lightbox-close').addEventListener('click', () => lightbox.close());

	lightbox.addEventListener('keydown', (event) => {
		if (event.target.matches('input, textarea')) {
			return;
		}

		const decision = {a: 'adopt', n: 'skip', u: 'unsure'}[
			event.key.toLowerCase()
		];

		if (decision) {
			const cards = visibleCards().map((card) => card.dataset.reviewId);
			const index = cards.indexOf(lightbox.dataset.reviewId);
			const following = cards[index + 1] || cards[index - 1];

			if (
				(state[lightbox.dataset.reviewId] || {}).decision !== decision
			) {
				setDecision(lightbox.dataset.reviewId, decision);
			}

			if (following && cards[index + 1]) {
				openLightbox(cards[index + 1]);
			}

			event.preventDefault();
		}
		else if (event.key === 'ArrowRight') {
			step(1);
		}
		else if (event.key === 'ArrowLeft') {
			step(-1);
		}
	});

	// CSV export and import.

	const csvCell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;

	$('#review-export').addEventListener('click', () => {
		const lines = [[...HEADER, 'decision', 'note', 'reviewed at']];

		for (const page of PAGES) {
			const entry = state[page.id] || {};

			lines.push([
				...page.cells,
				LABELS[entry.decision] || '',
				entry.note || '',
				entry.decision || entry.note ? entry.at || '' : '',
			]);
		}

		const blob = new Blob(
			[
				'﻿' +
					lines
						.map((cells) => cells.map(csvCell).join(','))
						.join('\r\n') +
					'\r\n',
			],
			{type: 'text/csv;charset=utf-8'}
		);
		const link = document.createElement('a');

		link.href = URL.createObjectURL(blob);
		link.download = `lpd-118570-decisions-${new Date().toISOString().slice(0, 10)}.csv`;
		link.click();
		URL.revokeObjectURL(link.href);
	});

	const parseCsv = (text) => {
		const rows = [];
		let row = [];
		let cell = '';
		let quoted = false;

		for (let i = 0; i < text.length; i++) {
			const char = text[i];

			if (quoted) {
				if (char === '"' && text[i + 1] === '"') {
					cell += '"';
					i++;
				}
				else if (char === '"') {
					quoted = false;
				}
				else {
					cell += char;
				}
			}
			else if (char === '"') {
				quoted = true;
			}
			else if (char === ',') {
				row.push(cell);
				cell = '';
			}
			else if (char === '\n') {
				row.push(cell);
				rows.push(row);
				row = [];
				cell = '';
			}
			else if (char !== '\r') {
				cell += char;
			}
		}

		if (cell || row.length) {
			row.push(cell);
			rows.push(row);
		}

		return rows;
	};

	$('#review-import').addEventListener('change', async (event) => {
		const file = event.target.files[0];

		if (!file) {
			return;
		}

		const rows = parseCsv((await file.text()).replace(/^﻿/, ''));
		const header = rows[0] || [];
		const column = (name) => header.indexOf(name);
		const reverse = Object.fromEntries(
			Object.entries(LABELS).map(([key, label]) => [label, key])
		);
		let imported = 0;

		if (column('decision') < 0) {
			alert(
				'This file has no "decision" column. Import a CSV exported from this page.'
			);
		}
		else {
			for (const row of rows.slice(1)) {
				const id =
					row[column('screenshot file')] ||
					`static:${row[column('app')]}|${row[column('render command or JSP')]}`;
				const decision = reverse[row[column('decision')]] || '';
				const note = row[column('note')] || '';

				if (byId.has(id) && (decision || note)) {
					state[id] = {
						at:
							row[column('reviewed at')] ||
							new Date().toISOString(),
						decision,
						note,
					};
					imported++;
				}
			}

			persist();
			render();
			alert(`Imported ${imported} decisions.`);
		}

		event.target.value = '';
	});

	$('#review-reset').addEventListener('click', () => {
		if (
			confirm(
				'Clear every decision and note saved in this browser? Export the CSV first if you want to keep them.'
			)
		) {
			state = {};
			persist();
			render();
		}
	});

	render();
})();
