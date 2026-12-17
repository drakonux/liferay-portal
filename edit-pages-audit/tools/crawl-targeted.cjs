// Targeted steps for editors the generic walk cannot reach: Fragment editor, page template and display page template editors.
// Creates test items named "LPD-118570 audit". Usage: node crawl-targeted.cjs [fragments] [page-templates] [--dump]

const fs = require('fs');
const {analyzeInPage, classify, go, settle, slug} = require('./crawl.cjs');

const {BASE, OUT, chromium} = require('./config.cjs');
const NAME = 'LPD-118570 audit';
const DUMP = process.argv.includes('--dump');
const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const runs = (name) => !wanted.length || wanted.includes(name);

async function dump(page, label) {
	if (!DUMP) {
		return;
	}

	const info = await page.evaluate(() => {
		const vis = (e) => !!(e.offsetParent || e.getClientRects().length);
		const t = (e) =>
			[
				e.textContent,
				e.getAttribute('aria-label'),
				e.getAttribute('title'),
				e.getAttribute('placeholder'),
			]
				.map((x) =>
					String(x || '')
						.replace(/\s+/g, ' ')
						.trim()
				)
				.find(Boolean) || '';
		const modal = [
			...document.querySelectorAll('.modal.show, .modal-dialog'),
		].find(vis);
		const scope =
			modal || document.querySelector('#main-content') || document.body;

		return {
			controls: [
				...scope.querySelectorAll(
					'button, a.btn, a.nav-link, a.dropdown-item, input:not([type=hidden]), select, .card, li a'
				),
			]
				.filter(vis)
				.filter((e) => !e.closest('aside'))
				.map(
					(e) =>
						`${e.tagName}${e.type ? '[' + e.type + ']' : ''} "${t(e).slice(0, 40)}" ${(e.id || e.name || '').slice(-30)} .${String(e.className).slice(0, 40)}`
				)
				.slice(0, 40),
			iframes: [...document.querySelectorAll('iframe')]
				.filter(vis)
				.map((f) => f.src.slice(0, 100)),
			menu: [
				...document.querySelectorAll(
					'.dropdown-menu.show .dropdown-item'
				),
			]
				.filter(vis)
				.map(t),
			modal: !!modal,
			url: location.href.slice(0, 160),
		};
	});

	console.log('\n==', label, JSON.stringify(info, null, 1));
}

function makeRecorder(page, entry, file) {
	const result = {
		entry,
		failures: [],
		modals: [],
		notEdit: [],
		notes: [],
		pages: [],
		targeted: true,
	};
	const used = new Set(fs.readdirSync(`${OUT}/screenshots`));

	const record = async (type, how, sourceLabel) => {
		await settle(page, 1200);

		const analysis = await page.evaluate(analyzeInPage);
		const verdict = classify(analysis, {
			entry: entry.label,
			landing: false,
			sourceLabel,
			type,
		});
		const pageName = analysis.headerTitle || analysis.title;
		const base = {
			analysis,
			app: entry.label,
			area: entry.area,
			classification: verdict.classification,
			evidence: verdict.evidence.join('; '),
			how,
			pageName,
			portletId: analysis.portletId,
			renderCommand: analysis.renderCommand,
			sourceLabel,
			type,
			url: analysis.url,
		};

		console.log(
			`  ${verdict.classification} ${type} "${pageName}" <- ${how}`
		);

		if (verdict.classification === 'MODAL') {
			result.modals.push({how, title: pageName});
		}
		else if (verdict.classification === 'NOT_EDIT') {
			result.notEdit.push({
				evidence: base.evidence,
				how,
				pageName,
				portletId: base.portletId,
				renderCommand: base.renderCommand,
				url: base.url,
			});
		}
		else {
			let name = `${slug(entry.label)}__${slug(`${type}-${pageName}`)}.png`;
			let n = 2;

			while (used.has(name)) {
				name = `${slug(entry.label)}__${slug(`${type}-${pageName}`)}-${n++}.png`;
			}

			used.add(name);
			await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
			await page.screenshot({path: `${OUT}/screenshots/${name}`});
			result.pages.push({
				...base,
				key: `${base.portletId}|${base.renderCommand}|${type}|${pageName}`,
				screenshot: `screenshots/${name}`,
			});
		}

		fs.writeFileSync(
			`${OUT}/tools/browser/${file}.json`,
			JSON.stringify(result, null, 1)
		);

		return base;
	};

	return {record, result};
}

// Fills the first empty text input of the open modal (or of an iframe inside it) and clicks its primary button.

async function fillModalAndSubmit(page, value) {
	await page.waitForTimeout(1500);

	for (const frame of page.frames().reverse()) {
		const input = frame
			.locator(
				'.modal.show input[type=text]:visible, .modal-dialog input[type=text]:visible, body.dialog-iframe-popup input[type=text]:visible, .modal-body input[type=text]:visible'
			)
			.first();

		if (!(await input.count().catch(() => 0))) {
			continue;
		}

		await input.fill(value);

		for (let i = 0; i < 2; i++) {
			for (const select of await frame
				.locator('.modal.show select:visible')
				.all()) {
				if (
					!(await select.inputValue()) ||
					(await select.inputValue()) === '0'
				) {
					await select
						.selectOption({label: 'Web Content Article'})
						.catch(() => select.selectOption({index: 1}));
					await page.waitForTimeout(800);
				}
			}
		}

		const button = frame
			.locator(
				'.modal.show button.btn-primary:visible, .modal-dialog button.btn-primary:visible, button.btn-primary[type=submit]:visible'
			)
			.first();

		if (await button.count()) {
			await button.click();
		}
		else {
			await page
				.locator('.modal.show .modal-footer button.btn-primary:visible')
				.first()
				.click();
		}

		await page.waitForTimeout(2500);
		await settle(page, 800);

		return true;
	}

	return false;
}

async function fragments(page) {
	const entry = {
		area: 'Site Admin',
		group: 'Design',
		href: `${BASE}/group/guest/~/control_panel/manage?p_p_id=com_liferay_fragment_web_portlet_FragmentPortlet`,
		label: 'Fragments',
	};
	const {record, result} = makeRecorder(
		page,
		entry,
		'site-admin--fragments-targeted'
	);
	const path = 'Site Admin > Design > Fragments';

	console.log('Fragments');

	await go(page, entry.href);
	await page.getByRole('link', {name: 'Add Fragment Set'}).click();
	await record('new', `${path} > "Add Fragment Set"`, 'Add Fragment Set');
	await go(page, entry.href);

	const existing = page
		.locator('#main-content a.nav-link', {hasText: NAME})
		.first();

	if (await existing.count()) {
		result.notes.push(`fragment set "${NAME}" already existed`);
		await existing.click();
		await settle(page);
	}
	else {
		await page.getByRole('link', {name: 'Add Fragment Set'}).click();
		await settle(page);
		await page
			.locator('#main-content input[type=text]:visible')
			.first()
			.fill(NAME);
		await page
			.locator('#main-content button[type=submit]:visible', {
				hasText: 'Save',
			})
			.click();
		await settle(page, 1500);
		result.testData = {
			entry: path,
			ok: true,
			submit: 'Save',
			value: NAME,
			via: `${path} > "Add Fragment Set"`,
		};
	}

	await dump(page, 'inside the fragment set');

	const setUrl = page.url();
	let editorUrl = '';
	const row = page.locator('#main-content a[href*="fragment_entry"]').first();

	if (await row.count()) {
		result.notes.push(`fragment "${NAME}" already existed`);
		editorUrl = await row.evaluate((a) => a.href);
		await go(page, editorUrl);
		await record(
			'edit',
			`${path} > set "${NAME}" > fragment "${NAME}"`,
			'fragment'
		);
	}
	else {
		await page
			.locator(
				'#main-content .management-bar .btn-primary:visible, #main-content .c-empty-state .btn:visible, #main-content .taglib-empty-result-message .btn:visible'
			)
			.first()
			.click();
		await page.waitForTimeout(1500);
		await dump(page, 'after New in the fragment set');

		const item = page
			.locator('.dropdown-menu.show .dropdown-item:visible')
			.first();

		if (await item.count()) {
			await item.click();
			await page.waitForTimeout(1500);
			await dump(page, 'after choosing the first fragment type');
		}

		const card = page
			.locator(
				'.modal.show .card:visible, .modal.show [role=button]:visible'
			)
			.first();

		if (
			(await card.count()) &&
			!(await page
				.locator('.modal.show input[type=text]:visible')
				.count())
		) {
			await card.click();
			await page.waitForTimeout(800);

			const next = page
				.locator('.modal.show button.btn-primary:visible')
				.first();

			if (await next.count()) {
				await next.click();
				await page.waitForTimeout(1200);
			}

			await dump(page, 'after choosing the fragment type card');
		}

		if (!(await fillModalAndSubmit(page, NAME))) {
			result.failures.push({
				how: `${path} > New fragment`,
				reason: 'no name field found in the New Fragment dialog',
			});
			fs.writeFileSync(
				`${OUT}/tools/browser/site-admin--fragments-targeted.json`,
				JSON.stringify(result, null, 1)
			);

			return;
		}

		await dump(page, 'after creating the fragment');
		editorUrl = page.url();
		await record(
			'new',
			`${path} > set "${NAME}" > "New" > name > Add (lands on the editor)`,
			'fragment'
		);
		result.testData.note = `also a fragment "${NAME}" inside the set`;
	}

	// Reopen from the set to capture the Edit path too.

	await go(page, setUrl);

	const link = page
		.locator('#main-content a[href*="fragment_entry"]')
		.first();

	if (
		(await link.count()) &&
		editorUrl !== (await link.evaluate((a) => a.href))
	) {
		await link.click();
		await record(
			'edit',
			`${path} > set "${NAME}" > fragment "${NAME}"`,
			'fragment'
		);
	}

	fs.writeFileSync(
		`${OUT}/tools/browser/site-admin--fragments-targeted.json`,
		JSON.stringify(result, null, 1)
	);
}

async function pageTemplates(page) {
	const entry = {
		area: 'Site Admin',
		group: 'Design',
		href: `${BASE}/group/guest/~/control_panel/manage?p_p_id=com_liferay_layout_page_template_admin_web_portlet_LayoutPageTemplatesPortlet`,
		label: 'Page Templates',
	};
	const {record, result} = makeRecorder(
		page,
		entry,
		'site-admin--page-templates-targeted'
	);
	const path = 'Site Admin > Design > Page Templates';

	console.log('Page Templates');

	const openTab = async (tab) => {
		await go(page, entry.href);
		await page
			.locator('a.nav-link:visible', {
				hasText: new RegExp(`^\\s*${tab}\\s*$`),
			})
			.first()
			.click();
		await settle(page, 1000);
	};

	const create = async (tab, label, extraSteps) => {
		await openTab(tab);
		await dump(page, `tab ${tab}`);

		const existing = page
			.locator('#main-content')
			.getByText(`${NAME} ${label}`, {exact: true})
			.first();

		if (await existing.count()) {
			result.notes.push(`${label} "${NAME} ${label}" already existed`);
			await existing.click();
			await record(
				'edit',
				`${path} > tab "${tab}" > "${NAME} ${label}"`,
				label
			);

			return;
		}

		await extraSteps();
		await dump(page, `${label}: Select Master Page`);

		await page
			.locator(
				'#main-content .card:visible button, #main-content button.card:visible, #main-content .card-interactive:visible, #main-content .card:visible'
			)
			.first()
			.click();
		await page.waitForTimeout(1500);
		await dump(page, `${label}: name dialog`);

		if (!(await fillModalAndSubmit(page, `${NAME} ${label}`))) {
			result.failures.push({
				how: `${path} > tab "${tab}" > New`,
				reason: 'no name field found in the dialog',
			});

			return;
		}

		await dump(page, `${label}: after Save`);
		await record(
			'new',
			`${path} > tab "${tab}" > "New" > Select Master Page > first option > name > Save (lands on the editor)`,
			label
		);
		(result.testData = result.testData || {
			entry: path,
			items: [],
			ok: true,
			submit: 'Save',
			value: NAME,
			via: `${path} > New`,
		}).items.push(`${label} "${NAME} ${label}"`);
	};

	const clickNew = async (itemText) => {
		await page
			.locator(
				'#main-content .management-bar .btn-primary:visible, #main-content .c-empty-state .btn:visible, #main-content .taglib-empty-result-message .btn:visible'
			)
			.first()
			.click();
		await page.waitForTimeout(1200);

		const item = page
			.locator('.dropdown-menu.show .dropdown-item:visible', {
				hasText: itemText,
			})
			.first();

		if (await item.count()) {
			await item.click();
		}

		await settle(page, 1000);
	};

	try {
		await create('Page Templates', 'page template', async () => {
			const set = page
				.locator(
					'#main-content a.nav-link:visible, #main-content .card a[href]:visible, #main-content table a[href]:visible',
					{hasText: NAME}
				)
				.first();

			if (await set.count()) {
				await set.click();
				await settle(page, 1000);
			}
			else {
				await clickNew('Page Template Set');
				await page
					.locator('#main-content input[type=text]:visible')
					.first()
					.fill(NAME);
				await page
					.locator('#main-content button[type=submit]:visible', {
						hasText: 'Save',
					})
					.click();
				await settle(page, 1500);
			}

			await dump(page, 'inside the page template set');
			await clickNew('Page Template');
		});
	}
	catch (error) {
		result.failures.push({
			how: `${path} > tab "Page Templates"`,
			reason: error.message.split('\n')[0],
		});
	}

	try {
		await create(
			'Display Page Templates',
			'display page template',
			async () => {
				await clickNew('Display Page Template');
			}
		);
	}
	catch (error) {
		result.failures.push({
			how: `${path} > tab "Display Page Templates"`,
			reason: error.message.split('\n')[0],
		});
	}

	fs.writeFileSync(
		`${OUT}/tools/browser/site-admin--page-templates-targeted.json`,
		JSON.stringify(result, null, 1)
	);
}

// Generic "create through a dialog, then open the item" flow for lists the walk found empty.

const entries = [
	...require('./browser/_entries.json'),
	...require('./extra-entries.json'),
];

const valueFor = (hint, values) => {
	for (const [pattern, value] of Object.entries(values || {})) {
		if (new RegExp(pattern, 'i').test(hint)) {
			return value;
		}
	}

	return /quantity/i.test(hint)
		? '1'
		: /sku|key/i.test(hint)
			? 'lpd118570audit'
			: NAME;
};

async function fillDialogAndSubmit(page, values) {
	await page.waitForTimeout(2000);

	for (const frame of page.frames().reverse()) {
		const scope = frame === page.mainFrame() ? '.modal.show ' : '';
		const inputs = await frame
			.locator(
				`${scope}input[type=text]:visible, ${scope}input:not([type]):visible`
			)
			.all()
			.catch(() => []);

		if (
			!inputs.length ||
			(frame === page.mainFrame() &&
				!(await frame.locator('.modal.show').count()))
		) {
			continue;
		}

		for (const input of inputs) {
			if ((await input.getAttribute('placeholder')) === 'Type Here') {
				await input.pressSequentially('Master', {delay: 60});
				await page.waitForTimeout(2000);

				const option = frame
					.locator(
						'.dropdown-menu.show .dropdown-item:visible, [role=option]:visible, .autocomplete-dropdown-menu li:visible'
					)
					.first();

				if (await option.count()) {
					await option.click();
				}

				continue;
			}

			if (!(await input.inputValue()) && (await input.isEditable())) {
				const hint = await input.evaluate((e) => `${e.name} ${e.id}`);

				await input.fill(
					valueFor(hint.replace(/^.*Portlet_/, ''), values)
				);
			}
		}

		for (const select of await frame
			.locator(`${scope}select:visible`)
			.all()) {
			if (!(await select.inputValue())) {
				await select.selectOption({index: 1}).catch(() => {});
			}
		}

		await page.waitForTimeout(500);
		await frame
			.locator(
				`${scope}button[type=submit]:visible, ${scope}button.btn-primary:visible`
			)
			.last()
			.click();
		await page.waitForTimeout(3000);
		await settle(page, 1000);

		return true;
	}

	return false;
}

async function dialogCreate(page, {label, pick, values}) {
	const source = entries.find((e) => e.label === label);
	const entry = {
		area: source.area,
		group: source.group,
		href: source.href.replace(/&p_p_auth=[^&]*/, ''),
		label,
	};
	const file = `${slug(entry.area)}--${slug(label)}-targeted`;
	const {record, result} = makeRecorder(page, entry, file);
	const path = `${entry.area} > ${entry.group ? entry.group + ' > ' : ''}${label}`;
	const save = () =>
		fs.writeFileSync(
			`${OUT}/tools/browser/${file}.json`,
			JSON.stringify(result, null, 1)
		);
	const rowLink = () =>
		page
			.locator(
				'#main-content table tbody tr a[href]:visible, #main-content .dnd-tbody .dnd-tr a[href]:visible'
			)
			.filter({hasText: /LPD-?118570/i})
			.first();

	console.log(label);

	await go(page, entry.href);

	if (!(await rowLink().count())) {
		const creator = page
			.locator(
				'#main-content .management-bar .btn-primary:visible, #main-content .fds .btn-primary:visible, #main-content [data-testid=fdsCreationActionButton]:visible, #main-content .c-empty-state .btn:visible'
			)
			.first();
		const creatorLabel = (
			(await creator.innerText()).trim() || 'New'
		).replace(/\s+/g, ' ');

		await creator.click();
		await page.waitForTimeout(1500);

		if (pick) {
			await page
				.locator('.dropdown-menu.show, .modal.show')
				.locator('button, a', {hasText: pick})
				.first()
				.click();
			await page.waitForTimeout(1500);
		}

		await dump(page, `${label}: dialog`);

		if (!(await fillDialogAndSubmit(page, values))) {
			result.failures.push({
				how: `${path} > "${creatorLabel}"`,
				reason: 'no dialog with fields found',
			});
			save();

			return;
		}

		await dump(page, `${label}: after submit`);
		result.testData = {
			entry: path,
			ok: true,
			submit: 'dialog',
			value: NAME,
			via: `${path} > "${creatorLabel}"${pick ? ` > "${pick}"` : ''}`,
		};

		if (
			page.url().split('#')[0] !== entry.href &&
			!(await page.locator('.modal.show:visible').count())
		) {
			await record(
				'new',
				`${result.testData.via} > fill dialog > submit (lands on this page)`,
				'after creation'
			);
		}

		await go(page, entry.href);
	}
	else {
		result.notes.push('test item already existed');
	}

	const link = rowLink();

	if (await link.count()) {
		const name = (await link.innerText()).trim();

		await go(page, await link.evaluate((a) => a.href));
		await record('edit', `${path} > row "${name}"`, 'row link');
	}
	else {
		result.failures.push({
			how: path,
			reason: 'the created item did not show up in the list',
		});

		if (result.testData) {
			result.testData.ok = false;
		}
	}

	save();
}

(async () => {
	const browser = await chromium.launch();
	const context = await browser.newContext({
		acceptDownloads: false,
		storageState: require('./config.cjs').STATE,
		viewport: {height: 900, width: 1440},
	});
	const page = await context.newPage();

	page.on('dialog', (dialog) =>
		(dialog.type() === 'beforeunload'
			? dialog.accept()
			: dialog.dismiss()
		).catch(() => {})
	);

	const flows = [
		['fragments', fragments],
		['page-templates', pageTemplates],
		[
			'objects',
			(p) =>
				dialogCreate(p, {
					label: 'Objects',
					values: {
						'^label': 'LPD118570 Audit',
						'^name': 'LPD118570Audit',
						'plural': 'LPD118570 Audits',
					},
				}),
		],
		['channels', (p) => dialogCreate(p, {label: 'Channels'})],
		['options', (p) => dialogCreate(p, {label: 'Options'})],
		[
			'products',
			(p) => dialogCreate(p, {label: 'Products', pick: 'Simple'}),
		],
		['inventory', (p) => dialogCreate(p, {label: 'Inventory'})],
	];

	for (const [name, flow] of flows) {
		if (!runs(name)) {
			continue;
		}

		try {
			await flow(page);
		}
		catch (error) {
			console.log(`  FAILED ${name}: ${error.message.split('\n')[0]}`);
			await page
				.screenshot({path: `${OUT}/tools/targeted-failed-${name}.png`})
				.catch(() => {});
		}
	}

	await browser.close();
	process.exit(0);
})();
