// Browser pass for LPD-118570. Read-only by default: it opens pages and never submits a form.
// Usage: node crawl.cjs [--only "Blogs,Users"] [--workers 3] [--entries extra-entries.json]

const fs = require('fs');
const path = require('path');

const {BASE, OUT, chromium} = require('./config.cjs');
const SHOTS = `${OUT}/screenshots`;
const DATA = `${OUT}/tools/browser`;

fs.mkdirSync(SHOTS, {recursive: true});
fs.mkdirSync(DATA, {recursive: true});

const arg = (name, fallback) => {
	const i = process.argv.indexOf(`--${name}`);

	return i > 0 ? process.argv[i + 1] : fallback;
};

const ONLY = arg('only', '')
	.split(',')
	.map((s) => s.trim().toLowerCase())
	.filter(Boolean);
const WORKERS = Number(arg('workers', 3));
const EXTRA = arg('entries', '');
const CREATE = process.argv.includes('--create');
const MODAL_CREATE =
	/^(style books|fragments|page templates|objects|data sets|templates|categories)$/i;
const NO_CREATE =
	/export|import|staging|instance|license|store|purchased|marketplace|site|shell|server/i;
const MAX_NEW = 8;
const MAX_ROW_ACTIONS = 5;

const slug = (s) =>
	String(s || '')
		.toLowerCase()
		.replace(/&/g, 'and')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '')
		.slice(0, 60) || 'untitled';

const SAFE_ROW_ACTION =
	/^(edit|configure|configuration|translate|move$|move to(?! (the )?recycle)|import|assign|manage|view|define|add|update|rename|categorize|select)/i;
const UNSAFE =
	/(delete|remove|recycle|deactivate|activate|expire|unpublish|discard|duplicate|copy|export|download|reset|purge|clear|run now|publish|impersonate|sign out|disable|enable|mark as|make |restore|reindex|deploy|uninstall|leave|join)/i;

async function settle(page, extra = 600) {
	await page
		.waitForLoadState('domcontentloaded', {timeout: 30000})
		.catch(() => {});
	await page
		.waitForLoadState('networkidle', {timeout: 15000})
		.catch(() => {});
	await page.waitForTimeout(extra);
}

async function go(page, url) {
	await page.goto(url, {timeout: 60000, waitUntil: 'domcontentloaded'});
	await settle(page);
}

// Runs in the page. Describes what the Control Menu and the page body show.

function analyzeInPage() {
	const visible = (e) =>
		!!(e.offsetParent || e.getClientRects().length) &&
		getComputedStyle(e).visibility !== 'hidden';
	const text = (e) =>
		[
			e.textContent,
			e.value,
			e.getAttribute('aria-label'),
			e.getAttribute('title'),
		]
			.map((t) =>
				String(t || '')
					.replace(/\s+/g, ' ')
					.trim()
			)
			.find(Boolean) || '';

	const cm =
		document.querySelector(
			'.control-menu-container .control-menu-level-1'
		) || document.querySelector('.control-menu-container');
	const backLink =
		cm &&
		[...cm.querySelectorAll('a, button')].find(
			(e) =>
				/^back$/i.test(text(e)) ||
				/^back$/i.test(e.parentElement?.getAttribute('title') || '') ||
				/#angle-left$/.test(
					e.querySelector('use')?.getAttribute('href') || ''
				)
		);
	const headerTitle = cm
		? cm.querySelector('[data-qa-id=headerTitle]')
		: [
				...document.querySelectorAll(
					'#main-content h1, #main-content h2, h1'
				),
			].find(visible);
	const shellBack = cm
		? null
		: [...document.querySelectorAll('a, button')].find(
				(e) =>
					visible(e) &&
					/^(back|go back)$/i.test(text(e)) &&
					e.getBoundingClientRect().top < 200 &&
					!e.closest('aside, .modal')
			);

	const SUBMIT =
		/^(save|publish|submit|update|create|add\b|import|export|continue|next|finish|done|send|start|run|execute|apply|generate|install|move|merge|upload|translate|confirm|schedule|propose|assign)/i;

	const buttons = [
		...document.querySelectorAll(
			'button, a.btn, input[type=submit], input[type=button]'
		),
	]
		.filter(visible)
		.filter(
			(e) =>
				!e.closest(
					'aside, .control-menu-level-1, .dropdown-menu, [role=search], .input-group, .navbar-search, .cke, .ck, .alloy-editor, .tox, .pagination-bar, .lfr-tooltip-scope .quick-action-menu, .modal, .side-panel, .product-menu-sidebar'
				)
		)
		.filter(
			(e) =>
				!e.closest(
					'.management-bar:not(.page-editor__toolbar), .navbar, .fds'
				) ||
				/^(save|publish|submit|update|cancel|done|finish|continue|next|discard)/i.test(
					text(e)
				)
		)
		.map((e) => ({
			primary: e.classList.contains('btn-primary'),
			text: text(e).slice(0, 40),
			type: e.getAttribute('type') || '',
		}))
		.filter((b) => b.text);

	const submitButtons = buttons.filter(
		(b) =>
			SUBMIT.test(b.text) &&
			(b.type === 'submit' ||
				b.primary ||
				/^(save|publish|submit|update|import|export|continue|next|finish|done|create)/i.test(
					b.text
				))
	);
	const cancelButtons = buttons.filter((b) =>
		/^(cancel|discard|close)/i.test(b.text)
	);

	const main = document.querySelector('#main-content') || document.body;
	const fields = [
		...main.querySelectorAll(
			'input:not([type=hidden]):not([type=search]), textarea, select, [contenteditable=true]'
		),
	]
		.filter(visible)
		.filter(
			(e) =>
				!e.closest(
					'aside, .management-bar:not(.page-editor__toolbar), .control-menu-level-1, [role=search], .pagination-bar, .navbar-search'
				)
		);
	const readOnly = fields.filter(
		(e) =>
			e.disabled ||
			e.readOnly ||
			e.getAttribute('aria-disabled') === 'true'
	);

	const modal = [
		...document.querySelectorAll(
			'.modal.show, .modal-dialog, .liferay-modal, .side-panel, .fds-side-panel, .sidebar-container.open, dialog[open]'
		),
	].some(visible);

	const params = new URL(location.href).searchParams;
	let renderCommand = '';

	for (const [key, value] of params) {
		if (
			/mvcRenderCommandName$|mvcPath$|struts_action$|screenNavigationCategoryKey$|screenNavigationEntryKey$/.test(
				key
			) &&
			value
		) {
			renderCommand +=
				(renderCommand ? ' ; ' : '') +
				key.replace(/^_.*_(?=\w+$)/, '') +
				'=' +
				value;
		}
	}

	const namespace =
		cm?.querySelector('[data-namespace]')?.getAttribute('data-namespace') ||
		'';
	const mainPortlet = [...main.querySelectorAll('.portlet-boundary')]
		.map((e) => (e.id || '').replace(/^p_p_id_/, '').replace(/_$/, ''))
		.find((id) => id && !/product_navigation|ControlMenu/.test(id));

	return {
		backHref:
			backLink || shellBack
				? (backLink || shellBack).getAttribute('href') || '(button)'
				: null,
		buttons: buttons.slice(0, 30),
		cancelButtons: cancelButtons.map((b) => b.text),
		fieldCount: fields.length,
		hasBack: !!(backLink || shellBack),
		hasGlobalMenu: !!cm?.querySelector('[data-qa-id=globalMenu]'),
		hasSidebarToggle: !!cm?.querySelector(
			'[data-qa-id=sideNavigationToggler]'
		),
		hasUserPortrait: !!cm?.querySelector(
			'.personal-menu-dropdown, [data-qa-id*=ersonal], .user-icon, .sticker-user-icon, .user-control-group .sticker, .user-control-group img'
		),
		headerTitle: headerTitle ? text(headerTitle) : '',
		isList: !!main.querySelector(
			'.fds, table.table, .card-page, .taglib-empty-result-message, .c-empty-state, .list-group-item, .searchcontainer'
		),
		isPageEditor:
			/[?&]p_l_mode=edit/.test(location.href) ||
			!!document.querySelector('.page-editor__toolbar'),
		modal,
		noControlMenu: !cm,
		popUp: /p_p_state=pop_up/.test(location.href),
		multiStep: !!main.querySelector(
			'.multi-step-nav, .multi-step-indicator, .multi-step-item'
		),
		portletId:
			params.get('p_p_id') ||
			namespace.replace(/^_|_$/g, '') ||
			mainPortlet ||
			'',
		readOnlyCount: readOnly.length,
		renderCommand: renderCommand || location.pathname,
		screenNavigation: !!main.querySelector(
			'.screen-navigation, .menubar-vertical-expand-md, .nav-underline, .navbar-underline, .nav-tabs'
		),
		submitButtons: submitButtons.map((b) => b.text),
		title: document.title,
		url: location.href,
	};
}

function classify(a, how) {
	const evidence = [];
	const submit = a.submitButtons.length > 0;
	const cancel = a.cancelButtons.length > 0;

	evidence.push(
		a.hasBack ? 'Back in Control Menu' : 'no Back in Control Menu'
	);
	evidence.push(
		submit
			? `submit: ${[...new Set(a.submitButtons)].slice(0, 4).join(' / ')}`
			: 'no submit button'
	);

	if (cancel) {
		evidence.push(
			`cancel: ${[...new Set(a.cancelButtons)].slice(0, 2).join(' / ')}`
		);
	}

	evidence.push(
		`${a.fieldCount} form fields${a.readOnlyCount ? ` (${a.readOnlyCount} read-only)` : ''}`
	);

	if (a.modal) {
		return {classification: 'MODAL', evidence};
	}

	if (
		a.noControlMenu &&
		!a.popUp &&
		process.argv.includes('--allow-no-control-menu')
	) {
		evidence[0] = a.hasBack
			? 'no Control Menu (CMS shell), Back button in the page header'
			: 'no Control Menu (CMS shell), no Back';
	}
	else if (a.noControlMenu || a.popUp) {
		evidence.push('pop-up / side panel content (no Control Menu)');

		return {classification: 'MODAL', evidence};
	}

	if (a.isPageEditor) {
		evidence.push('page editor toolbar (edit mode)');

		return {classification: submit ? 'EDIT' : 'AMBIGUOUS', evidence};
	}

	const allReadOnly = a.fieldCount >= 3 && a.readOnlyCount === a.fieldCount;

	if (!submit) {
		if (a.hasBack && allReadOnly) {
			return {
				classification: 'AMBIGUOUS',
				evidence: [
					...evidence,
					'read-only form: Back, fields, no submit',
				],
			};
		}

		if (a.hasBack && how.type === 'new') {
			return {
				classification: 'AMBIGUOUS',
				evidence: [
					...evidence,
					'step of a creation flow with Back but no submit of its own (chooser or upload step)',
				],
			};
		}

		if (a.hasBack && /import|upload/i.test(how.sourceLabel || '')) {
			return {
				classification: 'AMBIGUOUS',
				evidence: [
					...evidence,
					'step of an import/upload flow with Back but no submit yet',
				],
			};
		}

		return {classification: 'NOT_EDIT', evidence};
	}

	const reasons = [];

	if (how.landing && !a.hasBack) {
		reasons.push(
			'menu entry lands directly on a form with submit and no Back (settings-like screen)'
		);
	}

	if (allReadOnly) {
		reasons.push('all fields read-only');
	}

	if (!a.fieldCount && !cancel) {
		reasons.push('submit but no form fields and no Cancel');
	}

	if (a.isList && !cancel && !a.hasBack) {
		reasons.push('list/table next to the submit (mixed view and edit)');
	}

	if (
		/\b(settings|configuration|preferences)\b/i.test(
			`${a.headerTitle} ${how.entry}`
		) &&
		how.type !== 'new'
	) {
		reasons.push('settings/configuration screen');
	}

	if (a.multiStep) {
		evidence.push('multi-step flow');
	}

	if (a.screenNavigation) {
		evidence.push('has tabs/screen navigation');
	}

	if (!a.hasBack) {
		evidence.push('NOTE: submit footer but no Back today');
	}

	if (reasons.length) {
		return {
			classification: 'AMBIGUOUS',
			evidence: [...evidence, ...reasons],
		};
	}

	return {classification: 'EDIT', evidence};
}

// Finds creation controls and row action togglers, tags them, and returns descriptors.

function collectActionsInPage() {
	const visible = (e) => !!(e.offsetParent || e.getClientRects().length);
	const text = (e) =>
		[e.textContent, e.getAttribute('aria-label'), e.getAttribute('title')]
			.map((t) =>
				String(t || '')
					.replace(/\s+/g, ' ')
					.trim()
			)
			.find(Boolean) || '';
	const main = document.querySelector('#main-content') || document.body;

	const creators = [
		...main.querySelectorAll(
			'a.btn-primary, button.btn-primary, [data-testid=fdsCreationActionButton], .management-bar .nav-btn, .c-empty-state .btn, .taglib-empty-result-message .btn'
		),
	]
		.filter(visible)
		.filter((e) =>
			e.closest(
				'.management-bar, .navbar, .c-empty-state, .taglib-empty-result-message, .fds, .sheet-header, .tbar'
			)
		)
		.filter(
			(e) =>
				!e.closest(
					'aside, .dropdown-menu, .modal, .pagination-bar, .page-editor__toolbar'
				)
		)
		.filter(
			(e) =>
				!/^(save|publish|submit|search|filter|apply|update|done)/i.test(
					text(e)
				)
		);

	const seen = new Set();
	const news = [];

	creators.forEach((e) => {
		const label = text(e) || 'New';
		const href = e.tagName === 'A' ? e.href || '' : '';
		const key = `${label}|${href}`;

		if (seen.has(key)) {
			return;
		}

		seen.add(key);
		e.setAttribute('data-audit-new', news.length);
		news.push({href: /^https?:/.test(href) ? href : '', label});
	});

	const rowScopes = [
		...main.querySelectorAll(
			'table tbody tr, .card-page .card, .list-group-item, .fds .dnd-tbody .dnd-tr, dl.search-container-row, li.list-group-item-flex'
		),
	].filter(visible);
	const row = rowScopes.find((r) =>
		r.querySelector('.dropdown-toggle, button[aria-haspopup], a[href]')
	);
	let rowKebab = false;
	let rowLink = null;

	if (row) {
		const kebab = [
			...row.querySelectorAll(
				'.dropdown-toggle, button[aria-haspopup=true], button[aria-label*=ction], [data-testid*=ctions] button'
			),
		].find(visible);

		if (kebab) {
			kebab.setAttribute('data-audit-kebab', '1');
			rowKebab = true;
		}

		const link = [...row.querySelectorAll('a[href]')].find(
			(e) =>
				visible(e) &&
				/^https?:/.test(e.href) &&
				!e.closest('.dropdown-menu') &&
				text(e) &&
				!e.classList.contains('dropdown-toggle')
		);

		if (link) {
			rowLink = {href: link.href, label: text(link).slice(0, 60)};
		}
	}

	return {news, rowCount: rowScopes.length, rowKebab, rowLink};
}

function openMenuItemsInPage() {
	const visible = (e) => !!(e.offsetParent || e.getClientRects().length);
	const menus = [
		...document.querySelectorAll(
			'.dropdown-menu.show, .dropdown-menu[style*="display: block"], [role=menu].show'
		),
	].filter(visible);
	const menu = menus[menus.length - 1];

	if (!menu) {
		return null;
	}

	return [
		...menu.querySelectorAll(
			'a.dropdown-item, button.dropdown-item, [role=menuitem]'
		),
	]
		.filter(visible)
		.map((e, i) => {
			e.setAttribute('data-audit-item', i);

			return {
				href:
					e.tagName === 'A' && /^https?:/.test(e.href || '')
						? e.href
						: '',
				index: i,
				label: (e.textContent || '')
					.replace(/\s+/g, ' ')
					.trim()
					.slice(0, 60),
			};
		})
		.filter((item) => item.label);
}

function optionsInPage() {
	const visible = (e) => !!(e.offsetParent || e.getClientRects().length);
	const main = document.querySelector('#main-content') || document.body;
	const bad =
		'aside, .breadcrumb, .dropdown-menu, .management-bar, .navbar, .pagination-bar, .control-menu-container, .nav-tabs, .nav-underline, .modal, [role=search]';
	const clickable = [
		...main.querySelectorAll(
			'button.card, .card-interactive, .card[role=button], button.list-group-item, .card button, [role=button].card-type-template'
		),
	]
		.filter(visible)
		.find((e) => !e.closest(bad));

	if (clickable) {
		clickable.setAttribute('data-audit-option', '1');
	}

	const seen = new Set();
	const links = [...main.querySelectorAll('a[href]')]
		.filter(visible)
		.filter(
			(e) =>
				!e.closest(bad) &&
				/^https?:/.test(e.href) &&
				e.origin === location.origin &&
				e.href.split('#')[0] !== location.href.split('#')[0]
		)
		.map((e) => ({
			href: e.href,
			label: (e.textContent || '')
				.replace(/\s+/g, ' ')
				.trim()
				.slice(0, 60),
		}))
		.filter(
			(link) => link.label && !seen.has(link.href) && seen.add(link.href)
		);

	return {clickable: !!clickable, links: links.slice(0, 5)};
}

function fillTargetsInFrame() {
	const visible = (e) => !!(e.offsetParent || e.getClientRects().length);
	const scope =
		[
			...document.querySelectorAll(
				'.modal.show .modal-content, .modal-dialog'
			),
		].find(visible) ||
		document.querySelector('#main-content') ||
		document.body;
	const inputs = [
		...scope.querySelectorAll(
			'input[type=text], input:not([type]), input[type=url], input[type=email], textarea'
		),
	]
		.filter(visible)
		.filter(
			(e) =>
				!e.disabled &&
				!e.readOnly &&
				!e.value &&
				!e.closest(
					'aside, [role=search], .management-bar, .control-menu-container, .navbar-search, .pagination-bar'
				)
		);
	const required = inputs.filter(
		(e) =>
			e.required ||
			e.getAttribute('aria-required') === 'true' ||
			e
				.closest('.form-group, .form-group-item')
				?.querySelector(
					'.reference-mark, .lexicon-icon-asterisk, .ddm-label-required'
				)
	);
	const targets = required.length ? required : inputs.slice(0, 1);

	return targets.map((e, i) => {
		e.setAttribute('data-audit-fill', i);

		const hint = `${e.name} ${e.id} ${e.type}`.toLowerCase();

		return {
			index: i,
			kind: /email/.test(hint)
				? 'email'
				: /url|link|source|destination/.test(hint)
					? 'url'
					: /screen/.test(hint)
						? 'screen'
						: 'text',
		};
	});
}

function tagSubmitInFrame() {
	const visible = (e) => !!(e.offsetParent || e.getClientRects().length);
	const scope =
		[
			...document.querySelectorAll(
				'.modal.show .modal-content, .modal-dialog'
			),
		].find(visible) || document.body;
	const buttons = [...scope.querySelectorAll('button, input[type=submit]')]
		.filter(visible)
		.filter(
			(e) =>
				!e.disabled &&
				!e.closest(
					'aside, [role=search], .control-menu-container, .dropdown-menu, .input-group'
				)
		)
		.filter((e) =>
			/^(save|publish|create|add|submit|done)\b/i.test(
				(e.textContent || e.value || '').trim()
			)
		);
	const button =
		buttons.find((e) => e.classList.contains('btn-primary')) || buttons[0];

	if (!button) {
		return null;
	}

	button.setAttribute('data-audit-submit', '1');

	return (button.textContent || button.value || '').trim();
}

async function run() {
	const browser = await chromium.launch();
	const context = await browser.newContext({
		acceptDownloads: false,
		storageState: require('./config.cjs').STATE,
		viewport: {height: 900, width: 1440},
	});

	let creating = false;

	context.on('page', async (popup) => {
		if (!creating) {
			await popup.close().catch(() => {});
		}
	});

	const newPage = async () => {
		creating = true;

		const page = await context.newPage();

		creating = false;

		page._audit = true;
		page.on('dialog', (dialog) =>
			(dialog.type() === 'beforeunload'
				? dialog.accept()
				: dialog.dismiss()
			).catch(() => {})
		);

		return page;
	};

	// Enumerate entries from the two sidebars.

	const scout = await newPage();
	const entries = [];

	const scrape = async (url, area) => {
		await go(scout, url);

		const items = await scout.evaluate(() => {
			const result = [];
			let scope = '';

			for (const li of document.querySelectorAll(
				'aside[data-qa-id=sideNavigation] nav > ul > li'
			)) {
				if (li.matches('[data-qa-id=sideNavigationScopeItem]')) {
					scope = li.textContent.trim();
					continue;
				}

				const button = li.querySelector(':scope > button');
				const group = button ? button.textContent.trim() : scope;

				for (const a of li.querySelectorAll('a[role=menuitem][href]')) {
					result.push({
						group,
						href: a.href,
						label: a.textContent.trim(),
					});
				}
			}

			return result;
		});

		for (const item of items) {
			if (/^home$/i.test(item.label) && !item.group) {
				continue;
			}

			entries.push({area, ...item});
		}
	};

	if (EXTRA) {
		entries.push(...JSON.parse(fs.readFileSync(EXTRA, 'utf8')));
	}
	else {
		await scrape(
			`${BASE}/group/control_panel/manage?p_p_id=com_liferay_users_admin_web_portlet_UsersAdminPortlet`,
			'Control Panel'
		);
		await scrape(
			`${BASE}/group/guest/~/control_panel/manage?p_p_id=com_liferay_blogs_web_portlet_BlogsAdminPortlet`,
			'Site Admin'
		);
	}

	await scout.close();

	fs.writeFileSync(
		`${DATA}/_entries${EXTRA ? '-extra' : ''}.json`,
		JSON.stringify(entries, null, 1)
	);

	const queue = entries.filter(
		(e) => !ONLY.length || ONLY.includes(e.label.toLowerCase())
	);

	console.log(`${entries.length} entries found, ${queue.length} to walk`);

	const usedShots = new Set(EXTRA ? fs.readdirSync(SHOTS) : []);

	const walkEntry = async (page, entry) => {
		const result = {
			entry,
			failures: [],
			modals: [],
			notEdit: [],
			notes: [],
			pages: [],
		};
		const app = entry.label;
		const pathBase = `${entry.area} > ${entry.group ? entry.group + ' > ' : ''}${entry.label}`;
		const seenPages = new Set();

		const record = async (type, pageName, how, sourceLabel) => {
			let analysis;

			try {
				analysis = await page.evaluate(analyzeInPage);
			}
			catch (error) {
				result.failures.push({
					how,
					reason: `analysis failed: ${error.message.split('\n')[0]}`,
				});

				return null;
			}

			const verdict = classify(analysis, {
				entry: entry.label,
				landing: sourceLabel === 'landing',
				sourceLabel,
				type,
			});
			const name = pageName || analysis.headerTitle || analysis.title;
			const base = {
				analysis,
				app,
				area: entry.area,
				classification: verdict.classification,
				evidence: verdict.evidence.join('; '),
				how,
				pageName: analysis.headerTitle || name,
				portletId: analysis.portletId,
				renderCommand: analysis.renderCommand,
				sourceLabel,
				type,
				url: analysis.url,
			};

			if (verdict.classification === 'MODAL') {
				result.modals.push({how, title: name});

				return base;
			}

			if (verdict.classification === 'NOT_EDIT') {
				result.notEdit.push({
					evidence: base.evidence,
					how,
					pageName: base.pageName,
					portletId: base.portletId,
					renderCommand: base.renderCommand,
					url: base.url,
				});

				return base;
			}

			const key = `${base.portletId}|${base.renderCommand}|${type}|${base.pageName}`;

			if (seenPages.has(key)) {
				const first = result.pages.find((p) => p.key === key);

				first.alsoReachedBy = [...(first.alsoReachedBy || []), how];

				return base;
			}

			seenPages.add(key);

			let file = `${slug(app)}__${slug(`${type}-${base.pageName}`)}.png`;
			let n = 2;

			while (usedShots.has(file)) {
				file = `${slug(app)}__${slug(`${type}-${base.pageName}`)}-${n++}.png`;
			}

			usedShots.add(file);

			await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
			await page.screenshot({path: `${SHOTS}/${file}`});

			result.pages.push({
				...base,
				key,
				screenshot: `screenshots/${file}`,
			});

			return base;
		};

		const listUrl = entry.href;

		const openList = async (url = listUrl) => {
			await go(page, url);

			return page.evaluate(collectActionsInPage);
		};

		// Clicks a tagged control and reports what happened.

		const clickAndSettle = async (selector) => {
			const before = page.url();

			await page.locator(selector).first().click({timeout: 8000});
			await page.waitForTimeout(1500);
			await settle(page, 400);

			return page.url().split('#')[0] !== before.split('#')[0];
		};

		const recordNew = async (type, how, sourceLabel) => {
			const recorded = await record(type, '', how, sourceLabel);

			if (
				!recorded ||
				recorded.classification !== 'AMBIGUOUS' ||
				!/step of a creation flow/.test(recorded.evidence)
			) {
				return recorded;
			}

			try {
				const options = await page.evaluate(optionsInPage);

				if (options.clickable) {
					await clickAndSettle('[data-audit-option]');
				}
				else if (options.links[0]) {
					await go(page, options.links[0].href);
				}
				else {
					return recorded;
				}

				await record(
					type,
					'',
					`${how} > first option`,
					`${sourceLabel} (after chooser)`
				);
			}
			catch (error) {
				result.failures.push({
					how: `${how} > first option`,
					reason: error.message.split('\n')[0],
				});
			}

			return recorded;
		};

		const walkList = async (url, label, depth, isTab = false) => {
			let actions;

			try {
				actions = await openList(url);
			}
			catch (error) {
				result.failures.push({
					how: label,
					reason: `list failed to load: ${error.message.split('\n')[0]}`,
				});

				return;
			}

			const landing = await record(
				'action',
				'',
				label,
				depth === 0 ? 'landing' : 'nested list'
			);

			if (depth === 0 && !isTab) {
				result.landing = landing && {
					classification: landing.classification,
					pageName: landing.pageName,
					portletId: landing.portletId,
					renderCommand: landing.renderCommand,
					rowCount: actions.rowCount,
					url: landing.url,
				};
				result.emptyList = actions.rowCount === 0;
			}

			if (
				depth === 0 &&
				!actions.news.length &&
				!actions.rowKebab &&
				!actions.rowLink
			) {
				try {
					const options = await page.evaluate(optionsInPage);

					for (const option of options.links.slice(0, 2)) {
						const how = `${label} > "${option.label}"`;

						await go(page, option.href);

						const recorded = await record(
							'action',
							'',
							how,
							option.label
						);

						if (
							recorded &&
							recorded.classification === 'NOT_EDIT'
						) {
							const inner = await page.evaluate(optionsInPage);
							const next = inner.links.find(
								(link) =>
									!options.links.some(
										(first) => first.href === link.href
									)
							);

							if (next) {
								await go(page, next.href);
								await record(
									'action',
									'',
									`${how} > "${next.label}"`,
									next.label
								);
							}
						}
					}
				}
				catch (error) {
					result.failures.push({
						how: `${label} > first links`,
						reason: error.message.split('\n')[0],
					});
				}
			}

			let tabs = [];

			if (depth === 0 && !isTab) {
				tabs = await page
					.evaluate(() => {
						const visible = (e) =>
							!!(e.offsetParent || e.getClientRects().length);

						return [
							...document.querySelectorAll(
								'.navbar-underline a.nav-link[href], .nav-underline a.nav-link[href], .navigation-bar a.nav-link[href], .nav-tabs a.nav-link[href]'
							),
						]
							.filter(visible)
							.filter(
								(e) =>
									!e.closest(
										'aside, .control-menu-container, .modal'
									) &&
									!e.classList.contains('active') &&
									/^https?:/.test(e.href)
							)
							.map((e) => ({
								href: e.href,
								label: (e.textContent || '')
									.replace(/\s+/g, ' ')
									.trim(),
							}))
							.filter((tab) => tab.label)
							.slice(0, 8);
					})
					.catch(() => []);
			}

			// New actions.

			let newCount = 0;

			for (
				let i = 0;
				i < actions.news.length && newCount < MAX_NEW;
				i++
			) {
				const creator = actions.news[i];
				const how = `${label} > "${creator.label}"`;

				try {
					if (creator.href) {
						await go(page, creator.href);
						await recordNew(
							/import|export/i.test(creator.label)
								? 'action'
								: 'new',
							how,
							creator.label
						);
						newCount++;
						continue;
					}

					await openList(url);

					const navigated = await clickAndSettle(
						`[data-audit-new="${i}"]`
					);
					const items = navigated
						? null
						: await page.evaluate(openMenuItemsInPage);

					if (!items || !items.length) {
						await recordNew('new', how, creator.label);
						newCount++;
						continue;
					}

					for (const item of items) {
						if (newCount >= MAX_NEW) {
							result.notes.push(
								`${how}: more than ${MAX_NEW} creation options, the rest were skipped`
							);
							break;
						}

						const itemHow = `${how} > "${item.label}"`;
						const type = /import|export/i.test(item.label)
							? 'action'
							: 'new';

						try {
							if (item.href) {
								await go(page, item.href);
							}
							else {
								await openList(url);
								await clickAndSettle(`[data-audit-new="${i}"]`);
								await page.evaluate(openMenuItemsInPage);
								await clickAndSettle(
									`[data-audit-item="${item.index}"]`
								);
							}

							await recordNew(type, itemHow, item.label);
							newCount++;
						}
						catch (error) {
							result.failures.push({
								how: itemHow,
								reason: error.message.split('\n')[0],
							});
						}
					}
				}
				catch (error) {
					result.failures.push({
						how,
						reason: error.message.split('\n')[0],
					});
				}
			}

			// Row actions of the first item.

			let editFound = false;

			if (actions.rowKebab) {
				try {
					await openList(url);
					await page
						.locator('[data-audit-kebab]')
						.first()
						.click({timeout: 8000});
					await page.waitForTimeout(800);

					const items =
						(await page.evaluate(openMenuItemsInPage)) || [];
					const safe = items
						.filter(
							(item) =>
								SAFE_ROW_ACTION.test(item.label) &&
								!UNSAFE.test(item.label)
						)
						.slice(0, MAX_ROW_ACTIONS);

					result.notes.push(
						`${label}: first row actions = ${items.map((item) => item.label).join(', ') || '(none)'}`
					);

					for (const item of safe) {
						const how = `${label} > first row actions > "${item.label}"`;
						const type = /^edit/i.test(item.label)
							? 'edit'
							: 'action';

						try {
							if (item.href) {
								await go(page, item.href);
							}
							else {
								await openList(url);
								await page
									.locator('[data-audit-kebab]')
									.first()
									.click({timeout: 8000});
								await page.waitForTimeout(800);
								await page.evaluate(openMenuItemsInPage);
								await clickAndSettle(
									`[data-audit-item="${item.index}"]`
								);
							}

							const recorded = await record(
								type,
								'',
								how,
								item.label
							);

							if (
								type === 'edit' &&
								recorded &&
								recorded.classification !== 'MODAL'
							) {
								editFound = true;
							}
						}
						catch (error) {
							result.failures.push({
								how,
								reason: error.message.split('\n')[0],
							});
						}
					}
				}
				catch (error) {
					result.failures.push({
						how: `${label} > first row actions`,
						reason: error.message.split('\n')[0],
					});
				}
			}

			// Title link of the first item: an edit page, a detail page, or a nested list.

			if (actions.rowLink) {
				const how = `${label} > first row "${actions.rowLink.label}"`;

				try {
					await go(page, actions.rowLink.href);

					const recorded = await record(
						'edit',
						'',
						how,
						actions.rowLink.label
					);

					if (
						recorded &&
						recorded.classification === 'NOT_EDIT' &&
						depth < 2
					) {
						const nested =
							await page.evaluate(collectActionsInPage);

						if (nested.news.length || nested.rowKebab) {
							await walkList(
								actions.rowLink.href,
								how,
								depth + 1
							);
						}
					}
				}
				catch (error) {
					result.failures.push({
						how,
						reason: error.message.split('\n')[0],
					});
				}
			}
			else if (!editFound && depth === 0 && actions.rowCount === 0) {
				result.notes.push(
					`${label}: list is empty, no Edit page could be opened`
				);
			}

			for (const tab of tabs) {
				await walkList(
					tab.href,
					`${label} > tab "${tab.label}"`,
					0,
					true
				);
			}
		};

		await walkList(listUrl, pathBase, 0);

		const hasEdit = result.pages.some((p) => p.type === 'edit');

		if (
			CREATE &&
			(result.emptyList || MODAL_CREATE.test(entry.label)) &&
			!hasEdit &&
			!NO_CREATE.test(entry.label)
		) {
			const attempt = {
				entry: pathBase,
				ok: false,
				value: 'LPD-118570 audit',
			};

			try {
				const newPage = result.pages.find(
					(p) => p.type === 'new' && p.classification === 'EDIT'
				);
				const actions = await openList(listUrl);

				if (newPage) {
					await go(page, newPage.url);
					attempt.via = newPage.how;
				}
				else if (actions.news.length) {
					await clickAndSettle('[data-audit-new="0"]');

					const items = await page.evaluate(openMenuItemsInPage);

					if (items && items.length) {
						await clickAndSettle(
							`[data-audit-item="${items[0].index}"]`
						);
					}

					await page.waitForTimeout(1500);
					attempt.via = `${pathBase} > "${actions.news[0].label}" (modal)`;
				}
				else {
					throw new Error('no creation action on the list');
				}

				let done = false;

				for (const frame of page.frames().reverse()) {
					const targets = await frame
						.evaluate(fillTargetsInFrame)
						.catch(() => []);

					if (!targets.length) {
						continue;
					}

					for (const target of targets) {
						const value = {
							email: 'lpd118570-audit@example.com',
							screen: 'lpd118570audit',
							text: 'LPD-118570 audit',
							url: 'https://example.com/lpd-118570-audit',
						}[target.kind];

						await frame
							.locator(`[data-audit-fill="${target.index}"]`)
							.fill(value, {timeout: 5000});
					}

					const submitLabel = await frame.evaluate(tagSubmitInFrame);

					if (!submitLabel) {
						continue;
					}

					attempt.submit = submitLabel;
					await frame
						.locator('[data-audit-submit]')
						.first()
						.click({timeout: 8000});
					await page.waitForTimeout(2500);
					await settle(page);
					done = true;
					break;
				}

				if (!done) {
					throw new Error('no fillable form or submit button found');
				}

				const landed = await page
					.evaluate(analyzeInPage)
					.catch(() => null);

				if (
					landed &&
					!landed.modal &&
					landed.url.split('#')[0] !== listUrl.split('#')[0] &&
					landed.url !== (newPage && newPage.url)
				) {
					await record(
						'new',
						'',
						`${attempt.via} > fill name > "${attempt.submit}" (lands on this page)`,
						'after creation'
					);
				}

				const after = await openList(listUrl);

				attempt.ok = after.rowCount > 0;

				if (!attempt.ok) {
					attempt.reason =
						'form was submitted but the list is still empty (validation error or extra required fields)';
				}
			}
			catch (error) {
				attempt.reason = error.message.split('\n')[0];
			}

			result.testData = attempt;

			if (attempt.ok) {
				await walkList(listUrl, pathBase, 0);
			}
		}

		return result;
	};

	let next = 0;

	const worker = async (page) => {
		while (next < queue.length) {
			const entry = queue[next++];
			const started = Date.now();
			let result;

			try {
				result = await Promise.race([
					walkEntry(page, entry),
					new Promise((_, reject) =>
						setTimeout(
							() =>
								reject(
									new Error(
										'entry timed out after 15 minutes'
									)
								),
							900000
						)
					),
				]);
			}
			catch (error) {
				result = {
					entry,
					failures: [
						{
							how: entry.label,
							reason: error.message.split('\n')[0],
						},
					],
					modals: [],
					notEdit: [],
					notes: [],
					pages: [],
				};
			}

			fs.writeFileSync(
				`${DATA}/${slug(entry.area)}--${slug(entry.label)}.json`,
				JSON.stringify(result, null, 1)
			);

			console.log(
				`[${Math.round((Date.now() - started) / 1000)}s] ${entry.area} / ${entry.label}: ${result.pages.map((p) => `${p.classification}:${p.type}:${p.pageName}`).join(' | ') || '-'} (notEdit ${result.notEdit.length}, modals ${result.modals.length}, failures ${result.failures.length})`
			);
		}

		await page.close();
	};

	const pages = [];

	for (let i = 0; i < Math.min(WORKERS, queue.length); i++) {
		pages.push(await newPage());
	}

	await Promise.all(pages.map(worker));
	await browser.close();

	process.exit(0);
}

if (require.main === module) {
	run().catch((error) => {
		console.error(error);
		process.exit(1);
	});
}
else {
	module.exports = {analyzeInPage, classify, go, settle, slug};
}
