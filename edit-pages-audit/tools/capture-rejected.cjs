// Re-opens every page the crawler classified as NOT edit and takes a screenshot, so a person can catch false negatives.
// Read-only: it only loads URLs. Usage: node capture-rejected.cjs

const fs = require('fs');
const {analyzeInPage, classify, go, slug} = require('./crawl.cjs');

const {OUT, chromium} = require('./config.cjs');
const DATA = `${OUT}/tools/browser`;
const SHOTS = `${OUT}/screenshots/rejected`;

fs.rmSync(SHOTS, {force: true, recursive: true});
fs.mkdirSync(SHOTS, {recursive: true});

const primaryOf = (renderCommand) =>
	(String(renderCommand).match(/(?:mvcRenderCommandName|mvcPath)=([^ ;]+)/) ||
		[])[1] || String(renderCommand).replace(/\/\d+(?=\/|$)/g, '/{id}');

const queue = [];
const seen = new Set();

for (const file of fs.readdirSync(DATA)) {
	if (!file.endsWith('.json') || file.startsWith('_')) {
		continue;
	}

	const result = JSON.parse(fs.readFileSync(`${DATA}/${file}`, 'utf8'));

	for (const n of result.notEdit) {
		const key = `${n.portletId}|${primaryOf(n.renderCommand)}|${n.pageName}`;

		if (seen.has(key)) {
			continue;
		}

		seen.add(key);
		queue.push({
			...n,
			app: result.entry.label,
			area: result.entry.area,
			landing: !/"/.test(n.how.split(' > ').slice(2).join(' > ')),
		});
	}
}

(async () => {
	const browser = await chromium.launch();
	const context = await browser.newContext({
		acceptDownloads: false,
		storageState: require('./config.cjs').STATE,
		viewport: {height: 900, width: 1440},
	});
	const used = new Set();
	const rows = [];
	let next = 0;

	const worker = async () => {
		const page = await context.newPage();

		page.on('dialog', (dialog) =>
			(dialog.type() === 'beforeunload'
				? dialog.accept()
				: dialog.dismiss()
			).catch(() => {})
		);

		while (next < queue.length) {
			const item = queue[next++];

			try {
				await go(
					page,
					item.url
						.replace(/([?&])p_p_auth=[^&]*&?/, '$1')
						.replace(/[?&]$/, '')
				);

				const analysis = await page.evaluate(analyzeInPage);
				const verdict = classify(analysis, {
					entry: item.app,
					landing: item.landing,
					sourceLabel: '',
					type: 'action',
				});

				let name = `${slug(item.app)}__${slug(item.pageName)}.png`;
				let n = 2;

				while (used.has(name)) {
					name = `${slug(item.app)}__${slug(item.pageName)}-${n++}.png`;
				}

				used.add(name);
				await page.screenshot({path: `${SHOTS}/${name}`});

				rows.push({
					app: item.app,
					area: item.area,
					evidence: `${item.evidence}${verdict.classification !== 'NOT_EDIT' ? `; on reload it classified as ${verdict.classification} (${verdict.evidence.join('; ')})` : ''}${analysis.headerTitle && analysis.headerTitle !== item.pageName ? `; on reload the title was "${analysis.headerTitle}"` : ''}`,
					how: item.how,
					landing: item.landing,
					pageName: item.pageName,
					portletId: item.portletId,
					reloadVerdict: verdict.classification,
					renderCommand: item.renderCommand,
					screenshot: `screenshots/rejected/${name}`,
					url: item.url,
				});
			}
			catch (error) {
				console.log(
					`failed: ${item.app} / ${item.pageName}: ${error.message.split('\n')[0]}`
				);
			}
		}

		await page.close();
	};

	await Promise.all(Array.from({length: 4}, worker));

	fs.writeFileSync(
		`${OUT}/tools/rejected.json`,
		JSON.stringify(rows, null, 1)
	);

	const verdicts = {};

	rows.forEach((row) => {
		verdicts[row.reloadVerdict] = (verdicts[row.reloadVerdict] || 0) + 1;
	});

	console.log(
		`${queue.length} rejected pages, ${rows.length} captured`,
		verdicts,
		'landing lists:',
		rows.filter((row) => row.landing).length
	);

	await browser.close();
	process.exit(0);
})();
