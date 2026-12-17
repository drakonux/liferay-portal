# Running the Audit

These scripts build the LPD-118570 inventory of edit and action pages. They walk a running DXP with Playwright (headless Chromium, 1440x900), classify every page they open, and write `pages.csv`, `index.html`, `README.md` and `screenshots/` one folder up.

They never touch product code. They only read the repo and drive a browser.

## Requirements

- Node 18 or later.
- A liferay-portal checkout with `edit-pages-audit` at its root. Otherwise set `LIFERAY_REPO`.
- Playwright. The scripts use the one in `modules/node_modules`. Install Chromium once:

	```bash
	node modules/node_modules/@playwright/test/cli.js install chromium
	```

- A running DXP with the `LPD-88120` feature flag on, and an admin user.

## Run Everything

```bash
node edit-pages-audit/tools/run.cjs
```

It takes about 20 minutes. Open `edit-pages-audit/index.html` when it ends.

| Option | Effect |
| --- | --- |
| `--create` | Create one test item named "LPD-118570 audit" where a list is empty, so its Edit page can be opened. Without it the walk is read-only. |
| `--clean` | Delete the previous screenshots and browser results first. Use it on a different DXP or database. |
| `--skip-static` | Reuse `tools/static.json` instead of scanning the repo again. |
| `--workers 3` | Number of parallel browser pages. |

| Variable | Default |
| --- | --- |
| `DXP_URL` | `http://localhost:8080` |
| `DXP_USER` | `test@liferay.com` |
| `DXP_PASSWORD` | `test` |
| `LIFERAY_REPO` | The folder that contains `edit-pages-audit` |

Results depend on the data in the DXP: the walk opens the first row of each list, so a different database gives different Edit pages.

Even without `--create`, the CMS saves a draft ("Untitled Asset") each time a "New" editor opens.

## Steps

`run.cjs` runs these in order. Each one can also run on its own.

| Script | What it does |
| --- | --- |
| `static-pass.mjs <repo> <out>` | Scans JSPs and render commands for Back, submit and form signals. Writes `static.json`. |
| `panel-apps.mjs <repo> <out>` | Lists every `PanelApp` with its category and portlet ID. Writes `panel-apps.json`. |
| `login.cjs` | Signs in and saves the session to `.state.json`. `run.cjs` deletes it at the end. |
| `crawl.cjs` | Walks Control Panel, Site Admin and the Page Editor: landing, tabs, New options, first row and its safe actions. One JSON per entry in `browser/`. |
| `extra-entries.cjs` | Finds the Applications, Commerce, personal menu and CMS entries. |
| `crawl.cjs --entries <file>` | Walks the entries of one of those files. Add `--allow-no-control-menu` for the CMS, whose pages do not render the Control Menu. |
| `cms-merge.cjs` | Merges the CMS results into one app, so an editor reached from several lists is one row. |
| `crawl-targeted.cjs [flow...]` | Flows that need their own data: `fragments`, `page-templates`, `objects`, `channels`, `options`, `products`, `inventory`. It creates that data. |
| `capture-rejected.cjs` | Takes a screenshot of every page the walk classified as not edit. Writes `rejected.json`. |
| `build.cjs` | Merges everything into `pages.csv`, `index.html` and `README.md`. Needs no DXP. |

To walk only some entries: `node tools/crawl.cjs --only "Blogs,Web Content"`.

## How a Page Is Classified

The rules are in `classify()` in `crawl.cjs`.

- **EDIT**: full page with a submit button (Save, Publish and similar), or the Page Editor.
- **AMBIGUOUS**: a submit button on a settings screen, a read-only form, or a multi-step flow.
- **Not edit**: no submit button. These go to the "Rejected by the crawler" section, not to `pages.csv`.
- **Modal**: pop-up URL or no Control Menu. Excluded.

Unsafe row actions (Delete, Publish, Deactivate and similar) are never clicked. See `SAFE_ROW_ACTION` and `UNSAFE` in `crawl.cjs`.

## Review Mode

`index.html` is self-contained apart from `screenshots/`. Decisions (Adopt, Don't adopt, Unsure) are saved in the browser's local storage, so each person has their own. Use Export CSV to share them and Import CSV to load someone else's.