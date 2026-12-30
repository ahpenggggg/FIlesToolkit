# FileToolkit

On-device tools for tidying a phone, in one React Native / Expo app (Android and iOS). It combines DupeSweep (Duplicates, Compress video) and FolderRenamer (Folder names, File names), plus Storage analyser, System cleaner and Archives. Compress video, Compress images, Storage analyser, System cleaner and Archives are Android only. Nothing leaves the phone.

| Tool | What it does |
|---|---|
| **Duplicates** | Finds photos and videos that are ≥ 80% similar (adjustable), including rotated or mirrored photos and, on Android, videos with the same sound (re-encoded, trimmed or cut-down copies; see [how matching works](#duplicates-how-matching-works-android)), plus exact copies (identical file content, found even when a picture is too dark or plain to compare by look) on Android; keeps the best copy of each group and pre-selects the rest for Trash. Copies named exactly `{ALLCAPS}_{number}` as File Renamer writes them: letters with no lower case, one underscore, digits (`BALI_00001.jpg`, `IMG_00862.jpg`, `IMG陈金品_123.jpg`, since Chinese has no lower case; not `bali_001.jpg`, `IMG_FB_123.jpg` or `FBGRP~28.jpg`), are never pre-selected, so they only go if you tick them. When several copies have such names, an ordinary word is kept over a camera or app word (`ISABE_123` over `VID_123`); the others stay unticked too. Any other name you gave (`Sunset.jpg`) is kept over camera or app names (`IMG_1234.jpg`); if you delete it and keep another copy, the kept copy takes its name (Android). Each copy shows its file name and date. On Android, *Compare* picks [within or across folders](#duplicates-within-or-across-folders-android). |
| **Compress video** (Android) | Re-encodes videos with one *High quality* preset (original resolution and frame rate, RF 24, preset medium) in H.265 (x265, default) or H.264 (x264), in the background with a progress notification. |
| **Compress images** (Android) | Shrinks PNG and JPEG files losslessly, in place: PNGs with [oxipng](https://github.com/oxipng/oxipng), photos with mozjpeg's `jpegtran`. Every pixel, the date, location, colour profile, HDR gain map and other metadata stay as they were, and each result is checked against the original before it replaces it. Optionally resizes photos over 2560 px, strips metadata (keeping the date) or drops HDR gain maps. |
| **Storage analyser** (Android) | Shows what fills the storage: space used and free, how much each kind of file takes (videos, photos, audio, documents, archives, installers, other, and what apps and the system keep out of sight), folders by size to drill into, and the largest files. Read only; its *Free up space* card opens a cleaner (pick one when there are several) or the tool for the biggest kind of file. |
| **System cleaner** (Android) | Finds and deletes files nothing uses any more: leftovers of removed apps, expired Trash, unfinished saves and downloads, leftover APK installers, computer leftovers, logs, backup copies, empty files and folders, and (when turned on) everything still in Trash, which it can also **restore** under the files' own names. Anything over 50 MB is listed to check first. Results show as a list or as thumbnails. |
| **Huawei cleaner** (Android) | A file explorer for deleting: browse any folder, tick files and folders, delete them for good. The hidden Trash copies HarmonyOS leaves of what was deleted (`..trashed-<expiry>-name.hwbk`) are deleted with them, and a folder's existing copies can be selected in one tap. The button beside the search box switches between a list and thumbnails, Trash copies included. |
| **Folder names** | Renames each child folder of a picked folder from its photo and video count, e.g. `1V20P` or `JAMES_22V21P`. |
| **File names** | Groups files with look-alike names so each group can be renamed in one go: `NAME_00001.jpg`, `NAME_00002.mp4`, … The name is always in capitals, whatever is typed (`bali` → `BALI_00001`). |
| **Special renamer** | Renames the files in a folder to their release code only: `[TANP-035] [ENGLISH SUBTITLE] … - ROSHY.TV.mp4` → `TANP-035.mp4`, `FC2-PPV-4949997 Half price….mp4` → `FC2-PPV-4949997.mp4`. |
| **Archives** (Android) | Creates ZIPs from files and folders, with an AES-256 password and/or split into parts; extracts ZIP (incl. split and password), RAR 4/5 (incl. password and multi-part) and 7Z. |

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/home.jpg" width="200" alt="Home screen"><br><sub>Home</sub></td>
    <td align="center"><img src="docs/screenshots/duplicates.jpg" width="200" alt="Duplicates"><br><sub>Duplicates</sub></td>
    <td align="center"><img src="docs/screenshots/compress.jpg" width="200" alt="Compress video"><br><sub>Compress video</sub></td>
    <td align="center"><img src="docs/screenshots/cleaner.jpg" width="200" alt="System cleaner"><br><sub>System cleaner</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/folder-names.jpg" width="200" alt="Folder names"><br><sub>Folder names</sub></td>
    <td align="center"><img src="docs/screenshots/file-names.jpg" width="200" alt="File names"><br><sub>File names</sub></td>
    <td align="center"><img src="docs/screenshots/archives.jpg" width="200" alt="Archives"><br><sub>Archives</sub></td>
    <td></td>
  </tr>
</table>

The app opens on a home screen with a grid of tool tiles (what each tool does is in the info tip on its screen). The tool that was open last time reopens on launch, but **nothing is scanned automatically**: each tool waits for you to choose folders and press a button.

**One task at a time.** A tool's screen stays alive after you leave it (tabs without a tab bar, see `src/app/_layout.tsx`), so a running scan, rename or archive job keeps going and opening the tool again shows its progress. While it runs, its home tile shows *Running* and every other tool shows "… is running" with an **Open** button in place of its action (`src/lib/tasks.ts`).

- **Duplicates / Compress video:** no folders are selected by default. Choose **All** or specific folders first; Compress lists videos only after you tap **Find videos**.
- **System cleaner:** scans all storage, but only after you tap **Scan**.
- **Folder names / File names:** the folder you picked is remembered (with its name), but it is only read when you pick it or tap **Scan folder** / **Rescan**.

Every tool chooses folders (and files) the same way, with the shared `folder-picker` module: a **Folders card** on the tool screen and a **Choose folders sheet** that shows one level at a time with a path bar (`Storage › Internal storage › Download`), ticks, All / None and, for media, *Include subfolders*. The **search box** on top finds folders at every level by name (and files, where files can be chosen), each with where it is: tick a result right there, or tap its › to open it in place. Duplicates and Compress tick media folders; Folder names and File names pick one folder (storage roots, `Download` itself and `Android/` are protected); Archives picks files and folders to zip, an archive to extract, and destination folders. On iOS the rename tools use the Files folder picker, since iOS has no shared storage to browse. Folders and files are listed in natural order (`IMG_2` before `IMG_10`). Big folders can take a moment to read: the folder being opened shows a spinner in place of its ›, and further opens and the path bar wait until it's in, so repeated taps can't jump levels.

Every long list (the Choose folders sheet, Duplicates groups, Compress videos, System cleaner results, Folder names preview, File names groups and an archive's contents) uses the shared `FastList` (`src/ui/FastList.tsx`): FlashList, so only the rows on screen are drawn and rows are recycled, plus a **fast scroller**: drag the thumb on the right edge to jump anywhere, with a bubble naming the item (or group) under it.

The bottom button of every tool always offers the next step: **Choose folders → Scan / Find videos → act**.

### Permissions (Android)

On launch the app checks its two permissions and, if one is missing, shows what each is for with a button to grant it (statuses refresh when you return from Settings):

| Permission | Used by | How it is granted |
|---|---|---|
| Photos and videos (`READ_MEDIA_IMAGES` / `READ_MEDIA_VIDEO`) | Duplicates, Compress video, Compress images | system prompt |
| Notifications (`POST_NOTIFICATIONS`) | Compress video (progress while in the background) | system prompt when compressing starts; optional |
| All files access (`MANAGE_EXTERNAL_STORAGE`) | Compress video (when Delete originals writes over the originals), Compress images (to rewrite files in place), Storage analyser, System cleaner, Folder names, File names, Archives | toggle in Settings (the app opens the page) |
| See all apps (`QUERY_ALL_PACKAGES`) | System cleaner (leftovers of removed apps, whether an APK's app is installed) | granted on install |

Each tool also checks again before it needs the permission. *All files access* and *See all apps* are fine for sideloading; Google Play only allows them for apps whose core purpose needs them.

## Project layout

Each tool is a self-contained folder under `modules/`, holding its screen, its logic and its native code. Two shared modules hold what more than one tool needs.

```
src/tools.ts             Tool registry: the home screen and tool headers are built from it
src/app/                 Expo Router routes: _layout.tsx (stack), index.tsx (home), one file per tool
src/shell/               PermissionGate.tsx (launch permission check)
src/ui/                  Design system: theme.ts (brand colours, type), components.tsx (ToolScreen and
                         every shared control), Sheet.tsx (the full-screen sheet behind every picker),
                         FastList.tsx (FlashList with fast scroller and back-to-top button),
                         FileGrid.tsx (thumbnail tiles and the list / thumbnails switch of the two cleaners)
src/lib/                 settings.ts (persisted state, AsyncStorage), tasks.ts (one task at a time), lastTool.ts,
                         format.ts (sizes, plurals), errors.ts (native error codes), sets.ts
modules/
  duplicates/            Duplicates
    DuplicatesScreen.tsx, settings.ts, engine.ts (typed native API)
    android/ ios/        fingerprinting and grouping (Android: Czkawka-style Mean hash + Chromaprint sound; iOS: DCT pHash + colour)
  compress/              Compress video (Android)
    CompressScreen.tsx, plan.ts (output size, skip rules), settings.ts, engine.ts
    android/             Transcoder.kt (decode → scale → x265 or x264 → MP4, AAC audio), VideoEncoder.kt,
                         X265.kt / X264.kt + cpp/x265_bridge.c, x264_bridge.c (JNI), cpp/scaler.h (Lanczos-3),
                         CompressService.kt (foreground service), x265/ and x264/ (prebuilt static libraries
                         per ABI and build.sh)
  image-compress/        Compress images (Android)
    ImageCompressScreen.tsx, model.ts, settings.ts, engine.ts
    android/             ImageCompressModule.kt (list, optimise a few at a time, write back in place),
                         Optimizer.kt (JNI), src/main/jniLibs/ (prebuilt libftimage.so per ABI),
                         rust/ (oxipng + mozjpeg jpegtran with JNI entry points; build.sh rebuilds the libraries)
  storage-analyser/      Storage analyser (Android)
  cleaner/               System cleaner (Android)
    CleanerScreen.tsx, ReviewSheet.tsx (check an item over 50 MB), model.ts (kinds, 50 MB rule, rows), engine.ts
    android/             Rules.kt (what can be cleaned), Cleaner.kt (scan, re-check and delete), CleanerModule.kt
                         (+ a FileProvider to open a file in another app)
  huawei-cleaner/        Huawei cleaner (Android)
    HuaweiScreen.tsx, model.ts (path bar, protected folders, names), settings.ts, engine.ts
    android/             Eraser.kt (delete, then sweep the folder for new Trash copies), HuaweiCleanerModule.kt
  folder-rename/         Folder names
    FolderRenameScreen.tsx, naming.ts (target names, conflicts), settings.ts, engine.ts
    android/ ios/        recursive photo/video count per child folder
  file-rename/           File names (TypeScript only)
    FileRenameScreen.tsx, grouping.ts (look-alike name rules), model.ts (groups, numbering), settings.ts
  code-rename/           Special renamer (TypeScript only)
    CodeRenameScreen.tsx, model.ts (code in a name, target names)
  archiver/              Archives (Android)
    ArchiverScreen.tsx, useCreateZip.tsx, useExtractArchive.tsx, useArchiveJob.ts, naming.ts, engine.ts
    android/             ZipCreator.kt (zip4j: AES-256, split .z01/.z02/….zip), Extractor.kt (zip4j for ZIP,
                         7-Zip engine for RAR 4/5, 7Z, multi-part and passwords), ArchiverModule.kt
  folder-picker/         shared by every tool (TypeScript only)
    FolderPickerSheet.tsx  the Choose folders sheet: one level at a time, path bar, ticks, single/multiple
    FolderScopeCard.tsx    the Folders card: what is chosen, Choose / Change, hint
    types.ts               FolderSource: implement it to feed the picker from anywhere
  media-library/         used by Duplicates and Compress
    folderSource.ts      the photo library as a FolderSource; useMediaScope.tsx (card + picker + permission)
    permissions.ts, android/ ios/ (folder tree / albums, Trash, item registry)
  folder-access/         shared by Folder names, File names and Archives
    storageSource.ts     device storage as a FolderSource (folders, optionally files; protected folders)
    names.ts, paths.ts   name rules shared by the rename tools and Archives; path helpers
    useFolderTool.tsx    chosen folder, scan on request, progress, picker, two-phase rename
    android/ ios/        list folders and files, rename (Android: All files access; iOS: Files bookmark)
plugins/withReleaseSigning.js  local Android release signing (no EAS)
assets/                 app icon, adaptive icon layers, splash marks, favicon (from FileToolkit-assets)
assets/brand/            wordmark PNGs used on the home screen, brand SVG masters and colour notes
```

### Adding a tool

1. Create `modules/<tool>/` with its screen as the default export of `index.ts` (plus `android/`, `ios/` and `expo-module.config.json` if it needs native code).
2. Add `src/app/<route>.tsx` containing `export { default } from '@modules/<tool>';`.
3. Add an entry to `TOOLS` in `src/tools.ts` (route, title, one-line summary, section, icon, tint, and `platforms` if it isn't on both). It appears as a tile on the home screen, next to the other tools of its group; new groups go in `TOOL_GROUPS`.
4. Build the screen from the shared parts so it looks and behaves like the rest: `ToolScreen`, `Hero`, an `ActionButton` for the next step, `FolderScopeCard` + `FolderPickerSheet` fed by `createMediaFolderSource` or `createStorageFolderSource` (or your own `FolderSource`), and `ProgressCard`.

Feature modules declare their shared module as a native dependency: `implementation project(':filetoolkit-media-library')` in Gradle and `s.dependency 'FileToolkitMediaLibrary'` in the podspec.

| | Android (Kotlin) | iOS (Swift) |
|---|---|---|
| Media library | MediaStore, real folder tree | PhotoKit, albums |
| Fingerprints | photos: 256-bit Mean hash (Czkawka) confirmed by DCT pHash, colour and shape; videos: Chromaprint of the sound, frame hashes if silent; cached | 256-bit DCT pHash + 8×8 colour, cached |
| Grouping | Czkawka: closest parent; videos by shared sound | closest-pairs-first, complete linkage, 5% split gap |
| Delete | system Trash dialog (30 days) | Recently Deleted (system dialog) |
| Folder access | in-app folder tree, All files access | Files folder picker, saved bookmark |
| Renaming | `File.renameTo`, two-phase | `FileManager.moveItem`, two-phase |

## Duplicates: within or across folders (Android)

- **Across folders** (default): everything in the chosen folders is compared together, so picking one folder with *Include subfolders* on finds copies between its subfolders (and inside each).
- **Within folders:** each folder, and each subfolder, is checked on its own; copies in different folders are never grouped. Results are listed in folder sections, each with a **Clean** button that moves only that folder's selected copies to Trash. The bottom button still cleans all folders.

iOS always compares across: albums aren't folders, and an item can be in several.

## Duplicates: how matching works (Android)

Ported from [Czkawka](https://github.com/qarmin/czkawka) and its Android app Cedinia, with their default settings:

- **Photos:** a 256-bit *Mean* hash (`image_hasher`, 16×16, Triangle filter): grayscale, shrink to 16×16, one bit per cell for "at least as bright as the average". Two photos match when few bits differ: the slider's 80% allows 15 of 256 (Cedinia's *Medium*), 95% allows 3. The 7 turned and mirrored versions of each hash are compared too. Groups form as in Czkawka: each photo joins the closest photo within reach, which becomes the group's parent.
  Our own additions, because on real libraries the Mean hash alone groups unrelated pictures (it only sees which parts are brighter than the picture's own average, so a dark and a bright photo with the same light layout, a photo and a coincidentally similar turned one, or any two photos shown inside a screenshot with black bars hash alike). The Mean hash only shortlists; a pair is grouped only if also:
  - **borders trimmed:** uniform letterbox / pillarbox bars are cut off before anything is hashed;
  - **same shape:** aspect ratios of the trimmed pictures within 12%;
  - **similar colours:** 8×8 colour grids at least 60% alike (80% for a turned or mirrored match), compared the same way round;
  - **same structure:** a 256-bit DCT perceptual hash (64×64 grayscale, 16×16 lowest frequencies, median split) at most (1 − threshold) × 160 bits apart, 32 at 80%, in the same orientation. On sample libraries true copies differ by 0–26 bits, burst shots by 28–56 and unrelated pictures the Mean hash calls alike by 90+.
- **Videos with sound:** the first audio track is decoded (MediaExtractor + MediaCodec, first 20 minutes), mixed to mono, resampled to 11025 Hz and turned into a Chromaprint fingerprint, ported from [rusty-chromaprint](https://github.com/darksv/rusty-chromaprint) (MIT). Two videos match when their sound lines up for at least 90% of the shorter one (Cedinia's *clip in longer* preset: stretches averaging under 4 of 32 differing bits, lengths at least 1:20 apart, sound of 10 s or more). This catches re-encoded, re-shared, trimmed and cut-down copies whatever their frames look like. The 90% is measured on the fingerprint, which skips Chromaprint's first ~2.6 s, so an identical 12 s clip scores 100%.
- **Videos that are silent, have no sound or are shorter than 10 s:** Mean hashes of 5 frames, compared frame by frame, for videos of about the same length.

Fingerprints are cached (`hashes_v4.tsv`), so a rescan only reads new or changed files. Hashing uses up to 8 cores.

## Compress video (Android)

One fixed **High quality** preset, aimed at looking like the original at a fraction of its size rather than at the smallest file. (It replaced HandBrake's Fast 1080p30 at 720p and RF 26, whose files were much smaller but visibly softer.) The only choice is the codec:

| | |
|---|---|
| Video (default) | H.265 / HEVC with **x265** (HandBrake's H.265 encoder), preset *medium*, profile Main, constant quality **RF 24**, aq-mode 3, keyframes at most 10 s apart |
| Video (*any player*) | H.264 with **x264** (HandBrake's H.264 encoder), preset *medium*, profile Main, level picked by x264, constant quality **RF 24**, aq-mode 3, keyframes at most 10 s apart |
| Picture | same resolution as the source (odd sides rounded down to even, which 4:2:0 needs) |
| Frame rate | same as the source |
| Audio | AAC 128 kbps stereo |
| HDR (HDR10 / PQ, HLG) | **Keep HDR** on (default, H.265 only): 10-bit H.265 Main10 with the source's transfer, BT.2020 colours and, for HDR10, its mastering display and light levels. Off, or with H.264: tone-mapped to BT.709 SDR (highlights above 75% of SDR white roll off smoothly, hues kept, BT.2020 colours clipped to BT.709) |
| Container | MP4, rotation kept |

aq-mode 3 (auto-variance, biased to dark areas) keeps shadows and smooth skin from banding or smearing. Preset *medium* gives files about 10–15% smaller than *fast* at the same quality, at roughly twice the encoding time. Expect a 1080p video to take several minutes per minute of video; very long videos (hours) are better done on a computer with HandBrake.

Constant quality (RF) means the bitrate follows the picture: busy scenes get more bits, still ones fewer, so sizes vary from video to video. A result is only kept if it saves at least 1 MB and 10%, and it passes a duration and picture check. Phones decode with the hardware decoder and encode on the CPU, so it is slow. Compressing runs in a foreground service with a progress notification and a wake lock, so it carries on in the background or with the screen off.

**Delete originals** on (the default): each good result is written over its original as soon as it is done, in the original's folder, keeping its name and date (needs all files access). An MP4-family original (mp4, m4v, mov, 3gp) is overwritten in place, so it stays the same file and gallery entry and nothing is deleted and re-created (on Huawei phones that would leave a hidden Trash copy); a backup in the app's cache is kept until the new bytes are in, and written back if anything fails. Any other original (mkv, avi…) gets a new `.mp4` beside it and is then deleted. This can't be undone. Off, or when replacing fails, or when the picture check is unsure, the result goes to `Download/Compressed` and the original stays.

**Why H.265 is the default:** on five phone videos (tested with the earlier 720p settings: desktop ffmpeg, both preset *fast* at CRF 26) x265 scored the same VMAF as x264 (within 1.5 points) with files **33–61% smaller**, but took 1.6–4× as long to encode. H.265 plays on Android 5+, iPhones, Macs and modern TVs; Windows needs the free *HEVC Video Extensions* and some old TVs can't play it, which is what the H.264 option is for.

**Licence:** x264 and x265 are GPL-2.0-or-later, so an APK that contains them must be distributed under the GPL (fine for personal and sideloaded use). Rebuild the libraries with `modules/compress/android/x264/build.sh <x264 source>` (the commit used is in `X264_COMMIT`) and `modules/compress/android/x265/build.sh <x265 source>` (the x265 4.1 release tarball, see `X265_VERSION`).

## Compress images (Android)

Lossless by default: the pictures decode to exactly the same pixels, only the way they are stored changes.

- **PNG** goes through [oxipng](https://github.com/oxipng/oxipng) (filters, better deflate, and colour type / bit depth reductions only where the values stay exact), multi-threaded. *Standard* effort is oxipng's default preset (2); *Thorough* is preset 4, a few percent smaller and several times slower. Nothing that changes how an image shows or loads is touched: interlacing stays, the colour under transparent pixels stays, 16-bit stays 16-bit unless the low bytes carry nothing, and when a colour profile, sRGB, background colour or significant-bits chunk is present the colour type and bit depth stay as they are. Every chunk is kept, the original colour profile chunk included (oxipng would rename it).
- **JPEG** goes through mozjpeg's `jpegtran -copy all`: the DCT coefficients are copied untouched and only the Huffman coding is redone. A baseline JPEG stays baseline (progressive files load blurry-to-sharp and some old devices can't show them); a progressive one stays progressive. EXIF, ICC profile, XMP, comments, JFIF density and the Adobe colour transform are kept.
- **Extra pictures in a JPEG.** Phones store more pictures after the main one, listed in its MPF index: an iPhone's or an Ultra HDR photo's HDR gain map, depth maps, previews. Only the main picture is optimised; the extra ones are carried over byte for byte and the index is corrected to where they now sit. Anything else after the main picture (a motion photo's video, an unknown trailer) leaves the file untouched, and so does a damaged or cut-short file. A file whose index points only past its end (its extra pictures were already cut off, as an earlier version of this app did to iPhone HDR photos) loses the stale index and is optimised as usual.

**Save**: *Replace originals* (the default) writes each result over its original, as below. *Copies in a folder* leaves the originals alone and saves each smaller result in a folder you choose, under the same name and date (with " (2)", " (3)"… when the name is taken: nothing there is overwritten; written under a temporary name first). Images that can't be made smaller aren't copied.

Options, all on the Changes card:

- **Resize photos over 2560 px** (on by default). JPEGs whose long edge is over 2560 px are resized to 2560 px and saved again with mozjpeg at quality 92: still YCbCr (no trip through RGB), with the original's chroma subsampling and coding mode, every marker kept, and the stored pixel size in the EXIF corrected. The decoder's DCT scaling shrinks to no less than twice the target, Lanczos-3 does the rest. Gain maps are kept as they are (they are stretched over the picture when shown, so they still fit). A photo already saved at low quality, where the resize wouldn't save at least 10%, is only optimised losslessly instead. Not lossless, and the app asks before it starts. The result is decoded again and must be within 32 dB of the resized picture (a guard against a broken encode; quality 92 lands far above it).
- **Strip metadata** (off by default). Keeps the date taken (with its time zone and fractions of a second), orientation, colour space and profile, pixel size, JFIF and Adobe headers, and HDR; drops location, camera and lens details, maker notes (except an iPhone's when its HDR is kept: the HDR headroom is stored there), comments, XMP, Photoshop data and the EXIF thumbnail. PNGs keep their text only for the creation time, and `tIME`. Pixels stay the same and are checked as above.
- **Keep HDR** (on by default). Off removes HDR gain maps (and the Ultra HDR / ISO 21496-1 data pointing to them), so HDR photos show as standard ones. Depth maps and previews stay.

Every result is checked before it can replace anything. A PNG is decoded again and compared with the original pixel by pixel (every frame, transparent pixels included) at 16-bit precision, and every chunk other than the image data must be there unchanged. A JPEG is read back and its size, colour space, coding mode, quantisation tables and every DCT coefficient compared with the original. Old or already-rough photos are therefore never made worse: nothing is re-encoded unless resizing is on, and then only photos over 2560 px that the resize clearly shrinks. The extra pictures after a JPEG must be in the new file, byte for byte, where the corrected index says.

A lossless result replaces the original only if it passed its check and saves at least 1% (and 2 KB); a resized, stripped or HDR-dropped one whenever it is smaller. It is written over the original in place, keeping its name and date (not deleted and re-created, which on Huawei phones leaves a hidden Trash copy), with a backup until the new bytes are in. Images under 100 KB aren't listed. Typical savings: PNG screenshots 10–40%, camera photos 5–15%.

Rebuild the libraries with `modules/image-compress/android/rust/build.sh` (needs rustup with the Android targets, cargo-ndk and the NDK). On a computer, `cargo run --release --example opt -- jpeg IN OUT [maxEdge] [strip 0/1] [keepHdr 0/1]` (or `png IN OUT [level] [strip]`) runs the same code, and `cargo test` the EXIF tests.

## Storage analyser (Android)

One walk over the chosen volume (internal storage, or an SD card when there is one) with all files access: each file is counted once, by its size, under its kind (by extension), and every folder's total is kept so the folders can then be browsed by size without reading the storage again. Links aren't followed. Android/data and Android/obb can't be read by other apps on Android 11+, so what apps keep there, apps themselves and the system are shown together as the used space the walk couldn't see. Nothing is changed: *Free up space* lists the cleaners (System cleaner, and any other in the Storage cleanup group, to pick from), then Compress video, Compress images and Duplicates when there are videos or photos.

## System cleaner (Android)

Choose what to look for and tap **Scan**. Every folder on internal storage and SD cards is read; nothing is deleted until you tap **Clean** and confirm.

| Kind | What counts |
|---|---|
| Leftovers of removed apps | `Android/media/<package>` folders of apps that are no longer installed (apps removed with "keep data" count as installed) |
| Expired Trash | `.trashed-<expiry>-name` files whose 30 days in Trash ran out but that the system never removed |
| Trash (off by default) | `.trashed-<expiry>-name` files still within their 30 days; cleaning deletes them now, **Restore** brings them back |
| | Both Trash kinds include Huawei's own form, `..trashed-<expiry>-name.hwbk` (EMUI / HarmonyOS). HarmonyOS won't delete those directly but lets them be renamed, so the cleaner renames them to a plain temporary name and then deletes them, retrying a few times (and once more at the end of the clean) because the delete can fail right after the rename |
| | **Restore:** select files in either Trash section and tap Restore. Each gets its own name back in the same folder (`.trashed-<expiry>-IMG_1.jpg` and `..trashed-<expiry>-IMG_1.jpg.hwbk` both become `IMG_1.jpg`; `IMG_1 (1).jpg` if that name is taken) and shows up in galleries again. Files in Trash over 50 MB aren't locked behind the check: they stay in their Trash section, unticked, so a big backlog can be restored or cleaned in one round |
| Unfinished saves | `.pending-<expiry>-name` files an app never finished, past their expiry |
| Temporary files | `.tmp`, `.temp`, `.crdownload`, `.part`, `.partial`, and unfinished torrents (`.!qB`, `.!ut`, `.bc!`, `.aria2`), untouched for 24 hours |
| Installer files (APKs) | `.apk`, `.apks`, `.xapk`, `.apkm` files untouched for 10 minutes. Each row shows the app and version inside and whether it's **Installed** (same or newer version), **Newer than installed**, **Not installed**, or **Can't check** (split bundles, damaged files). Only **Installed** ones are selected for you, and APKs are never locked under the 50 MB check |
| Computer leftovers | `Thumbs.db`, `desktop.ini`, `.DS_Store` and macOS `._name` files, untouched for 24 hours, and `__MACOSX` folders that hold nothing but those |
| Logs and crash files | `.log`, `.dmp`, `.trace`, and `bugreport-….zip` in `Download`, untouched for 24 hours |
| Backup copies | `name~`, `.bak`, `.old` and vim's `.swp` files, untouched for 24 hours |
| Empty files | 0-byte files untouched for 24 hours; hidden ones such as `.nomedia` are kept |
| Empty folders | folders with no file at any depth, untouched for 24 hours; only the topmost is listed. Hidden folders and the standard ones (`DCIM`, `Download`, `Pictures`, `DCIM/Camera` …) are kept |

- **Over 50 MB:** such items are never selected for you. They are listed first under **Check before cleaning**, locked, and can be selected only after you open them: a folder shows its biggest files, a file opens in another app.
- **Deleted for good:** cleaned items don't go to Trash. Each one is checked again just before it is deleted, so anything that changed since the scan (a folder that got a file, an app that was reinstalled) is left alone.
- Inside `Android/` only the leftovers above are touched; inside hidden folders only Trash and unfinished saves. Hidden files are kept, except `.DS_Store`, `._name` and `.swp`. `Android/data` and `Android/obb` can't be read by any app since Android 11.

## Huawei cleaner (Android)

A file explorer for deleting. Start from a storage volume, open folders (Android's back button goes up a folder), tick files and folders, and tap **Delete**. Nothing goes to Trash.

- **Trash copies:** on Huawei phones (EMUI / HarmonyOS), deleting a file can leave a hidden copy, `..trashed-<expiry>-name.hwbk`, in the same folder. It keeps the space taken, and HarmonyOS refuses to delete it as it is. After a folder's chosen files are deleted, the folder is read again and every new copy of a deleted name is renamed to a plain name and deleted (`HuaweiTrash` in `folder-access`, shared with the System cleaner); once more after 0.6 s, for copies that appear late. A deleted folder is emptied completely, copies included, before it is removed.
- **Copies already there:** a folder holding copies shows how many and their size, with **Select them**.
- **Show hidden:** hidden files and folders are left out unless turned on (copies are hidden files).
- **Protected:** a storage volume itself and the `Android` folder (and everything in it) can be opened but not deleted from.

## Special renamer

Choose a folder and tap **Scan**: each file directly inside is renamed to its release code, keeping its extension. Subfolders and hidden files are left alone.

| Name has | Becomes |
|---|---|
| `ABC-123`, `abc_123`, `300MIUM-1234` anywhere in it | `ABC-123`, `300MIUM-1234` (letters in capitals) |
| `FC2-PPV-1234567`, `fc2ppv_1234567`, `FC2 1234567` | `FC2-PPV-1234567` |
| no separator: `ssis00123`, `ABC123` | `SSIS-123`, `ABC-123` (padding zeros dropped) |
| a part right after the code: `ABC-123 cd2`, `-part2`, `_pt2` | `ABC-123-CD2` |
| camera names (`IMG_1234`, `DSC_0001`, `VID_…`, `PXL_…`) or no code | left as it is |

When two files get the same code, or the name is taken, the later one gets ` (2)`, ` (3)` …; a file already named after its code keeps its name. Tap a file to leave it out.

## Folder names

1. Open **Folder names** and choose the parent folder, such as `Downloads/FFF`. Each folder directly inside it is scanned; media is counted recursively inside each one, and nested folders are not renamed on their own.
2. Optionally enter a name prefix. With `JAMES`, a folder with 1 video and 2 photos becomes `JAMES_1V2P`; leave it empty for `1V2P`. The prefix is remembered.
3. Review each folder's current name, media counts and proposed name, then tap **Rename folders** and confirm.

Zero-count segments are left out (`0V20P` becomes `20P`, `22V0P` becomes `22V`), and a folder with no photos or videos is named `0` (or `PREFIX_0`). Characters not allowed in names (`/ \ : * ? " < > |`) can't be typed into the prefix, and a trailing underscore is not doubled. Folders with duplicate target names, or a name held by a file or an unchanged folder, are skipped. Supported photo and video types are listed in `modules/folder-rename/android/…/FolderRenameModule.kt`.

## File names

1. Open **File names** and choose a folder (or tap **Scan folder** to re-read the one chosen before). Files directly inside it are listed; subfolders and hidden files are ignored.
2. Files with similar names are grouped. Names are compared by their letters only, ignoring case, digits, symbols and repeated letters.
   - **Strict pattern match** (on by default) groups only names with the same letter pattern: `own`, `ownnnn` and `ownn_` form one group, while `ownxlee` and `ownxbob` are each their own group, and `IMG_123` is apart from `Img 12002-wa-223`.
   - With it off, names that start alike are grouped too, so `file1`, `fileee12`, `file(2)` and `filexyz~1` form one group.
   - Files that match no other file, and names with fewer than two letters (`a1`, `x_2024`, `2024`), are gathered into one **Other files** group at the end.
   - **Gather small groups** (off by default) also moves every group with fewer than 5 files into **Other files**.
3. Type a name for each group you want to rename, or tap the **Use …** suggestion. Tap a file to leave it out. Tap a group's header to close it (only its name field stays) and again to open it; a search shows matches in closed groups too.
   - The **search box** above the list keeps only the files whose name contains what you type (`11 of 3000`), showing every match, and jumps to the first one.
   - Big folders stay quick: the list is virtualized, the fast scroller on the right jumps between groups, and **Back to top** appears once you're a few screens down.
4. Tap **Rename files** and confirm. Files become `NAME_00001.jpg`, `NAME_00002.mp4` and so on (the name is always in capitals), numbered in the order shown. A group of one file gets the bare name.
   Numbers have 5 digits so names sort correctly in any file manager; a sequence that goes past 99999 gets 6 digits for every file (`NAME_000001` … `NAME_100000`).

Extensions are never changed (compound ones such as `.tar.gz` are kept whole). Groups given the same name are numbered as one sequence, and numbers already taken by other files in the folder are skipped. Unnamed groups are left as they are.

Both rename tools rename in two passes (everything to a temporary name first, then to its target), so names can be swapped without collisions; if the first pass fails, the items are put back.

## Archives (Android)

**Create ZIP:** choose files and folders (folders are added with everything inside), where to save and a name (both default from the first item; a taken name gets a number). Options: compression (Store / Fast / Normal / Max), an AES-256 **password**, and **split into parts** (25 MB, 100 MB, 500 MB, 1 GB or a custom size), written as standard `name.z01`, `name.z02` … `name.zip`, which WinRAR, 7-Zip and WinZip open.

**Extract:** choose an archive (for split or multi-part sets, the first part: the `.zip`, the `.part1.rar` or the `.001` — e.g. `myfile.zip.001`, `myfile.rar.001`, `myfile.7z.001` as cut by 7-Zip, WinRAR and other splitters); its format, file count, size and parts are listed, with **Show all** opening every file in a sheet. Enter the password if it has one; when even the file names are encrypted, tap **Unlock** first. Files go into a new folder named after the archive (`name (1)` if taken) or straight into a folder you choose; existing files are kept (both), replaced or skipped. A wrong password leaves nothing behind.

| | Create | Extract |
|---|---|---|
| ZIP | yes, incl. AES-256 password and split parts | yes, incl. split (`.z01` … `.zip` and `.zip.001` …), AES and ZipCrypto passwords |
| RAR 4 / RAR 5 | no: only WinRAR may create RAR files | yes, incl. password, encrypted names and multi-part (`.partN.rar`, `.r00`, `.rar.001`) |
| 7Z, TAR, GZ and more | no | yes, via the 7-Zip engine (also split `.7z.001` …, incl. password and encrypted names) |

Libraries: [zip4j](https://github.com/srikanth-lingala/zip4j) 2.11.5 (Maven Central) and [7-Zip-JBinding-4Android](https://github.com/omicronapps/7-Zip-JBinding-4Android) 16.02-2.03 (JitPack, added through `expo-build-properties`); both are 16 KB page-size ready.

## Requirements

- Node 20+, JDK 17, Android Studio (SDK 35+) for Android
- Xcode 16+ on a Mac for iOS
- Android 11+ (minSdk 30), iOS 16.4+
- This app has native code, so **Expo Go won't work**. Use a development build.

## Run

```bash
npm install
npx expo run:android          # builds and installs a dev build on a connected phone
npx expo run:ios --device     # Mac only
```

`npx expo run:*` generates `android/` and `ios/` from `app.json` (Continuous Native Generation). Don't edit those folders by hand; they're git-ignored.

### Release APK / AAB (Android), all local, no EAS

```bash
npm run apk            # → dist/FileToolkit-release.apk (also android/app/build/outputs/apk/release/app-release.apk)
npm run install:apk    # adb install to the connected phone
npm run aab            # Play Store bundle → android/app/build/outputs/bundle/release/
```

**Signing:** without a key, release builds use the debug key, which is fine for sideloading. For a real key (required for the Play Store; keep it forever):

```bash
keytool -genkeypair -v -keystore ~/keys/filetoolkit.jks -alias filetoolkit -keyalg RSA -keysize 2048 -validity 10000
```

Then add to `~/.gradle/gradle.properties` (outside the repo):

```
FILETOOLKIT_STORE_FILE=/Users/you/keys/filetoolkit.jks
FILETOOLKIT_STORE_PASSWORD=...
FILETOOLKIT_KEY_ALIAS=filetoolkit
FILETOOLKIT_KEY_PASSWORD=...
```

`plugins/withReleaseSigning.js` wires this in on every prebuild, so `prebuild --clean` never loses it.

**Free cloud build:** `.github/workflows/android-apk.yml` builds the APK on GitHub Actions. Run it manually or push a `v*` tag. For signing, add the secrets listed at the top of the file.

### iOS

- **Your own iPhone (free Apple ID):** `npx expo run:ios --device --configuration Release`. Builds expire after 7 days; re-run to refresh.
- **IPA for other people / TestFlight:** needs the paid Apple Developer Program. Then `npx expo prebuild -p ios` → open `ios/FileToolkit.xcworkspace` → Any iOS Device → **Product → Archive** → Distribute App.

### Checks

```bash
npm run typecheck
npm run lint
npm test               # every *.test.ts under src/ and modules/ (needs Node 22.6+ for type stripping)
```

## Platform notes

- **iOS iCloud:** photos that exist only in iCloud are fingerprinted from a small derivative, so they work.
- **iOS** has no media folders, so the media picker shows albums and smart albums (Videos, Screenshots, Selfies, Screen Recordings, Bursts). The rename tools use folders picked in the Files app.
