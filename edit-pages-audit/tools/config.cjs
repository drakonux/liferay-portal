// Shared settings for the audit scripts. Override them with environment variables:
//   DXP_URL       base URL of the DXP to walk (default http://localhost:8080)
//   DXP_USER      admin login (default test@liferay.com)
//   DXP_PASSWORD  admin password (default test)
//   LIFERAY_REPO  liferay-portal checkout, used to find Playwright and for the static pass
//                 (default: the folder that contains edit-pages-audit)

const fs = require('fs');
const path = require('path');

const OUT = path.resolve(__dirname, '..').replace(/\\/g, '/');
const REPO = (process.env.LIFERAY_REPO || path.resolve(OUT, '..')).replace(
	/\\/g,
	'/'
);
const BASE = (process.env.DXP_URL || 'http://localhost:8080').replace(
	/\/$/,
	''
);

const loadPlaywright = () => {
	for (const id of [
		'@playwright/test',
		`${REPO}/modules/node_modules/@playwright/test`,
		'playwright',
	]) {
		try {
			return require(id);
		}
		catch (error) {
			if (error.code !== 'MODULE_NOT_FOUND') {
				throw error;
			}
		}
	}

	throw new Error(
		`Playwright not found. Run "yarn install" in ${REPO}/modules or "npm install playwright" in ${OUT}, then "npx playwright install chromium".`
	);
};

module.exports = {
	BASE,
	OUT,
	PASSWORD: process.env.DXP_PASSWORD || 'test',
	REPO,
	STATE: `${OUT}/tools/.state.json`,
	USER: process.env.DXP_USER || 'test@liferay.com',
	get chromium() {
		return loadPlaywright().chromium;
	},
	requireState() {
		if (!fs.existsSync(`${OUT}/tools/.state.json`)) {
			throw new Error('Not signed in. Run "node tools/login.cjs" first.');
		}
	},
};
