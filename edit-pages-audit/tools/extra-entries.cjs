// Finds the entries that are not in the Control Panel or Site Admin menus:
// Applications and Commerce (Global Menu), the user personal menu, and the CMS site.
// Writes tools/extra-entries.json, tools/personal-entries.json and tools/cms-entries.json.
// Usage: node tools/extra-entries.cjs [--create]
//   --create  the CMS asks for a first space before it shows anything; create one named "LPD-118570 CMS audit"

const fs = require('fs');
const {BASE, OUT, STATE, chromium, requireState} = require('./config.cjs');

const CREATE = process.argv.includes('--create');
const SPACE = 'LPD-118570 CMS audit';

(async () => {
	requireState();

	const browser = await chromium.launch();
	const context = await browser.newContext({
		storageState: STATE,
		viewport: {height: 900, width: 1440},
	});
	const page = await context.newPage();
	const open = async (url) => {
		await page.goto(url.startsWith('http') ? url : BASE + url, {
			waitUntil: 'domcontentloaded',
		});
		await page
			.waitForLoadState('networkidle', {timeout: 20000})
			.catch(() => {});
		await page.waitForTimeout(1000);
	};
	const write = (name, entries) => {
		fs.writeFileSync(
			`${OUT}/tools/${name}`,
			JSON.stringify(entries, null, 1)
		);
		console.log(
			`${name}: ${entries.length} entries (${entries.map((e) => e.label).join(', ')})`
		);
	};

	// Applications and Commerce

	const extra = [];

	for (const [area, url] of [
		[
			'other (Applications)',
			'/group/control_panel/manage?p_p_id=com_liferay_applications_home_web_internal_portlet_ApplicationsHomePortlet',
		],
		[
			'other (Commerce)',
			'/group/control_panel/manage?p_p_id=com_liferay_commerce_home_web_internal_portlet_CommerceHomePortlet',
		],
	]) {
		await open(url);

		const items = await page.evaluate(() => {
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

		extra.push(
			...items
				.filter((item) => !/^home$/i.test(item.label))
				.map((item) => ({area, ...item}))
		);
	}

	write('extra-entries.json', extra);

	// Personal menu: only the entries that open a Control Panel application. My Profile and My Dashboard are site pages.

	await open(
		'/group/control_panel/manage?p_p_id=com_liferay_users_admin_web_portlet_UsersAdminPortlet'
	);
	await page.locator('[data-qa-id=userPersonalMenu]').first().click();
	await page.waitForTimeout(1500);

	const personal = await page.evaluate(() =>
		[
			...document.querySelectorAll(
				'.dropdown-menu.show a[href*="control_panel/manage"]'
			),
		].map((a) => ({
			area: 'other (Personal menu)',
			group: '',
			href: a.href.replace(/&p_p_auth=[^&]*/, ''),
			label: a.textContent.replace(/\s+/g, ' ').trim(),
		}))
	);

	write('personal-entries.json', personal);

	// CMS

	const cms = [];

	await open('/web/cms/home');

	if (page.url().includes('/new-space') && CREATE) {
		await page.locator('input[name=name]').fill(SPACE);
		await page.getByRole('button', {name: 'Continue'}).click();
		await page.waitForTimeout(3000);
		console.log(`created test data: CMS space "${SPACE}"`);
		fs.writeFileSync(
			`${OUT}/tools/cms-testdata.json`,
			JSON.stringify(
				[
					{
						entry: 'other (CMS) > CMS',
						ok: true,
						submit: 'Continue',
						value: SPACE,
						via: 'CMS > Add Space wizard',
					},
				],
				null,
				1
			)
		);
		await open('/web/cms/home');
	}

	if (page.url().includes('/new-space')) {
		console.log(
			'CMS: no space exists, so only the Add Space page is reachable. Run again with --create to create one.'
		);
	}
	else if (!page.url().includes('/web/cms')) {
		console.log(`CMS: not available on this DXP (landed on ${page.url()})`);
	}
	else {
		const links = await page.evaluate(() =>
			[...document.querySelectorAll('a[href*="/web/cms/"]')]
				.filter(
					(a) =>
						new URL(a.href).pathname.startsWith('/web/cms/') &&
						!new URL(a.href).search &&
						a.closest(
							'aside, nav, [class*=sidebar], [class*=product-menu]'
						) &&
						!a.closest('#main-content, .dropdown-menu')
				)
				.map((a) => ({
					href: a.href,
					label: a.textContent.replace(/\s+/g, ' ').trim(),
				}))
		);

		for (const link of links) {
			const space = /\/e\/space\//.test(link.href);

			if (
				!cms.some((e) => e.href === link.href) &&
				!(space && cms.some((e) => e.label === 'CMS Space'))
			) {
				cms.push({
					area: 'other (CMS)',
					group: '',
					href: link.href,
					label: space
						? 'CMS Space'
						: `CMS ${link.label.replace(/ \(\d+\)$/, '')}`,
				});
			}
		}

		await open('/web/cms/all-spaces');

		const toggle = page
			.locator('table tbody tr, .dnd-tbody .dnd-tr')
			.first()
			.locator('button.dropdown-toggle, button[aria-label*=Actions]')
			.last();

		if (await toggle.count()) {
			await toggle.click();
			await page.waitForTimeout(800);

			const settings = await page.evaluate(() => {
				const a = document.querySelector(
					'.dropdown-menu.show a[href*="space-settings"]'
				);

				return a && a.href;
			});

			if (settings) {
				cms.push({
					area: 'other (CMS)',
					group: '',
					href: settings,
					label: 'CMS Space Settings',
				});
			}
		}
	}

	if (page.url().includes('/web/cms')) {
		cms.push({
			area: 'other (CMS)',
			group: '',
			href: `${BASE}/web/cms/new-space`,
			label: 'CMS Add Space',
		});
	}

	write('cms-entries.json', cms);

	await browser.close();
})();
