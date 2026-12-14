# tiger screen shot: what is customized here

Fork of dotnetdreamer/open-screenshot-generator (MIT), customized for one
person's store release workflow. Upstream stays the base; everything personal
lives in this folder or is listed below, so merging upstream updates stays easy.

The display name is **tiger screen shot**, including its lowercase spelling.
The editor, About dialog, desktop windows and generated credits use that name.
About and the root README credit the original project and its author; `LICENSE`
keeps the original MIT notice. Existing database names, preference keys, cloud
folder names, project markers, CLI package names and desktop identifiers remain
compatible. The Website publisher also accepts the old repository description
when completing an interrupted publish. This rebrand does not publish an app,
change store publisher identities or create a desktop release.

The rename passed the root typecheck and static build, the existing 779 unit
tests, and the 50-test Website suite including the new legacy-publish case.
The Chromium web and desktop-IPC checks passed 18 cases, with two platform
skips. They cover the new title and About credit, source and desktop-release
links, and branded notification text using mocked HTTP. Evidence is under
`/workspace/tiger-brand-artifacts/`. Native installer builds were not run.

## 1. Taiga templates (pick the base style per app)

Two templates in `public/data/projects/`, registered under the **Taiga Custom**
tab in `src/lib/templateCategories.ts`:

| File | Base style | When |
| --- | --- | --- |
| `taiga-md3.json` | Material Design 3 (baseline roles: primary `#6750A4`, primaryContainer `#EADDFF`, surface `#FEF7FF`, onSurface `#1D1B20`) | The app itself is Material Design 3 |
| `taiga-glass.json` | Simple Glass (deep navy `#0B1E3A` to `#1D3A5F`, soft blue white text, glass panels) | The app itself is Simple Glass |

Layout, artboards (5, iPhone size) and Japanese copy are identical in both, so
switching the base style never changes the story. Headlines are placeholders in
Japanese; replace them with the app's real copy. Font is Noto Sans JP.
Preview strips live in `public/data/projects/previews/taiga-*.png`.

After adding or renaming a template, run `npm run gen:ai-catalog` so the AI
agent catalog stays in sync (upstream CONTRIBUTING rule).

## 2. store_listing_pack integration

`taiga/render_to_pack.py` builds and runs this checkout's CLI (`fill`, `render`,
`verify`). It reads this checkout's template catalog and places verified PNGs
into the pack layout used by the store_listing_pack skill:

```
~/workspace/store-packs/<app-slug>/<version>/02_images/screenshots/<store>/<device>/
```

Install the root and CLI dependencies with `npm ci` and `npm ci --prefix cli`.
Use Node 20.12+ and Python 3.10+. Build the local editor with `npm run build`,
or start this checkout with `npm run dev` and pass its local URL:

```bash
python3 taiga/render_to_pack.py --app-slug my-app --version 1.0.0 \
  --shots ./shots --template taiga-md3.json --store apple --device iphone \
  --editor-url http://127.0.0.1:9002
```

`taiga-md3`, `taiga-md3.json` and `template_taiga-md3` name the same template.
Use `taiga-glass` for the other style. With no template flag, the script uses
`defaultTemplate` from `taiga-defaults.json`. It exports the template's Japanese
and English text by default. `--locales ja` or `--locales en-US` selects one
language; the template must contain every language requested. The script does
not translate copy. Read the template text and replace its placeholders before
preparing a release.

| Store | Device | Output size |
| --- | --- | --- |
| `apple` | `iphone` (default) | 1206 × 2622 |
| `apple` | `ipad` | 2064 × 2752 |
| `google-play` | `android` (default), `phone` | 1080 × 1920 |
| `google-play` | `tablet-7` | 1080 × 1920 |
| `google-play` | `tablet-10` | 1440 × 2560 |

Unknown devices and combinations from different stores stop before rendering.
Apple and Google Play rules apply to the selected output, including image
counts for each language. `--pack-root <directory>` overrides the pack root.

Each run uses a fresh work directory. Only PNGs named by that run's render
manifest enter the pack. The script checks their names, sizes and language
counts, then verifies a staged copy. A successful run replaces the selected
store/device directory and writes `osg.manifest.json` there with image hashes,
the CLI and template hashes, and the verification result. Other devices and
versions stay in place. Failed rendering or validation keeps the existing
image directory. Runs that publish to the same app/version hold a lock while
checking and replacing its images.

### The listing StoreGate reads

The same PNGs are also copied into the folder and language layout StoreGate
reads, and listed in `07_submission/image-manifest.json`:

```
02_images/screenshots/<store>/<slot>/<language>/<file>.png
```

| Store | Device | Slot | Language folder |
| --- | --- | --- | --- |
| `apple` | `iphone` | `iphone-medium` | the language code, such as `ja`, `en-US` |
| `apple` | `ipad` | `ipad` | the language code |
| `google-play` | `android`, `phone` | `phone` | Google Play's code: `ja` is `ja-JP`, `en-US` stays |
| `google-play` | `tablet-7`, `tablet-10` | the same name | Google Play's code |

- 1206 x 2622 is a Dynamic Island medium size, so StoreGate's convention puts it
  in `iphone-medium`. StoreGate's `iphone` folder is for the large sizes, which
  this script does not produce. The old `apple/iphone/` device folder is still
  written, but StoreGate does not read it because the manifest does not list it.
- Each manifest entry has `file`, `width`, `height`, `bytes`, `sha256`, `locale`
  and `order`. The order is the number the editor puts in the file name
  (`ja_01_...`), 1 to 10 and unique within a language.
- Each entry also has `osg`: `board` (the board's place in the project), `baseLocale` and `language` (the editor's language code, which differs from `locale` on Google Play), and `texts`, the text on that board in that language as `{id, text, fontFamily}`. A language other than the base one also gets `inherited`: true when it has no text of its own for that element and shows the base language's text. An element hidden in a language is left out. `fontFamily` is the font the project declares; the editor can swap in another font by script when it renders, so it is not a measured font. StoreGate reads entries by name and ignores `osg`, so it is there for checks on untranslated text and on fonts that lack a language's characters, not for any check that exists yet.
- An existing manifest is read first and kept. Only the entries of this slot and
  these languages are replaced, other entries and other keys stay, and the old
  file is saved beside it as `image-manifest.json.<hash>.bak`. A manifest that
  cannot be read stops the run before anything is replaced.
- Other language folders in the same slot, such as pictures StoreGate imported,
  are left as they are.
- A language with no Google Play code stops the run before it renders. Only `ja`
  and `en-US` are mapped, in `PLAY_LOCALES` in `render_to_pack.py`.
- The listing folder is replaced before the device folder, and the manifest is
  written last. If a run stops in between, the new pictures can be in place
  without being listed. StoreGate ignores unlisted files, so run it again.

With `--validate`, the script also runs the configured `validate_pack.py` on a
staged copy of the entire pack before replacing images. A missing validator or
a failing pack check stops the run. Prepare any other files that validator
requires in the pack first. Without `--validate`, the script checks the images
and does not claim the rest of the store listing is complete.

Screenshots must be real screens of the app. The script places the shots you
give it into the template and does not capture an app or upload store files.
The editor and catalog stay local; external fonts and artwork must already be
in the build or cache for this offline render.

## 3. House defaults

- Base locale is Japanese: `DEFAULT_BASE_LOCALE = 'ja'` in
  `src/lib/i18n/locales.ts` (upstream default is `en-US`). Additional locale
  prepared by default: `en-US`.
- Projects stay local by default. Cloud save, live collaboration and direct
  store uploads are opt in per project, never on by default.
- The shared record of these defaults is `taiga/taiga-defaults.json`; scripts
  read it instead of hardcoding values.

## Upstream sync

`upstream` remote points at dotnetdreamer/open-screenshot-generator. Merge
upstream `main` into this fork's `main`; conflicts are expected to be limited
to `src/lib/i18n/locales.ts` (one line) and `src/lib/templateCategories.ts`
(the Taiga Custom entry).
