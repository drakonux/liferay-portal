// Merges the per-list CMS result files into one "CMS" app, so the same editor reached from several lists is one row.

const fs = require('fs');

const {BASE, OUT} = require('./config.cjs');
const dir = `${OUT}/tools/browser`;
const files = fs.readdirSync(dir).filter((f) => /^other-cms--cms-/.test(f));

if (!files.length) {
	console.log('nothing to merge');
	process.exit(0);
}

const merged = {
	entry: {
		area: 'other (CMS)',
		group: '',
		href: `${BASE}/web/cms/home`,
		label: 'CMS',
	},
	failures: [],
	modals: [],
	notEdit: [],
	notes: [],
	pages: [],
};
const normalize = (url) =>
	new URL(url).pathname.replace(/\/\d+(?=\/|$)/g, '/{id}');
const byKey = new Map();
const seenNotEdit = new Set();

for (const file of files) {
	const result = JSON.parse(fs.readFileSync(`${dir}/${file}`, 'utf8'));
	const list = result.entry.label.replace(/^CMS /, '');
	const how = (h) =>
		h.replace(`other (CMS) > ${result.entry.label}`, `CMS > ${list}`);

	for (const page of result.pages) {
		page.app = 'CMS';
		page.how = how(page.how);

		// A list with a preview strip, not a form.

		if (page.type === 'action' && /\/web\/cms\/files$/.test(page.url)) {
			fs.rmSync(`${OUT}/${page.screenshot}`, {force: true});

			continue;
		}

		const key = `${page.type}|${normalize(page.url)}`;
		const first = byKey.get(key);

		if (first) {
			first.how = [...new Set([...first.how.split('\n'), page.how])].join(
				'\n'
			);
			fs.rmSync(`${OUT}/${page.screenshot}`, {force: true});
		}
		else {
			byKey.set(key, page);
			merged.pages.push(page);
		}
	}

	for (const item of result.notEdit) {
		const key = item.url.split('?')[0];

		if (!seenNotEdit.has(key)) {
			seenNotEdit.add(key);
			merged.notEdit.push({...item, app: 'CMS', how: how(item.how)});
		}
	}

	merged.modals.push(...result.modals.map((m) => ({...m, how: how(m.how)})));
	merged.failures.push(...result.failures);
	merged.notes.push(...result.notes.filter((n) => !/list is empty/.test(n)));
	fs.rmSync(`${dir}/${file}`);
}

fs.writeFileSync(`${dir}/other-cms--cms.json`, JSON.stringify(merged, null, 1));
console.log(
	`${files.length} files merged: ${merged.pages.length} pages, ${merged.notEdit.length} not edit, ${merged.modals.length} modals`
);

for (const page of merged.pages) {
	console.log(
		page.classification,
		page.type,
		page.pageName,
		'|',
		normalize(page.url),
		'|',
		page.how.split('\n').length,
		'paths'
	);
}
