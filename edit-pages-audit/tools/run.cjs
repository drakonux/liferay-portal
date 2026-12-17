// Runs the whole audit: static pass, browser pass, rejected captures and the report.
// Usage: node tools/run.cjs [--create] [--clean] [--skip-static] [--workers 3]
// See tools/README.md.

const {spawnSync} = require('child_process');
const fs = require('fs');
const {BASE, OUT, REPO, STATE} = require('./config.cjs');

const has = (flag) => process.argv.includes(`--${flag}`);
const workers = has('workers')
	? process.argv[process.argv.indexOf('--workers') + 1]
	: '3';
const create = has('create') ? ['--create'] : [];

const run = (label, script, ...args) => {
	console.log(`\n=== ${label}`);

	const {status} = spawnSync(
		process.execPath,
		[`${OUT}/tools/${script}`, ...args],
		{cwd: OUT, stdio: 'inherit'}
	);

	if (status !== 0) {
		console.error(
			`"${label}" failed (exit ${status}). Fix it and run again.`
		);
		process.exit(status || 1);
	}
};

console.log(
	`DXP: ${BASE}\nRepo: ${REPO}\nTest data: ${create.length ? 'will be created where a list is empty' : 'none (read-only walk)'}`
);

if (has('clean')) {
	for (const target of [
		'screenshots',
		'tools/browser',
		'tools/rejected.json',
		'tools/summary-run1.json',
		'tools/testdata-trials.json',
		'tools/cms-testdata.json',
	]) {
		fs.rmSync(`${OUT}/${target}`, {force: true, recursive: true});
	}

	console.log('removed the previous screenshots and browser results');
}

if (!has('skip-static') || !fs.existsSync(`${OUT}/tools/static.json`)) {
	run(
		'Static pass over the repo',
		'static-pass.mjs',
		REPO,
		`${OUT}/tools/static.json`
	);
	run('Panel apps', 'panel-apps.mjs', REPO, `${OUT}/tools/panel-apps.json`);
}

try {
	run('Sign in', 'login.cjs');
	run(
		'Control Panel, Site Admin and Page Editor',
		'crawl.cjs',
		'--workers',
		workers,
		...create
	);
	run(
		'Find Applications, Commerce, personal menu and CMS entries',
		'extra-entries.cjs',
		...create
	);
	run(
		'Applications and Commerce',
		'crawl.cjs',
		'--workers',
		workers,
		'--entries',
		'tools/extra-entries.json',
		...create
	);
	run(
		'Personal menu',
		'crawl.cjs',
		'--workers',
		workers,
		'--entries',
		'tools/personal-entries.json'
	);
	run(
		'CMS',
		'crawl.cjs',
		'--workers',
		workers,
		'--entries',
		'tools/cms-entries.json',
		'--allow-no-control-menu'
	);
	run('Merge CMS results', 'cms-merge.cjs');

	if (create.length) {
		run('Targeted flows that need their own data', 'crawl-targeted.cjs');
	}

	run(
		'Screenshots of the rejected pages',
		'capture-rejected.cjs',
		'--allow-no-control-menu'
	);
}
finally {
	fs.rmSync(STATE, {force: true});
}

run('Build pages.csv, index.html and README.md', 'build.cjs');

console.log(`\nDone. Open ${OUT}/index.html`);
