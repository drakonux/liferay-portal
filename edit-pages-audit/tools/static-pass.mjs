// Static pass for LPD-118570: find candidate edit/action render paths.
// Read-only over the repo. Usage: node static-pass.mjs <repo-root> <out.json>

import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repo = process.argv[2];
const out = process.argv[3];

const ls = (...globs) =>
	execFileSync('git', ['ls-files', '--', ...globs], {
		cwd: repo,
		maxBuffer: 1 << 28,
	})
		.toString()
		.split('\n')
		.filter(Boolean);

const read = (file) => {
	try {
		return fs.readFileSync(path.join(repo, file), 'utf8');
	}
	catch {
		return '';
	}
};

const moduleOf = (file) => {
	const i = file.indexOf('/src/');

	return i > 0 ? file.slice(0, i) : path.dirname(file);
};

const jsps = ls('modules/*.jsp', 'modules/*.jspf', 'portal-web/*.jsp').filter(
	(file) => !file.includes('/node_modules/') && !file.includes('/test/')
);
const javas = ls(
	'modules/*MVCRenderCommand.java',
	'modules/*Portlet.java',
	'modules/*PortletKeys.java',
	'modules/*DisplayContext.java'
).filter((file) => !file.includes('/test'));

const byModule = new Map();

const mod = (name) => {
	if (!byModule.has(name)) {
		byModule.set(name, {
			backInJava: [],
			portletIds: new Set(),
			renderCommands: [],
		});
	}

	return byModule.get(name);
};

const constants = new Map();

for (const file of javas) {
	if (!file.endsWith('PortletKeys.java')) {
		continue;
	}

	const cls = path.basename(file, '.java');

	for (const m of read(file).matchAll(
		/String\s+(\w+)\s*=\s*((?:"[^"]*"\s*\+?\s*)+);/g
	)) {
		constants.set(
			`${cls}.${m[1]}`,
			[...m[2].matchAll(/"([^"]*)"/g)].map((x) => x[1]).join('')
		);
	}
}

const resolve = (expr) => {
	expr = expr.trim();

	const literal = expr.match(/^"([^"]*)"$/);

	if (literal) {
		return literal[1];
	}

	return constants.get(expr) ?? expr;
};

for (const file of javas) {
	const text = read(file);
	const m = mod(moduleOf(file));

	if (file.endsWith('MVCRenderCommand.java')) {
		const names = [...text.matchAll(/"mvc\.command\.name=([^"]*)"/g)].map(
			(x) => x[1]
		);
		const portlets = [
			...text.matchAll(
				/"(?:javax|jakarta)\.portlet\.name="\s*\+\s*([\w.]+)/g
			),
		].map((x) => resolve(x[1]));
		const targets = [...text.matchAll(/"(\/[\w\-/.]+\.jsp)"/g)].map(
			(x) => x[1]
		);

		m.renderCommands.push({
			back: /setShowBackIcon\(\s*true/.test(text),
			file,
			jsps: [...new Set(targets)],
			names,
			portlets: [...new Set(portlets)],
		});
	}
	else if (file.endsWith('Portlet.java')) {
		for (const x of text.matchAll(
			/"(?:javax|jakarta)\.portlet\.name="\s*\+\s*([\w.]+)/g
		)) {
			m.portletIds.add(resolve(x[1]));
		}
	}

	if (/setShowBackIcon\(\s*true/.test(text)) {
		m.backInJava.push(file);
	}
}

const NAME =
	/(^|[_/])(edit|add|new|create|import|export|update|configure|select_and_edit)[_.]|_edit[_.]|edit\.jsp$/;

const signalsOf = (text) => {
	const signals = [];

	if (/setShowBackIcon\(\s*true/.test(text)) {
		signals.push('back-icon');
	}

	if (/<aui:button[^>]*type="submit"/s.test(text)) {
		signals.push('aui-submit');
	}

	if (/<clay:button[^>]*type="submit"/s.test(text)) {
		signals.push('clay-submit');
	}

	if (/<liferay-frontend:edit-form[\s>]/.test(text)) {
		signals.push('edit-form');
	}

	if (/<liferay-frontend:edit-form-footer/.test(text)) {
		signals.push('edit-form-footer');
	}

	if (
		/<liferay-frontend:edit-form-buttons|<liferay-frontend:screen-navigation/.test(
			text
		)
	) {
		signals.push('screen-navigation-or-buttons');
	}

	if (/<react:component/.test(text)) {
		signals.push('react-component');
	}

	if (
		/<aui:form[\s>]|<liferay-frontend:edit-form[\s>]|<form[\s>]/.test(text)
	) {
		signals.push('form');
	}

	return signals;
};

const SUBMIT = ['aui-submit', 'clay-submit', 'edit-form', 'edit-form-footer'];

// Resolve static includes one level deep so a footer in a .jspf still counts.

const includeSignals = (file, text) => {
	const signals = new Set();
	const dir = path.posix.dirname(file);
	const root = file.includes('/META-INF/resources/')
		? file.slice(
				0,
				file.indexOf('/META-INF/resources/') +
					'/META-INF/resources'.length
			)
		: dir;

	for (const m of text.matchAll(
		/<(?:%@\s*include\s+file|liferay-util:include\s+page)="([^"]+\.jspf?)"/g
	)) {
		if (/init(-ext)?\.jsp$/.test(m[1])) {
			continue;
		}

		const target = m[1].startsWith('/')
			? path.posix.join(root, m[1])
			: path.posix.join(dir, m[1]);

		for (const signal of signalsOf(read(target))) {
			signals.add(`${signal}(included)`);
		}
	}

	return [...signals];
};

const candidates = [];

for (const file of jsps) {
	const text = read(file);
	const signals = signalsOf(text);
	const base = path.posix.basename(file);
	const nameHit =
		NAME.test(base) || NAME.test(file.split('/resources/')[1] ?? '');

	if (!signals.length && !nameHit) {
		continue;
	}

	const included = includeSignals(file, text);
	const all = [...signals, ...included];
	const hasSubmit = all.some((s) =>
		SUBMIT.includes(s.replace('(included)', ''))
	);
	const hasBack = all.some((s) => s.startsWith('back-icon'));

	if (
		!(hasBack && (hasSubmit || all.includes('react-component'))) &&
		!(nameHit && (hasSubmit || hasBack || all.includes('react-component')))
	) {
		continue;
	}

	if (file.endsWith('.jspf') && !hasBack) {
		continue;
	}

	const module = moduleOf(file);
	const m = mod(module);
	const resourcePath = file.includes('/META-INF/resources')
		? file.split('/META-INF/resources')[1]
		: file;

	const commands = m.renderCommands.filter((rc) =>
		rc.jsps.includes(resourcePath)
	);

	candidates.push({
		app: path.posix.basename(module),
		backInJava: m.backInJava.length > 0,
		hasBack,
		hasSubmit,
		jsp: resourcePath,
		file,
		module,
		nameHit,
		portletIds: [
			...new Set([
				...commands.flatMap((rc) => rc.portlets),
				...m.portletIds,
			]),
		],
		renderCommands: [...new Set(commands.flatMap((rc) => rc.names))],
		signals: all,
	});
}

// Render commands with edit-like names whose JSP was not picked up (e.g. React-only pages).

const covered = new Set(candidates.map((c) => `${c.module}|${c.jsp}`));
const orphanCommands = [];

for (const [module, m] of byModule) {
	for (const rc of m.renderCommands) {
		const editLike = rc.names.some((n) =>
			/(edit|add|new|create|import|export|update)/i.test(n)
		);

		if (!editLike) {
			continue;
		}

		if (rc.jsps.some((j) => covered.has(`${module}|${j}`))) {
			continue;
		}

		orphanCommands.push({
			app: path.posix.basename(module),
			back: rc.back,
			file: rc.file,
			jsps: rc.jsps,
			module,
			names: rc.names,
			portletIds: rc.portlets,
		});
	}
}

fs.writeFileSync(
	out,
	JSON.stringify(
		{candidates, orphanCommands, scannedJsps: jsps.length},
		null,
		1
	)
);

console.log(
	`scanned ${jsps.length} JSPs; ${candidates.length} candidate JSPs; ${orphanCommands.length} edit-like render commands without a matched JSP`
);
