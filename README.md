# KomaYomi Online

A static, browser-only edition of [KomaYomi](https://github.com/PayayaKamo/KomaYomi): open a `.mnproj` project, read a chapter in several languages side by side, draw panels, write page and panel notes, and export the result — no server, no install, nothing uploaded.

## Try it

**<https://payayakamo.github.io/KomaYomi-online/>**

Click **Open the demo project** on the landing page to load the three-volume, three-language sample with notes, annotations and note pins. The roughly 68 MB archive is not part of the site: it is downloaded on demand from GitHub, verified (size, ZIP signature, SHA-256) and cached in IndexedDB, so repeat visits and offline use skip the download. You can also open your own `.mnproj` file.

## Run it locally

```bash
pnpm install
pnpm dev        # http://localhost:5173/KomaYomi-online/
```

Other scripts: `pnpm build` (type-check + static build into `dist/`), `pnpm preview` (serve the production build).

Run `pnpm test` for the Playwright browser tests. They use installed Google Chrome by default and start a Vite server on port 5193. The tests use small local projects and do not download the demo.

| Browser | Preparation | Environment for `pnpm test` |
| --- | --- | --- |
| Google Chrome | Install Chrome | Default |
| Microsoft Edge | Install Edge | `PLAYWRIGHT_CHANNEL=msedge` |
| Chromium | `pnpm exec playwright install chromium` | `PLAYWRIGHT_CHANNEL=chromium` |
| Firefox | `pnpm exec playwright install firefox` | `PLAYWRIGHT_BROWSER=firefox` |
| WebKit | `pnpm exec playwright install webkit` | `PLAYWRIGHT_BROWSER=webkit` |

Set these variables in the current shell. WebKit exercises the browser engine used by Safari. Check native file pickers and downloads separately on Apple devices.

Run `pnpm test tests/offline.spec.ts` to check offline reopening and upgrades. This test builds two production versions and serves them under the Pages subpath on a temporary local port.

## The KomaYomi ecosystem

KomaYomi ships in four forms that share the same `.mnproj` project format, so a project opened in one form can be exported and opened in another:

| Repository | Role |
| --- | --- |
| [KomaYomi](https://github.com/PayayaKamo/KomaYomi) | The full desktop edition (Electron + local server): folder scanning, automatic panel detection, backups, storage providers, plugins. |
| [KomaYomi-online](https://github.com/PayayaKamo/KomaYomi-online) | This repository — a pure browser edition. No server, no install; a deliberate subset of the desktop edition. |
| [KomaYomi-mobile](https://github.com/PayayaKamo/KomaYomi-mobile) | The React Native mobile edition for reading on phones and tablets. |
| [KomaYomi-docs](https://github.com/PayayaKamo/KomaYomi-docs) | The documentation site, generated automatically by CI from the desktop repository. |

## What it can do

- **Open `.mnproj` projects** — both `packaged` projects (images inside the archive) and `reference` projects (paths only). Attach the image folder during import or link it later.
- **Resume reading** from the home page or **File → Recent**. The reader follows the saved page order and skips excluded pages and hidden chapters, including at volume boundaries.
- **Bookmarks and review** let you revisit a page or panel, recall its meaning before showing notes, and compare editions side by side.
- **Compare view** — several languages side by side, zoom and alignment helpers. Pages without panels are shown in full. On touch screens, switch languages using the tabs shared with Original view.
- **Original view** — the untouched page image per language, with wheel zoom, drag and linked panes.
- **Panel detail** — step through panels and pages, with the crop, notes and annotations for one panel. Panel steps skip pages without panels. Page steps and the `[` and `]` keys visit every visible page in the main reader.
- **Panel workbench** — inspect, move, resize, add and delete panels by hand; edit coordinates; reorder and group panels.
- **Notes** — search page and panel notes by text, category, `#tag`, page or source. Group results by chapter, page, panel, date, tag or source and download vocabulary as UTF-8 CSV.
- **Read mode** — browse, search and export reading material while project edits, replacement and image linking are disabled.
- **Annotations** — draw on a single language or share marks across languages. Clearing a language also removes shared marks in that language, with confirmation.
- **Export** — generate self-contained HTML with aligned panel crops, note images and source links, or export PNGs of a page, panel or collage. Each language shows its own marks and shared annotations.
- **Save** the open project back to `.mnproj`, packaged (with images) or reference (structure and notes only).

## Details

### Read offline

Open [KomaYomi Online](https://payayakamo.github.io/KomaYomi-online/) while connected and wait for **Ready for offline reading in this browser** on the home screen. Import your project and link any missing images before going offline. You can then revisit the same URL or open the installed app in the same browser profile. The first demo download needs a connection.

The service worker caches only this build's HTML, JavaScript, CSS, manifest and icons. Projects and the optional demo archive stay in IndexedDB. Clearing site data or browser storage eviction can remove offline files, so keep a downloaded copy of your work.

When a complete update is ready, finish edits, save notes and choose **Reload**. Other tabs keep their current work until you reload them. Closing all tabs also lets the next visit use the new version. An incomplete update leaves the previous build in place.

To check locally, run `pnpm build` followed by `pnpm preview` and open the displayed localhost URL. Offline installation is enabled for production builds served over HTTPS or localhost. The development server skips registration.

### How data is stored

- **Reading progress** lives in this browser's local storage for the current workspace. It remembers the last page per chapter, the view, selected panel, language preferences and overlay setting. Reimporting a file starts a new workspace. Reading progress stays out of the downloaded archive.
- **Everything stays in the browser.** Project data lives in IndexedDB, images are object URLs, and exports are downloads. Every change is written back into the same `.mnproj` document model the desktop and mobile editions use.
- **Your data lives in this browser.** Notes and panel edits are written to IndexedDB. Clearing site data, using a different browser or a private window means starting over.
- **Download the project before switching devices.** The File menu (or the project dialog) can export a packaged `.mnproj` that you can open anywhere.
- **Saving a page and downloading a project are separate actions.** Autosave finishes before navigation. In confirm mode the app asks before saving pending edits. Use **File → Save as project** (`Ctrl+Shift+S`) to download the latest project. Opening another project replaces the browser workspace after a successful import. A failed write leaves the previous workspace intact.
- **One workspace is shared across tabs.** If another tab imports a different project, an older tab will reject page writes to prevent mixing projects. Copy any unsaved edits before reloading that tab.

### Review bookmarked pages and panels

Press **B** to bookmark the selected panel or, with no selection, the current page. Press **B** again to remove it. The panel detail view also has a bookmark button. Open **Bookmarks** in the toolbar or press **Shift+B** to save a whole page even when a panel is selected, name bookmarks, search them, or jump back to a drawing.

Choose **Review due** or **Review all** to practise the filtered results. Try recalling the meaning from the artwork, then select **Show notes**. Panel cards show that panel's notes. Whole-page cards include all notes on the page. Use the language buttons to switch editions or **Side by side** to compare them.

**Again** keeps a card due today and lets you retry it at the end of the round. **Remembered** schedules the next review after 1, 3, 7, 14, then 30 calendar days. Practising early keeps the current due date. Bookmarks and progress are stored in this browser for each project import, including in read mode. They are separate from the downloaded `.mnproj`. Reimporting a project starts a new set.

### Export vocabulary

Open **Notes → Overview / search**, filter the results and choose **Export vocabulary CSV**. Use the first line of a Vocabulary note for the term and subsequent lines for its definition. The preview shows up to 800 notes. The CSV includes every matching saved Vocabulary note, along with tags, the original page and panel numbers, and source details. In confirm mode, save pending changes before exporting. Notes on hidden pages remain searchable, with page jumps disabled.

### Link missing images

Open **File → Open project file** (`Ctrl+O`) and choose **Link missing images** in the current project summary. Select the original folder with its subfolders intact. Matching fills empty image slots and keeps existing images, notes and panels. You can repeat this for separate folders. Ambiguous matches stay unlinked.

If images are missing, download a reference project to keep the image paths, notes and page settings. After all listed images are linked, you can include them in a packaged download. Older browser workspaces may lack the original image list. Download any edits before reopening the original file.

### What the online edition can't do

- **No folder scanning or library building from disk** — those need filesystem access; the UI hides them.
- **No automatic panel detection** — draw panels by hand instead.
- **No WebDAV, backups, scheduled jobs, plugins or template exchange files** — all local-only.
- **No disk storage** — projects live in this browser's IndexedDB rather than on your disk.
- **Read mode is a front-end guard, not a security boundary** — it blocks every write path in the UI, but there is no server to enforce it.

### Repository layout

```text
src/                 React UI (copied from KomaYomi, trimmed for the static edition)
  api.ts             API-shaped facade implemented entirely in the browser
  static/db.ts       IndexedDB stores: workspace metadata, page documents, images
  static/projectStore.ts  .mnproj import/export, library building, object URLs
  static/exportHtml.ts    self-contained HTML export
  components/        Sidebar, CompareTab, PanelsTab, NotesPanel, dialogs…
shared/              Types, schema migrations, Markdown and panel-ordering helpers
```

The online UI shares the desktop project format and implements reading, editing and export inside the browser. The static API reports unsupported desktop operations with `OnlineUnsupportedError`.

### Deployment

`.github/workflows/deploy.yml` builds on every push to `main` and publishes `dist` with the official GitHub Pages actions. One-time setup in the repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

The build is configured for the `/KomaYomi-online/` sub-path in `vite.config.ts`, which is what GitHub Pages uses for a project site. Change `base` there if you deploy under a different path on the same origin. Deploy the entire `dist/` directory, including the generated `sw.js`, without modifying the built files. The service worker checks each file against its build hash before activation.

### License

Released under the [MIT License](LICENSE), same as [KomaYomi](https://github.com/PayayaKamo/KomaYomi).
