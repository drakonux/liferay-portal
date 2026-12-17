// Lists every PanelApp (Control Panel / Site Administration entry) declared in the repo.
// Read-only. Usage: node panel-apps.mjs <repo-root> <out.json>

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

const read = (file) => fs.readFileSync(path.join(repo, file), 'utf8');

const constants = new Map();

for (const file of ls(
	'modules/*PortletKeys.java',
	'modules/*PanelCategoryKeys.java',
	'modules/*Keys.java',
	'portal-kernel/*PortletKeys.java'
)) {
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

const resolve = (expr) => constants.get(expr.trim()) ?? expr.trim();

const apps = [];

for (const file of ls('modules/*PanelApp.java')) {
	if (file.includes('/test')) {
		continue;
	}

	const text = read(file);
	const category = text.match(/"panel\.category\.key="\s*\+\s*([\w.]+)/);
	const portlet =
		text.match(/\((?:javax|jakarta)\.portlet\.name="\s*\+\s*([\w.]+)/) ??
		text.match(/getPortletId\(\)\s*\{\s*return\s+([\w.]+);/);

	if (!category || !portlet) {
		continue;
	}

	const i = file.indexOf('/src/');

	apps.push({
		category: resolve(category[1]),
		file,
		module: path.posix.basename(file.slice(0, i)),
		portletId: resolve(portlet[1]),
	});
}

apps.sort((a, b) => a.category.localeCompare(b.category));

fs.writeFileSync(out, JSON.stringify(apps, null, 1));

const counts = {};

for (const app of apps) {
	const top = app.category.split('.')[0];

	counts[top] = (counts[top] ?? 0) + 1;
}

console.log(apps.length, 'panel apps', counts);
