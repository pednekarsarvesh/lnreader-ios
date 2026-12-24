const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();
const errors = [];
const warnings = [];

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function walkFiles(dirRel, predicate, out = []) {
  const fullDir = path.join(ROOT, dirRel);
  if (!fs.existsSync(fullDir)) {
    return out;
  }
  const entries = fs.readdirSync(fullDir, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.name === 'node_modules' ||
      entry.name === '.git' ||
      entry.name === 'ios' ||
      entry.name === 'android' ||
      entry.name === 'build'
    ) {
      continue;
    }
    const rel = path.posix.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      walkFiles(rel, predicate, out);
    } else if (predicate(rel)) {
      out.push(rel);
    }
  }
  return out;
}

function isTestOrMock(relPath) {
  return (
    relPath.includes('/__tests__/') ||
    relPath.includes('/__mocks__/') ||
    /\.test\.[jt]sx?$/.test(relPath)
  );
}

function fail(msg) {
  errors.push(msg);
}

function warn(msg) {
  warnings.push(msg);
}

function checkAndroidApiGuards() {
  const srcFiles = walkFiles(
    'src',
    rel => /\.[jt]sx?$/.test(rel) && !isTestOrMock(rel),
  );

  for (const rel of srcFiles) {
    const content = readText(rel);

    if (/\bToastAndroid\b/.test(content)) {
      if (rel !== 'src/utils/showToast.ts') {
        fail(
          `Direct ToastAndroid usage in ${rel}; use showToast() from @utils/showToast instead.`,
        );
      } else if (!/Platform\.OS\s*===\s*'android'/.test(content)) {
        fail(
          `${rel} uses ToastAndroid without Platform.OS === 'android' guard.`,
        );
      }
    }

    if (/\bPermissionsAndroid\b/.test(content)) {
      if (rel !== 'src/utils/askForPostNoftificationsPermission.ts') {
        fail(
          `Direct PermissionsAndroid usage in ${rel}; guard with Platform.OS === 'android'.`,
        );
      } else if (!/Platform\.OS\s*!==\s*'android'/.test(content)) {
        fail(
          `${rel} uses PermissionsAndroid without Platform.OS !== 'android' guard.`,
        );
      }
    }

    if (content.includes('expo-navigation-bar')) {
      const hasAndroidGuard =
        /Platform\.OS\s*===\s*'android'/.test(content) ||
        /Platform\.OS\s*!==\s*'android'/.test(content);
      if (!hasAndroidGuard) {
        fail(
          `${rel} imports expo-navigation-bar without Platform.OS Android guard.`,
        );
      }
    }

    if (content.includes('file:///android_asset')) {
      if (rel !== 'src/utils/readerAssets.ts') {
        fail(
          `Hardcoded file:///android_asset in ${rel}; use helpers from @utils/readerAssets.`,
        );
      } else if (!/Platform\.OS\s*===\s*'ios'/.test(content)) {
        fail(`${rel} references file:///android_asset without iOS branch.`);
      }
    }

    if (/\bStorageAccessFramework\b/.test(content)) {
      if (rel !== 'src/utils/saveImage.ts') {
        fail(
          `Direct StorageAccessFramework usage in ${rel}; guard or route via platform helper.`,
        );
      } else if (!/Platform\.OS/.test(content)) {
        warn(
          `${rel} uses StorageAccessFramework without a Platform.OS iOS branch.`,
        );
      }
    }

    if (/\bNitroModules\.createHybridObject\b/.test(content)) {
      fail(
        `Unguarded NitroModules.createHybridObject in ${rel}; wrap in modules/ with iOS implementation or Platform.OS guard.`,
      );
    }

    const lines = content.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (!/\bStatusBar\.currentHeight\b/.test(line)) {
        return;
      }
      const hasFallback =
        /StatusBar\.currentHeight\s*(\?\?|\|\|)/.test(line) ||
        /Platform\.OS/.test(line);
      if (!hasFallback) {
        fail(
          `${rel}:${idx + 1} uses StatusBar.currentHeight without fallback (undefined on iOS).`,
        );
      }
    });
  }

  const moduleFiles = walkFiles(
    'modules',
    rel => /\.[jt]sx?$/.test(rel) && !isTestOrMock(rel),
  );
  const allowedNitroModules = new Set([
    'modules/nitro-chapter-list/src/index.ts',
    'modules/nitro-epub/src/index.ts',
    'modules/nitro-tts/src/index.ts',
  ]);
  for (const rel of moduleFiles) {
    const content = readText(rel);
    if (!/\bNitroModules\.createHybridObject\b/.test(content)) {
      continue;
    }
    if (!allowedNitroModules.has(rel)) {
      fail(`Unexpected NitroModules.createHybridObject in ${rel}.`);
    }
    if (
      rel === 'modules/nitro-chapter-list/src/index.ts' &&
      !/Platform\.OS\s*===\s*'ios'/.test(content)
    ) {
      fail(`${rel} must guard NitroModules.createHybridObject for iOS.`);
    }
  }
}

function extractExports(content) {
  const names = new Set();
  const declRe =
    /^\s*export\s+(?:declare\s+)?(?:const|let|var|function|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm;
  let match;
  while ((match = declRe.exec(content)) !== null) {
    names.add(match[1]);
  }
  const hasDefault = /^\s*export\s+default\b/m.test(content);
  return { names, hasDefault };
}

function extractDefaultObjectKeys(content) {
  const match = content.match(/export\s+default\s*\{([\s\S]*?)\};/);
  if (!match) {
    return null;
  }
  return match[1]
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .map(s => s.split(':')[0].trim());
}

function checkIosCounterparts() {
  const iosFiles = walkFiles('src', rel => /\.ios\.tsx$/.test(rel));
  if (iosFiles.length === 0) {
    fail('Expected *.ios.tsx component overrides under src/, found none.');
    return;
  }

  for (const iosRel of iosFiles) {
    const baseRel = iosRel.replace(/\.ios\.tsx$/, '.tsx');
    if (!fs.existsSync(path.join(ROOT, baseRel))) {
      fail(`iOS override ${iosRel} is missing base counterpart ${baseRel}.`);
      continue;
    }
    const baseContent = readText(baseRel);
    const iosContent = readText(iosRel);

    const baseExp = extractExports(baseContent);
    const iosExp = extractExports(iosContent);

    if (baseExp.hasDefault !== iosExp.hasDefault) {
      fail(
        `Default export mismatch between ${baseRel} (${baseExp.hasDefault}) and ${iosRel} (${iosExp.hasDefault}).`,
      );
    }

    for (const sym of baseExp.names) {
      if (!iosExp.names.has(sym)) {
        fail(`Export '${sym}' from ${baseRel} is missing in ${iosRel}.`);
      }
    }

    const baseObjKeys = extractDefaultObjectKeys(baseContent);
    const iosObjKeys = extractDefaultObjectKeys(iosContent);
    if (baseObjKeys && iosObjKeys) {
      for (const key of baseObjKeys) {
        if (!iosObjKeys.includes(key)) {
          fail(
            `Default export key '${key}' in ${baseRel} is missing in ${iosRel}.`,
          );
        }
      }
    }
  }
}

function assertIncludes(relPath, needles) {
  if (!fs.existsSync(path.join(ROOT, relPath))) {
    fail(`Missing required file: ${relPath}`);
    return;
  }
  const content = readText(relPath);
  for (const needle of needles) {
    const ok =
      typeof needle === 'string'
        ? content.includes(needle)
        : needle.test(content);
    if (!ok) {
      fail(`${relPath} is missing required iOS/EPUB invariant: ${needle}`);
    }
  }
}

function checkIosAndEpubWiring() {
  const appJson = JSON.parse(readText('app.json'));
  const plugins = appJson?.expo?.plugins ?? [];
  const hasPlugin = name =>
    plugins.some(p => (Array.isArray(p) ? p[0] === name : p === name));

  if (!hasPlugin('./plugins/withIosCustomizations')) {
    fail('app.json is missing ./plugins/withIosCustomizations.');
  }
  if (!hasPlugin('./plugins/withReaderAssets')) {
    fail('app.json is missing ./plugins/withReaderAssets.');
  }

  const infoPlist = appJson?.expo?.ios?.infoPlist ?? {};
  if (infoPlist.UIFileSharingEnabled !== true) {
    fail('app.json expo.ios.infoPlist.UIFileSharingEnabled must be true.');
  }
  if (infoPlist.LSSupportsOpeningDocumentsInPlace !== true) {
    fail(
      'app.json expo.ios.infoPlist.LSSupportsOpeningDocumentsInPlace must be true.',
    );
  }

  const buildProps = plugins.find(
    p => Array.isArray(p) && p[0] === 'expo-build-properties',
  );
  if (!buildProps?.[1]?.ios?.deploymentTarget) {
    fail('app.json expo-build-properties must set ios.deploymentTarget.');
  }

  assertIncludes('App.tsx', ['ToastHost']);
  assertIncludes('src/services/epub/inPlaceLibrarySync.ts', [
    'linkInPlaceEpubFilesToLibrary',
    'linkInPlaceEpubFolderToLibrary',
    'syncLinkedEpubFoldersToLibrary',
    'hasLinkedEpubFolders',
  ]);
  assertIncludes('src/screens/library/LibraryScreen.tsx', [
    'linkInPlaceEpubFilesToLibrary',
    'linkInPlaceEpubFolderToLibrary',
  ]);
  assertIncludes('src/plugins/constants.ts', ['LOCAL_FOLDER_EPUB_PLUGIN_ID']);
  assertIncludes('src/plugins/pluginManager.ts', [
    'LOCAL_FOLDER_EPUB_PLUGIN_ID',
    'inPlaceEpubPlugin',
  ]);
  assertIncludes('src/services/updates/LibraryUpdateQueries.ts', [
    'LOCAL_FOLDER_EPUB_PLUGIN_ID',
  ]);
  assertIncludes('src/database/queries/NovelQueries.ts', [
    "startsWith('file://')",
    'NativeFile.copyFile',
    'addInPlaceNovelToLibrary',
    'LOCAL_FOLDER_EPUB_PLUGIN_ID',
  ]);
  if (
    fs.existsSync(path.join(ROOT, 'src/screens/local/FilesFoldersScreen.tsx'))
  ) {
    fail(
      'Obsolete src/screens/local/FilesFoldersScreen.tsx should remain deleted; in-place EPUBs live in LibraryScreen.',
    );
  }
  const srcFilesForDeadRefs = walkFiles(
    'src',
    rel => /\.[jt]sx?$/.test(rel) && !isTestOrMock(rel),
  );
  for (const rel of srcFilesForDeadRefs) {
    const content = readText(rel);
    if (/\bFilesFoldersScreen\b/.test(content)) {
      fail(`Dead FilesFoldersScreen reference found in ${rel}.`);
    }
  }
  assertIncludes('src/screens/reader/utils/readerShell.ts', [
    'LOCAL_FOLDER_EPUB_PLUGIN_ID',
  ]);
  assertIncludes('src/screens/reader/components/WebViewReader.tsx', [
    'getReaderAssetsUriPrefix',
    'allowFileAccessFromFileURLs',
    'allowingReadAccessToURL',
    'iosShellFile',
  ]);
  assertIncludes('src/screens/reader/utils/sanitizeChapterText.ts', ["'svg'"]);
  assertIncludes('src/screens/reader/utils/ttsQueue.ts', [
    'buildTtsQueueFromHtml',
  ]);
  assertIncludes('assets/reader/js/core.js', ['assetsUriPrefix', 'fontUrlMap']);
  assertIncludes('.github/workflows/build-ios.yml', [
    'expo prebuild --platform ios',
  ]);

  const coreJs = readText('assets/reader/js/core.js');
  if (coreJs.includes('\r\n')) {
    fail(
      'assets/reader/js/core.js contains CRLF line endings (breaks readerLinkTap.test.ts). Convert to LF.',
    );
  }
}

function checkNativePatches() {
  const iosCustomizations = readText('plugins/withIosCustomizations.js');
  if (
    iosCustomizations.includes(
      '[_bridge respondsToSelector:@selector(runtime)]',
    )
  ) {
    fail(
      'plugins/withIosCustomizations.js must not guard _bridge with respondsToSelector:@selector(runtime) (RCTBridgeProxy is an NSProxy without that override and fails OPSQLite.install()).',
    );
  }

  const opSqlitePath = path.join(
    ROOT,
    'node_modules',
    '@op-engineering',
    'op-sqlite',
    'ios',
    'OPSQLite.mm',
  );
  if (!fs.existsSync(opSqlitePath)) {
    warn(
      'node_modules/@op-engineering/op-sqlite/ios/OPSQLite.mm not present; skipping native patch check.',
    );
    return;
  }
  const mm = fs.readFileSync(opSqlitePath, 'utf8');
  if (!mm.includes('RCTCxxBridge')) {
    return;
  }
  if (mm.includes('OPSQLiteRuntime')) {
    return;
  }
  const patchRe =
    /RCTCxxBridge \*cxxBridge = \(RCTCxxBridge \*\)_bridge;\r?\n\s*if \(cxxBridge == nil\) \{\r?\n\s*return @false;\r?\n\s*\}\r?\n\r?\n\s*auto jsiRuntime = \(facebook::jsi::Runtime \*\)cxxBridge\.runtime;/;
  if (!patchRe.test(mm)) {
    fail(
      'OPSQLite.mm contains RCTCxxBridge but no longer matches patchOpSqliteForRn88 in plugins/withIosCustomizations.js.',
    );
  }
}

checkAndroidApiGuards();
checkIosCounterparts();
checkIosAndEpubWiring();
checkNativePatches();

for (const w of warnings) {
  process.stderr.write(`[WARN] ${w}\n`);
}

if (errors.length > 0) {
  for (const err of errors) {
    process.stderr.write(`[FAIL] ${err}\n`);
  }
  process.stderr.write(
    `\nverify-ios-port failed with ${errors.length} error(s) and ${warnings.length} warning(s).\n`,
  );
  process.exit(1);
}

process.stdout.write(
  `[PASS] verify-ios-port passed (${warnings.length} warning(s), 0 errors).\n`,
);
