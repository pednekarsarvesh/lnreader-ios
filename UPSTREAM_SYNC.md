# Upstream Android LNReader Sync Guide

This document defines the repeatable process for merging future releases and commits from upstream Android LNReader (`https://github.com/lnreader/lnreader`) into `lnreader-ios` without losing iOS platform support or in-place Files-app EPUB features.

---

## 1. Repository History Background

- **Upstream base commit**: `669160a` (`fix: Merge Default Reader Settings for Infinite Scrolling (#2374)`).
- **Current branch layout**:
  - `master` (`ce7adfa`) sits directly on top of `669160a`.
  - `main` starts from an orphan root commit (`e43b5eb`, identical tree to `ce7adfa`) followed by iOS CI and Files-app commits.
- Because `main` has an orphan root (`git merge-base main master` has no common ancestor), running `git merge upstream/master` directly on `main` fails with `refusing to merge unrelated histories` (or causes ~1,355 add/add conflicts if forced blindly).
- **Solution**: Run the one-time non-destructive `-s ours` anchor below so `669160a` becomes the true 3-way merge base without rewriting pushed `main` SHAs.

---

## 2. One-Time Setup (Run Once per Clone)

### Windows PowerShell 5.1

```powershell
# 1. Prevent Git on Windows from converting LF -> CRLF in the working tree
#    (matches .gitattributes and .oxfmtrc.json)
git config --local core.autocrlf false
git config --local core.eol lf

# 2. Ensure origin fetches all branches (including origin/main, not only origin/master)
git config remote.origin.fetch "+refs/heads/*:refs/remotes/origin/*"
git fetch origin

# 3. Add the upstream Android repository
git remote add upstream https://github.com/lnreader/lnreader.git

# 4. Fetch upstream history deeply enough to include the fork base commit (669160a)
git fetch upstream master --shallow-since="2026-12-01"
# If 669160a is still not an ancestor of upstream/master, unshallow upstream:
# git fetch --unshallow upstream
git merge-base --is-ancestor 669160a upstream/master

# 5. Anchor main to 669160a without changing any files or rewriting history
git checkout -b chore/anchor-upstream main
git merge --allow-unrelated-histories -s ours 669160a -m "chore: anchor main history to upstream base 669160a"

# Sanity checks (must print 669160a... and empty diff)
git merge-base HEAD 669160a
git diff main HEAD
```

Once verified, fast-forward `main` to `chore/anchor-upstream` and push `main` when ready.

### macOS / Linux (bash)

Same commands as above (replace line-continuation/comments as standard bash; PowerShell `;` separators are not needed).

---

## 3. Repeatable Upstream Sync Workflow

### Step 1: Fetch Upstream & Preview Impact

```powershell
git checkout main
git pull origin main
git fetch upstream master
git checkout -b sync/upstream-$(Get-Date -Format yyyyMMdd) main
```

Preview which files upstream changed since the last merge base:

```powershell
$base = git merge-base HEAD upstream/master
git log --oneline "$base..upstream/master"
git diff --name-status "$base..upstream/master"
```

Check whether upstream introduced new Android-only APIs in `src/`:

```powershell
git diff "$base..upstream/master" -- src/ | Select-String -Pattern "ToastAndroid|PermissionsAndroid|expo-navigation-bar|android_asset|StatusBar\.currentHeight|StorageAccessFramework|NitroModules\.createHybridObject|BackHandler"
```

### Step 2: Merge Upstream

```powershell
git merge --no-ff upstream/master
```

> **Windows Husky Note**: `.husky/pre-commit` runs `npx lint-staged` and `.husky/pre-push` runs `pnpm run type-check`. During conflict resolution on Windows, if Husky/lint-staged fails on merge state or path formatting, commit the resolved merge with `git commit --no-verify`, then run the full verification suite in Step 4 before pushing.

### Step 3: Tiered Conflict Resolution Playbook

#### Tier 1 — Isolated iOS / EPUB / CI Files (Keep Ours)

If upstream touches or stubs these, keep our iOS implementation (`git checkout --ours <path>`) unless upstream added genuine iOS support we want to adopt:

- `.github/workflows/build-ios.yml`, `IOS_BUILD.md`, `.gitattributes`, `UPSTREAM_SYNC.md`, `scripts/verify-ios-port.cjs`
- `plugins/withIosCustomizations.js`
- `modules/*/ios/*` (`NativeFileModule.swift`, `NativeZipArchiveModule.swift`, `NativeZipArchive.podspec`, `NativeBackgroundTasksModule.swift`, `NativeBackgroundTasks.podspec`, `NativeShareReceiverModule.swift`, `NativeShareReceiver.podspec`, `ShareReceiverAppDelegateSubscriber.swift`, `NativeVolumeButtonListenerModule.swift`)
- `modules/nitro-chapter-list/src/iosStores.ts`
- `src/**/*.ios.tsx` (`Checkbox`, `GroupedChapterList`, `List`, `ListSlot`, `NativeChapterList`, `RadioButton`, `Slider`, `Switch`, `SwitchItem`, `SkeletonLines`)
- `src/components/ToastHost.tsx`, `src/utils/toastBridge.ts`, `src/utils/readerAssets.ts`
- `src/plugins/inPlaceEpubPlugin.ts`, `src/services/epub/inPlaceEpubParser.ts`, `src/services/epub/inPlaceReader.ts`, `src/services/epub/inPlaceLibrarySync.ts`, and their `__tests__`

#### Tier 2 — Auto-Generated & Build/Config Files

- **`src/i18n/types/index.ts`**: **NEVER hand-merge.** Resolve `src/i18n/languages/en/strings.json` first (keeping the `libraryScreen.extraMenu` in-place EPUB keys: `linkEpubFolder`, `syncEpubFolders`, `epubLinkedResult`, `epubLinkFailed`), then regenerate:
  ```powershell
  pnpm run generate:string-types
  ```
- **`app.json` & `plugins/withReaderAssets.js`**: Merge upstream changes while preserving `./plugins/withIosCustomizations`, `./plugins/withReaderAssets`, `ios.deploymentTarget`, `UIFileSharingEnabled`, `LSSupportsOpeningDocumentsInPlace`, `NSAllowsArbitraryLoads`, `NSFaceIDUsageDescription`, and the iOS `reader-assets` Xcode resource mod.
- **`jest.config.js`**: Preserve `rn.testPathIgnorePatterns` (`[/\\]node_modules[/\\]`, `[/\\]src[/\\]database[/\\]`) and `db.testMatch` (`**/src/database/**/__tests__/**/*.test.ts`) so Windows Jest does not misroute DB tests.
- **`package.json` & `pnpm-lock.yaml`**:
  - Keep `"verify:ios": "node scripts/verify-ios-port.cjs"` in `"scripts"`.
  - If upstream bumps `react-native`, `expo`, `@op-engineering/op-sqlite`, or `expo-modules-jsi`, install dependencies and inspect `node_modules/@op-engineering/op-sqlite/ios/OPSQLite.mm` (plus `plugins/withIosCustomizations.js`) to confirm whether the RN 0.88 `OPSQLite.mm` patch still matches or is no longer needed.
- **`README.md`, `LICENSE`, `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`**: Currently emptied on `main` relative to upstream. Prefer restoring upstream's versions (keeping a short iOS fork link to `IOS_BUILD.md`) so future doc updates merge cleanly.

#### Tier 3 — Shared Cross-Platform Files (Careful 3-Way Merge)

Preserve these iOS & EPUB hooks when resolving upstream changes:

- **App / Library**:
  - `App.tsx`: keep `<ToastHost />`
  - `src/screens/library/LibraryScreen.tsx` & `src/screens/library/components/LibraryListView.tsx`: shared merge point — keep iOS in-place EPUB integration (`linkInPlaceEpubFilesToLibrary`, `linkInPlaceEpubFolderToLibrary`, `syncLinkedEpubFoldersToLibrary`, `hasLinkedEpubFolders`) while keeping Android `pickAndImport` untouched
- **Reader / WebView / Assets**:
  - `src/screens/reader/components/WebViewReader.tsx`, `src/screens/settings/SettingsCustomCodeScreen/Components/SettingsWebView.tsx`, `src/screens/settings/SettingsReaderScreen/components/SettingsReaderWebView.tsx`: preserve `readerAssets` helpers, iOS safe-area `--StatusBar-currentHeight`, `iosShellFile` + `allowingReadAccessToURL` + `allowFileAccessFromFileURLs`, guarded `JSON.parse`, and cached in-place image saving (`getCacheRoot()`)
  - `src/screens/reader/utils/readerShell.ts`: keep `LOCAL_FOLDER_EPUB_PLUGIN_ID` `baseUrl: undefined`
  - `src/screens/reader/utils/sanitizeChapterText.ts`: keep SVG child tags/attributes (`image`, `xlink:href`, etc.)
  - `src/screens/reader/utils/ttsQueue.ts`: keep `style`/`script`/`noscript`/`template` exclusion
  - `assets/reader/js/core.js`: keep `assetsUriPrefix` / `fontUrlMap` / `settings.fontUrl` font loading and **LF** line endings
- **In-Place EPUB & Local DB**:
  - `src/plugins/constants.ts` & `src/plugins/pluginManager.ts`: keep `LOCAL_FOLDER_EPUB_PLUGIN_ID` & `inPlaceEpubPlugin`
  - `src/database/queries/NovelQueries.ts`, `src/database/queries/LibraryQueries.ts`, `src/services/updates/LibraryUpdateQueries.ts`, `src/services/updates/index.ts`, `src/screens/novel/NovelScreen.tsx`, `src/screens/novel/hooks/useNovelRefresh.ts`, `src/services/backup/restoreResult.ts`: keep `isLocal` handling, `file://` cover copy, `addInPlaceNovelToLibrary` / explicit category linkage, and update/backup exclusions for `LOCAL_FOLDER_EPUB_PLUGIN_ID`
- **Cross-Platform Guards & Native Bridges**:
  - `src/utils/showToast.ts`, `src/utils/saveImage.ts`, `src/hooks/common/useFullscreenMode.ts`, `src/theme/utils/setBarColor.ts`, `src/components/AppUpdateChecker/useAppUpdateChecker.ts`, `src/components/AppLock/AppLockGate.tsx`, `src/screens/novel/components/Tracker/TrackSheet.tsx`, `src/screens/settings/SettingsBackupScreen/Components/GoogleDriveModal.tsx`
  - `src/services/backgroundTasks/BackgroundTaskQueue.ts` & `modules/native-background-tasks/src/NativeBackgroundTasksModule.ts`
  - `modules/native-file/{index.ts,src/NativeFileModule.ts}`, `modules/native-share-receiver/expo-module.config.json`, `modules/nitro-chapter-list/src/index.ts`, `src/components/NativeChapterList/useChapterListStore.ts`

### Step 4: Post-Merge Verification Gate

Run every check in Windows PowerShell 5.1 before pushing:

```powershell
pnpm run generate:env:debug
pnpm run generate:string-types
pnpm run verify:ios
pnpm run format:check
npx oxfmt --check plugins/withIosCustomizations.js plugins/withReaderAssets.js scripts/verify-ios-port.cjs
pnpm run lint
pnpm run type-check
npx jest --no-coverage
$env:EXPO_NO_TELEMETRY = '1'
npx expo config --type prebuild --json | Out-Null
```

Finally, push the sync branch (or merge to `main`) and trigger/verify the **iOS Build** GitHub Actions workflow (`.github/workflows/build-ios.yml`) to confirm CocoaPods, Swift compilation, and `LNReader-iOS.ipa` packaging succeed on macOS/Xcode.
