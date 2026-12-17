// Merges the static and browser passes into pages.csv, index.html and README data.
// Usage: node build.cjs

const fs = require('fs');
const path = require('path');

const OUT = path.resolve(__dirname, '..');
const DATA = `${OUT}/tools/browser`;

const staticData = JSON.parse(
	fs.readFileSync(`${OUT}/tools/static.json`, 'utf8')
);
const panelApps = JSON.parse(
	fs.readFileSync(`${OUT}/tools/panel-apps.json`, 'utf8')
);

const results = fs
	.readdirSync(DATA)
	.filter((f) => f.endsWith('.json') && !f.startsWith('_'))
	.map((f) => JSON.parse(fs.readFileSync(`${DATA}/${f}`, 'utf8')));

const areaOfPortlet = (portletId) => {
	const app = panelApps.find((a) => a.portletId === portletId);

	if (!app) {
		return 'other';
	}

	if (/SITE_ADMINISTRATION|site_administration/.test(app.category)) {
		return 'Site Admin';
	}

	if (/CONTROL_PANEL|control_panel/.test(app.category)) {
		return 'Control Panel';
	}

	return 'other';
};

// Static index.

const staticPaths = [
	...staticData.candidates.map((c) => ({
		app: c.app,
		commands: c.renderCommands,
		hasBack: c.hasBack,
		hasSubmit: c.hasSubmit,
		jsps: [c.jsp],
		module: c.module,
		portletIds: c.portletIds,
		signals: c.signals,
	})),
	...staticData.orphanCommands.map((c) => ({
		app: c.app,
		commands: c.names,
		hasBack: c.back,
		hasSubmit: false,
		jsps: c.jsps.filter((j) => !/error\.jsp$/.test(j)),
		module: c.module,
		portletIds: c.portletIds,
		signals: [
			'edit-like MVCRenderCommand name',
			...(c.back ? ['back-icon (Java)'] : []),
		],
	})),
];

const commandValues = (renderCommand) =>
	[
		...String(renderCommand).matchAll(
			/(?:mvcRenderCommandName|mvcPath)=([^ ;]+)/g
		),
	].map((m) => m[1]);

const matchStatic = (portletId, renderCommand) => {
	const values = commandValues(renderCommand);

	if (!values.length) {
		return [];
	}

	const hit = (s) =>
		values.some((v) => s.commands.includes(v) || s.jsps.includes(v));
	const withPortlet = staticPaths.filter(
		(s) => hit(s) && s.portletIds.includes(portletId)
	);

	if (withPortlet.length) {
		return withPortlet;
	}

	return staticPaths.filter(
		(s) => hit(s) && values.some((v) => s.commands.includes(v))
	);
};

// Browser rows.

const rows = [];
const seen = new Map();
const droppedShots = [];

for (const result of results) {
	for (const p of result.pages) {
		const primary = commandValues(p.renderCommand)[0] || p.renderCommand;
		const key = `${p.portletId}|${primary}|${p.type}|${p.pageName}`;

		if (seen.has(key)) {
			const first = seen.get(key);

			first.hows.add(p.how);
			(p.alsoReachedBy || []).forEach((h) => first.hows.add(h));
			droppedShots.push(p.screenshot);
			continue;
		}

		const matches = matchStatic(p.portletId, p.renderCommand);

		matches.forEach((s) => {
			s.matched = true;
		});

		const row = {
			app: p.app,
			area: p.analysis.isPageEditor
				? 'Page Editor'
				: p.area.startsWith('other')
					? p.area
					: p.area,
			classification: p.classification,
			evidence: p.evidence,
			foundBy: matches.length ? 'both' : 'browser',
			hows: new Set([p.how, ...(p.alsoReachedBy || [])]),
			pageName: p.pageName,
			portletId: p.portletId,
			renderCommand: [
				p.renderCommand,
				...new Set(matches.flatMap((s) => s.jsps)),
			]
				.filter(Boolean)
				.join(' ; '),
			screenshot: p.screenshot,
			type: p.type,
			url: p.url,
		};

		seen.set(key, row);
		rows.push(row);
	}
}

for (const shot of droppedShots) {
	if (!rows.some((r) => r.screenshot === shot)) {
		fs.rmSync(`${OUT}/${shot}`, {force: true});
	}
}

for (const row of rows) {
	const how = [...row.hows][0];

	if (
		row.classification === 'EDIT' &&
		/no Back in Control Menu/.test(row.evidence) &&
		/> tab "[^"]*"$/.test(how)
	) {
		row.classification = 'AMBIGUOUS';
		row.evidence +=
			'; a tab of the menu entry lands directly on a form with submit and no Back (settings-like screen)';
	}
}

// What the browser saw for static paths it did not classify as edit.

const browserVerdicts = [];

for (const result of results) {
	for (const n of result.notEdit) {
		browserVerdicts.push({
			...n,
			verdict: 'opened in the browser pass and classified NOT edit',
		});
	}
}

for (const verdict of browserVerdicts) {
	for (const s of matchStatic(verdict.portletId, verdict.renderCommand)) {
		s.browserNote =
			s.browserNote || `${verdict.verdict} (${verdict.evidence})`;
	}
}

const typeOf = (name) =>
	/import|export|move|copy|configure|select/i.test(name)
		? 'action'
		: /(^|[_/])(add|new|create)[_.]/i.test(name)
			? 'new'
			: 'edit';

const staticRows = [];
const staticSeen = new Set();

for (const s of staticPaths) {
	if (s.matched) {
		continue;
	}

	const name = s.commands[0] || s.jsps[0] || '';
	const key = `${s.module}|${name}|${s.jsps[0] || ''}`;

	if (staticSeen.has(key)) {
		continue;
	}

	staticSeen.add(key);

	staticRows.push({
		app: s.app,
		area:
			s.portletIds.map(areaOfPortlet).find((a) => a !== 'other') ||
			'other',
		classification: s.hasBack && s.hasSubmit ? 'EDIT' : 'AMBIGUOUS',
		evidence: `static signals: ${s.signals.join(', ') || 'edit-like file name'}${s.browserNote ? `; ${s.browserNote}` : '; not reached in the browser pass'}`,
		foundBy: 'static',
		hows: new Set(['not reached in the browser pass']),
		pageName: path.posix.basename(s.jsps[0] || name),
		portletId: s.portletIds.join(' ; '),
		renderCommand: [...s.commands, ...s.jsps].join(' ; '),
		screenshot: '',
		type: typeOf(name + ' ' + (s.jsps[0] || '')),
		url: '',
	});
}

const templateOf = (r) => {
	if (r.area === 'Page Editor') {
		return 'Page Editor (content page editor)';
	}

	const primary =
		commandValues(r.renderCommand)[0] ||
		String(r.renderCommand)
			.split(' ; ')[0]
			.replace(/\/\d+(?=\/|$)/g, '/{id}')
			.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '{uuid}');

	return `${r.portletId.replace(/^com_liferay_/, '')} · ${primary}`;
};

const rejectedRows = (
	fs.existsSync(`${OUT}/tools/rejected.json`)
		? JSON.parse(fs.readFileSync(`${OUT}/tools/rejected.json`, 'utf8'))
		: []
).map((r) => ({
	app: r.app,
	area: r.area,
	classification: 'REJECTED',
	evidence: r.evidence,
	foundBy: 'browser',
	hows: new Set([r.how]),
	landing: r.landing,
	pageName: r.pageName,
	portletId: r.portletId,
	renderCommand: r.renderCommand,
	screenshot: r.screenshot,
	type: r.landing ? 'list' : 'view',
	url: r.url,
}));

const templateSizes = new Map();

for (const r of [...rows, ...rejectedRows]) {
	r.template = templateOf(r);
	templateSizes.set(r.template, (templateSizes.get(r.template) || 0) + 1);
}

for (const r of [...rows, ...rejectedRows]) {
	r.templateSize = templateSizes.get(r.template);
}

const all = [...rows, ...staticRows];

// CSV.

const csvCell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
const header = [
	'app',
	'area',
	'page name',
	'type',
	'classification',
	'URL',
	'portlet ID',
	'render command or JSP',
	'how to reach it',
	'evidence',
	'found by',
	'screenshot file',
	'template',
	'pages with this template',
];
const toCells = (r) => [
	r.app,
	r.area,
	r.pageName,
	r.type,
	r.classification,
	r.url,
	r.portletId,
	r.renderCommand,
	[...r.hows].join(' || '),
	r.evidence,
	r.foundBy,
	r.screenshot,
	r.template || '',
	r.templateSize || '',
];

const order = (r) =>
	`${r.classification === 'AMBIGUOUS' ? 1 : 0}${r.foundBy === 'static' ? 1 : 0}${r.app.toLowerCase()}${r.type}${r.pageName}`;

all.sort((a, b) => order(a).localeCompare(order(b)));

fs.writeFileSync(
	`${OUT}/pages.csv`,
	'﻿' +
		[header, ...all.map(toCells)]
			.map((cells) => cells.map(csvCell).join(','))
			.join('\r\n') +
		'\r\n'
);

// HTML contact sheet.

const esc = (s) =>
	String(s ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');

const groupBy = (list, fn) => {
	const map = new Map();

	for (const item of list) {
		const key = fn(item);

		map.set(key, [...(map.get(key) || []), item]);
	}

	return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
};

const idOf = (r) => r.screenshot || `static:${r.app}|${r.renderCommand}`;

const reviewButtons =
	'<button data-decision="adopt" type="button">Adopt</button><button data-decision="skip" type="button">Don\'t adopt</button><button data-decision="unsure" type="button">Unsure</button>';

const card = (r) => {
	const cells = toCells(r);

	return `<article class="card ${r.classification.toLowerCase()}" data-review-id="${esc(idOf(r))}">
<a class="thumb" href="${esc(r.screenshot)}" target="_blank" title="Open in review mode (Ctrl+click for the full image)"><img alt="${esc(r.pageName)}" loading="lazy" src="${esc(r.screenshot)}"></a>
<h4>${esc(r.pageName)} <span class="tag">${esc(r.type)}</span> <span class="tag ${r.classification.toLowerCase()}">${esc(r.classification)}</span> <span class="tag by-${r.foundBy}">${esc(r.foundBy)}</span></h4>
<div class="review">${reviewButtons}<input aria-label="Note" class="review-note" placeholder="Note" type="text">${r.templateSize > 1 ? `<button class="apply-template" data-apply-template type="button" title="Copy this page's decision to every page that shares its template">Apply to all ${r.templateSize} with this template</button>` : ''}</div>
<dl>${header.map((h, i) => (cells[i] && !['app', 'page name', 'type', 'classification', 'found by', 'pages with this template'].includes(h) ? `<dt>${esc(h)}</dt><dd>${h === 'URL' ? `<a href="${esc(cells[i])}" target="_blank">Open in DXP</a>` : esc(cells[i]).replace(/ \|\| /g, '<br>')}</dd>` : '')).join('')}</dl>
</article>`;
};

const table = (list) =>
	`<table><thead><tr><th>Decision</th><th>App (module)</th><th>Area</th><th>Page</th><th>Type</th><th>Portlet ID</th><th>Render command or JSP</th><th>Evidence</th></tr></thead><tbody>${list
		.map(
			(r) =>
				`<tr data-review-id="${esc(idOf(r))}"><td class="review-cell"><select aria-label="Decision" class="review-select"><option value="">Pending</option><option value="adopt">Adopt</option><option value="skip">Don't adopt</option><option value="unsure">Unsure</option><option value="capture">Needs capture</option></select><input aria-label="Note" class="review-note" placeholder="Note" type="text"></td><td>${esc(r.app)}</td><td>${esc(r.area)}</td><td>${esc(r.pageName)}</td><td>${esc(r.type)}</td><td>${esc(r.portletId)}</td><td>${esc(r.renderCommand)}</td><td>${esc(r.evidence)}</td></tr>`
		)
		.join('')}</tbody></table>`;

const section = (list) =>
	groupBy(list, (r) => r.app)
		.map(([app, items]) => {
			const groups = groupBy(items, (r) => r.template);
			const singles = groups
				.filter(([, list]) => list.length === 1)
				.map(([, list]) => list[0]);
			const repeated = groups.filter(([, list]) => list.length > 1);

			return `<section class="app"><h3>${esc(app)} <small>${items.length}</small></h3>${singles.length ? `<div class="grid">${singles.map(card).join('')}</div>` : ''}${repeated
				.map(
					([template, list]) =>
						`<div class="template-group"><p class="template-title"><b>Same template, ${list.length} pages here${list[0].templateSize > list.length ? ` (${list[0].templateSize} in total)` : ''}</b> <code>${esc(template)}</code></p><div class="grid">${card(list[0])}</div><details><summary>Show the other ${list.length - 1}</summary><div class="grid">${list.slice(1).map(card).join('')}</div></details></div>`
				)
				.join('')}</section>`;
		})
		.join('\n');

const editBrowser = rows.filter((r) => r.classification === 'EDIT');
const ambBrowser = rows.filter((r) => r.classification === 'AMBIGUOUS');
const editStatic = staticRows.filter((r) => r.classification === 'EDIT');
const ambStatic = staticRows.filter((r) => r.classification === 'AMBIGUOUS');

const rejectedActions = rejectedRows.filter((r) => !r.landing);
const rejectedLandings = rejectedRows.filter((r) => r.landing);

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>LPD-118570 edit and action pages audit</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:root { color-scheme: light; --line: #d8dbe3; --muted: #5b6072; --edit: #1a7f4b; --amb: #a15c00; }
* { box-sizing: border-box; }
body { color: #1c1e2a; font: 14px/1.45 system-ui, "Segoe UI", sans-serif; margin: 0; padding: 24px 32px 64px; }
h1 { font-size: 24px; margin: 0 0 4px; }
h2 { border-bottom: 2px solid #1c1e2a; font-size: 20px; margin: 48px 0 8px; padding-bottom: 6px; }
h3 { font-size: 16px; margin: 28px 0 10px; }
h3 small { color: var(--muted); font-weight: 400; }
h4 { font-size: 14px; margin: 10px 12px 6px; }
p.lead, p.note { color: var(--muted); max-width: 900px; }
nav.toc a { margin-right: 16px; }
.stats { display: flex; flex-wrap: wrap; gap: 12px; margin: 16px 0; }
.stat { border: 1px solid var(--line); border-radius: 8px; min-width: 150px; padding: 10px 14px; }
.stat b { display: block; font-size: 22px; }
.grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); }
.card { border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.card.ambiguous { border-color: #e0b56b; }
.card.rejected { border-style: dashed; }
.tag.rejected { border-color: #6b6f80; color: #6b6f80; }
.template-group { background: #f7f8fb; border: 1px solid var(--line); border-radius: 10px; margin: 16px 0; padding: 4px 14px 10px; }
.template-group .card { background: #fff; }
.template-title code { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.apply-template { flex-basis: 100%; }
.card img { aspect-ratio: 1440 / 900; border-bottom: 1px solid var(--line); display: block; object-fit: cover; object-position: top; width: 100%; }
.tag { border: 1px solid var(--line); border-radius: 10px; font-size: 11px; font-weight: 600; padding: 1px 7px; text-transform: uppercase; white-space: nowrap; }
.tag.edit { border-color: var(--edit); color: var(--edit); }
.tag.ambiguous { border-color: var(--amb); color: var(--amb); }
.tag.by-browser { background: #fff4e0; }
.tag.by-both { background: #e7f5ec; }
dl { display: grid; font-size: 12px; gap: 2px 10px; grid-template-columns: max-content 1fr; margin: 0 12px 12px; }
dt { color: var(--muted); }
dd { margin: 0; overflow-wrap: anywhere; }
table { border-collapse: collapse; font-size: 12px; width: 100%; }
th, td { border: 1px solid var(--line); overflow-wrap: anywhere; padding: 4px 8px; text-align: left; vertical-align: top; }
th { background: #f3f4f8; }
details { margin: 12px 0; }
summary { cursor: pointer; font-weight: 600; }
${fs.readFileSync(`${OUT}/tools/review.css`, 'utf8')}
</style>
</head>
<body>
<h1>LPD-118570: edit and action pages audit</h1>
<p class="lead">Contact sheet of the pages where the Control Menu would show only Back and the title. Each thumbnail links to the full 1440x900 screenshot and lists its pages.csv row. Generated ${new Date().toISOString().slice(0, 10)} from a local DXP with LPD-88120 enabled. See README.md for method, limits and doubts.</p>
<div class="review-bar" role="region" aria-label="Review">
<span id="review-progress"></span>
<span class="review-tools">
<label>Show <select id="review-filter"><option value="all">All</option><option value="pending">Pending</option><option value="adopt">Adopt</option><option value="skip">Don't adopt</option><option value="unsure">Unsure</option><option value="capture">Needs capture</option></select></label>
<input aria-label="Search pages" id="review-search" placeholder="Search app, page, portlet..." type="search">
<button id="review-export" type="button">Export CSV</button>
<label class="file-button">Import CSV<input accept=".csv" hidden id="review-import" type="file"></label>
<button id="review-reset" type="button">Reset</button>
</span>
</div>
<p class="note">Review mode: mark each page as Adopt, Don't adopt or Unsure for the edit top bar pattern. Click a thumbnail to review one page at a time (keys: A adopt, N don't adopt, U unsure, arrows to move, Esc to close). Decisions are saved in this browser. Export CSV downloads every row with your decision and note.</p>
<nav class="toc"><a href="#edit">EDIT, seen in browser (${editBrowser.length})</a><a href="#rejected">Rejected by the crawler (${rejectedRows.length})</a><a href="#static">Static only, coverage gaps (${editStatic.length})</a><a href="#ambiguous">AMBIGUOUS (${ambBrowser.length} + ${ambStatic.length} static)</a></nav>
<div class="stats">
<div class="stat"><b>${editBrowser.length}</b>EDIT, with screenshot</div>
<div class="stat"><b>${ambBrowser.length}</b>AMBIGUOUS, with screenshot</div>
<div class="stat"><b>${rows.filter((r) => r.foundBy === 'both').length}</b>found by both passes</div>
<div class="stat"><b>${rows.filter((r) => r.foundBy === 'browser').length}</b>browser only</div>
<div class="stat"><b>${staticRows.length}</b>static only</div>
</div>

<h2 id="edit">EDIT pages seen in the browser</h2>
${section(editBrowser)}

<h2 id="rejected">Rejected by the crawler: check for false negatives</h2>
<p class="note">Pages the walk opened and classified as not edit because it found no submit button. They are not in pages.csv. Mark Adopt on any that should use the edit top bar; Export CSV includes them with classification REJECTED.</p>
<h3>Opened from a New, row or tab action <small>${rejectedActions.length}</small></h3>
${section(rejectedActions)}
<details class="rejected-landings"><summary>Menu entry landing pages, mostly plain lists (${rejectedLandings.length})</summary>
${section(rejectedLandings)}
</details>

<h2 id="static">Static only: candidate edit paths the browser pass did not confirm</h2>
<p class="note">These JSPs set the Back icon and have a submit signal in the source, but the walk did not open them (deeper than one click, empty data, feature not deployed, or opened and judged not edit; the evidence column says which). No screenshot.</p>
${groupBy(editStatic, (r) => r.app)
	.map(
		([app, items]) =>
			`<details class="static-group"><summary>${esc(app)} (${items.length})</summary>${table(items)}</details>`
	)
	.join('\n')}

<h2 id="ambiguous">AMBIGUOUS: not decided</h2>
<p class="note">Settings and configuration screens, read-only forms, chooser or upload steps of a flow, and forms the menu entry lands on directly. Listed for a human decision.</p>
${section(ambBrowser)}
<h3>AMBIGUOUS, static only <small>${ambStatic.length}</small></h3>
<p class="note">Edit-like JSP or render command names with a weaker signal (no Back in the same file, or no submit in the same file). Many are sections included by another page.</p>
${groupBy(ambStatic, (r) => r.app)
	.map(
		([app, items]) =>
			`<details class="static-group"><summary>${esc(app)} (${items.length})</summary>${table(items)}</details>`
	)
	.join('\n')}
<dialog id="review-lightbox">
<header><b id="lightbox-title"></b><span id="lightbox-position"></span><button id="lightbox-close" type="button" aria-label="Close">Close</button></header>
<img alt="" id="lightbox-image">
<footer>
<div class="lightbox-info"><div id="lightbox-meta"></div><div id="lightbox-how"></div><div id="lightbox-evidence"></div></div>
<div class="review"><button id="lightbox-prev" type="button">Previous</button>${reviewButtons}<input aria-label="Note" class="review-note" placeholder="Note" type="text"><button id="lightbox-next" type="button">Next</button></div>
</footer>
</dialog>
<script>
window.AUDIT_HEADER = ${JSON.stringify(header)};
window.AUDIT_PAGES = ${JSON.stringify([...all, ...rejectedRows].map((r) => ({cells: toCells(r).map(String), id: idOf(r), screenshot: r.screenshot}))).replace(/</g, '\\u003c')};
${fs.readFileSync(`${OUT}/tools/review.js`, 'utf8')}
</script>
</body>
</html>
`;

fs.writeFileSync(`${OUT}/index.html`, html);

// Summary for the README.

const summary = {
	counts: {
		ambiguousBrowser: ambBrowser.length,
		ambiguousStatic: ambStatic.length,
		both: rows.filter((r) => r.foundBy === 'both').length,
		browserOnly: rows.filter((r) => r.foundBy === 'browser').length,
		editBrowser: editBrowser.length,
		editStatic: editStatic.length,
		screenshots: fs
			.readdirSync(`${OUT}/screenshots`)
			.filter((f) => f.endsWith('.png')).length,
		staticOnly: staticRows.length,
	},
	emptyNoEdit: results
		.filter((r) => r.emptyList && !r.pages.some((p) => p.type === 'edit'))
		.map((r) => `${r.entry.area} > ${r.entry.label}`),
	entries: results.length,
	failures: results.flatMap((r) => r.failures),
	modals: results.flatMap((r) => r.modals.map((m) => m.how)),
	noBackEdit: rows
		.filter(
			(r) =>
				r.classification === 'EDIT' && /no Back today/.test(r.evidence)
		)
		.map((r) => `${r.app}: ${r.pageName}`),
	noPages: results
		.filter((r) => !r.pages.length)
		.map((r) => `${r.entry.area} > ${r.entry.label}`),
	testData: results.filter((r) => r.testData).map((r) => r.testData),
};

fs.writeFileSync(`${OUT}/tools/summary.json`, JSON.stringify(summary, null, 1));

// README.

const readJson = (file) =>
	fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
const earlier = [
	...((readJson(`${OUT}/tools/summary-run1.json`) || {}).testData || []),
	...(readJson(`${OUT}/tools/testdata-trials.json`) || []),
	...(readJson(`${OUT}/tools/cms-testdata.json`) || []),
];
const attempts = [...earlier, ...summary.testData].filter((t) => t.via);
const created = new Map();
const unverified = new Map();

for (const t of attempts) {
	if (t.ok) {
		created.set(t.entry, t);
	}
	else if (t.submit) {
		unverified.set(t.entry, t);
	}
}

for (const key of created.keys()) {
	unverified.delete(key);
}

const c = summary.counts;
const list = (items) =>
	items.length ? items.map((item) => `- ${item}`).join('\n') : '- None';
const modalsByEntry = groupBy(
	results.filter((r) => r.modals.length),
	(r) => `${r.entry.area} > ${r.entry.label}`
).map(
	([entry, rs]) =>
		`${entry}: ${[...new Set(rs.flatMap((r) => r.modals.map((m) => m.how.split(' > ').slice(-2).join(' > '))))].slice(0, 6).join('; ')}`
);
const noPages = results
	.filter(
		(r) =>
			!r.pages.length &&
			!results.some(
				(o) =>
					o.pages.length &&
					o.entry.area === r.entry.area &&
					o.entry.label === r.entry.label
			)
	)
	.map(
		(r) =>
			`${r.entry.area} > ${r.entry.label}: ${r.modals.length ? 'only modals or side panels' : r.landing && r.landing.rowCount === 0 ? 'empty list and no full-page New action' : 'list or view only, no page with a submit'}`
	);

const readme = `# LPD-118570: Edit and Action Pages Audit

Inventory of the DXP pages that count as edit or action pages, where the Control Menu will show only Back and the title. No product code was changed.

Generated on ${new Date().toISOString().slice(0, 10)} against a local DXP at ${require('./config.cjs').BASE} with the LPD-88120 feature flag on, Chromium at 1440x900.

## Files

- \`index.html\`: contact sheet. EDIT pages by app, then static-only gaps, then AMBIGUOUS at the end.
- Review mode in \`index.html\`: mark each page Adopt, Don't adopt or Unsure (static rows also have Needs capture), add notes, and use Export CSV to download every row with the decision, note and review time. Decisions are saved in the browser (localStorage); Import CSV restores an exported file.
- \`pages.csv\`: one row per page. The last two columns, \`template\` and \`pages with this template\`, group pages that share a portlet and render command, so one decision can cover a whole pattern. \`index.html\` groups them and has an "Apply to all" button.
- Rejected pages: \`index.html\` also shows the ${rejectedRows.length} pages the walk opened and classified as not edit (screenshots in \`screenshots/rejected/\`), to catch false negatives. They are not in \`pages.csv\`, but Export CSV includes them as REJECTED.
- \`pages.csv\` details: one row per page (${all.length} rows).
- \`screenshots/\`: ${c.screenshots} viewport screenshots, named \`<app>__<type>-<page>.png\`.
- \`tools/\`: the scripts and raw data. \`static-pass.mjs\` and \`panel-apps.mjs\` read the repo, \`crawl.cjs\` walks the browser, \`build.cjs\` writes the outputs.

## Counts

| Classification | Seen in browser (screenshot) | Static only (no screenshot) | Total |
| --- | --- | --- | --- |
| EDIT | ${c.editBrowser} | ${c.editStatic} | ${c.editBrowser + c.editStatic} |
| AMBIGUOUS | ${c.ambiguousBrowser} | ${c.ambiguousStatic} | ${c.ambiguousBrowser + c.ambiguousStatic} |

| Found by | Rows |
| --- | --- |
| both | ${c.both} |
| browser only | ${c.browserOnly} |
| static only | ${c.staticOnly} |

The browser pass walked ${summary.entries} menu entries: Control Panel, Site Administration of the default site, plus the Applications and Commerce menus (area "other").

## How Pages Were Classified

- EDIT: a full page with a visible submit (Save, Publish, Submit, Import, Continue and similar) and a Cancel or form fields. The submit footer is the key signal. Back is recorded as evidence but is not required.
- AMBIGUOUS: settings and configuration screens, forms a menu entry lands on directly with no Back, read-only forms, and steps of a creation or import flow that have Back but no submit of their own (template choosers, upload steps).
- Not edit (not in the CSV): lists, and view or detail pages with Back and no submit.
- Excluded: modals, side panels, dropdowns, and pop-up URLs with no Control Menu.
- Static-only rows are EDIT when the same JSP sets the Back icon and has a submit signal. Otherwise they are AMBIGUOUS. Nobody looked at these pages in the browser.

## Cross-Check

- "both": the browser URL carries an \`mvcRenderCommandName\` or \`mvcPath\` that matches a static candidate.
- "browser": no static match. Most are React or friendly-URL pages with no JSP name in the URL.
- "static": the walk never opened the path, or opened it and found no submit. The evidence column says which.

Static-only is large because the static pass counts every JSP section (screen navigation tabs, included forms), and because the walk is shallow.

## Pages It Could Not Reach

Entries with no edit or ambiguous page:

${list(noPages)}

New or row actions that open a modal or side panel (excluded by rule):

${list(modalsByEntry)}

Load failures:

${list(summary.failures.map((f) => `${f.how}: ${f.reason}`))}

Limits of the walk:

- Only the first row of each list, up to 8 New options, 5 row actions and 8 tabs per entry, and two levels of nested lists.
- Row actions that change data were never clicked (delete, deactivate, duplicate, copy, export, publish and similar).
- Settings apps were sampled: the first two categories of System Settings, Instance Settings and Site Settings only.
- Not walked: widgets placed on pages (Message Boards, Wiki, Calendar and others), and sites other than the default one.
- The Fragment editor, the page template editor and the display page template editor needed targeted steps (\`tools/crawl-targeted.cjs\`): the generic walk only saw a read-only default fragment and stopped at the name modals.
- Objects and Commerce needed targeted data: a draft custom object ("LPD118570 Audit"), a channel, an option and a simple product were created through their dialogs to capture their edit pages. The tabs inside those edit pages (object fields, layouts and views; product SKUs, media and options) were not opened one by one.
- Still missing in Commerce: Orders, Shipments, Returns, Payments and Subscriptions (no order can be created from the admin UI; they need a storefront checkout) and Inventory (the Add Inventory Item dialog offers no warehouse to pick).
- CMS (/web/cms) was walked with the --allow-no-control-menu option: its pages do not render the Control Menu at all. Lists show the CMS shell (sidebar toggle, logo, Global Menu, user portrait); editors show their own header with Back, title and the submit buttons. Decide whether LPD-118570 applies to them, since there is no Control Menu to strip. A space had to be created first. Not opened: Add Members (step 2 of Add Space), category and vocabulary edit (none exist), Tasks, the "File" structure option, and the tabs inside Space Settings.
- Personal menu: Notifications, Shared Content, My Submissions, My Workflow Tasks, Account Settings, My Connected Applications, My Organizations and My Subscriptions were walked. My Profile and My Dashboard are regular site pages, and My Sites is a modal, so they were skipped. Account Settings tabs are listed as AMBIGUOUS (settings screens with Save).
- Master page, page template and display page template editors are all captured. They use the same Page Editor as content pages.

## Test Data Created

Every item is named "LPD-118570 audit". Created only where a list was empty, or where New asks only for a name.

${list([...created.values()].map((t) => `${t.entry} (via ${t.via.split(' > ').slice(-2).join(' > ')}, ${t.submit})`))}

Submitted but not confirmed (the list stayed empty, so a validation error is likely, but check these lists for leftovers):

${list([...unverified.values()].map((t) => `${t.entry} (${t.submit})`))}

## Doubts

- EDIT pages with a submit footer but no Back today: ${summary.noBackEdit.join('; ') || 'none'}. These leave only through Save or Cancel.
- Is Back required for an edit page? I did not require it. If it is, move the pages above to AMBIGUOUS.
- Template choosers ("Select Template", "Select Master Page") and upload steps are full pages with Back and no submit. I listed them as AMBIGUOUS because they are a step of a creation flow.
- Edit pages with screen navigation or tabs (Edit User, Edit Role, Edit Account) are EDIT, but some of their tabs are lists with no submit. The evidence column flags "has tabs/screen navigation".
- Read-only forms (system object definitions) are AMBIGUOUS.
- "Configure" pages reached from a row action (page configuration) are typed "action" and classified by the same rule.
- The page name comes from the Control Menu title. Several Commerce edit pages show the app name there, not the entity name.
- Static EDIT rows may be dead code or behind feature flags that are off here. Only LPD-57283 and LPD-88120 are on.

## Environment Notes

- The portal was not running. I started Tomcat (\`catalina.bat run\`) and it is still running.
- The admin password on this database is not the default one from the task. Pass it with the DXP_PASSWORD environment variable (see tools/README.md).
- Playwright 1.63.0 from \`modules/node_modules\` was used. Its Chromium build was downloaded to the user Playwright cache.
- To rerun everything: \`node tools/run.cjs\`. See tools/README.md for the options.
`;

fs.writeFileSync(`${OUT}/README.md`, readme);

console.log(
	JSON.stringify(summary.counts),
	'entries',
	summary.entries,
	'failures',
	summary.failures.length,
	'modals',
	summary.modals.length
);
