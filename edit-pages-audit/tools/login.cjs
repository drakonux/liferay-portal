// Signs in to the DXP and saves the session to tools/.state.json for the other scripts.
// Usage: node tools/login.cjs      (see tools/config.cjs for DXP_URL, DXP_USER and DXP_PASSWORD)

const {BASE, OUT, PASSWORD, STATE, USER, chromium} = require('./config.cjs');

(async () => {
	const browser = await chromium.launch();
	const context = await browser.newContext({
		viewport: {height: 900, width: 1440},
	});
	const page = await context.newPage();

	await page.goto(`${BASE}/c/portal/login`, {waitUntil: 'domcontentloaded'});
	await page.fill('#_com_liferay_login_web_portlet_LoginPortlet_login', USER);
	await page.fill(
		'#_com_liferay_login_web_portlet_LoginPortlet_password',
		PASSWORD
	);
	await Promise.all([
		page.waitForLoadState('networkidle').catch(() => {}),
		page.click(
			'#_com_liferay_login_web_portlet_LoginPortlet_loginForm button[type=submit]'
		),
	]);
	await page.waitForTimeout(2000);

	if (
		!(await page.evaluate(
			() => window.themeDisplay && themeDisplay.isSignedIn()
		))
	) {
		await page.screenshot({path: `${OUT}/tools/login-failed.png`});
		console.error(
			`Could not sign in to ${BASE} as ${USER}. Set DXP_USER and DXP_PASSWORD. See tools/login-failed.png.`
		);
		process.exit(1);
	}

	await context.storageState({path: STATE});
	console.log(`signed in to ${BASE} as ${USER}`);
	await browser.close();
})();
