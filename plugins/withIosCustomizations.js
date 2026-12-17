const fs = require('fs');
const path = require('path');
const {
  withDangerousMod,
  withInfoPlist,
  withPodfile,
} = require('@expo/config-plugins');

const EPUB_DOCUMENT_TYPE = {
  CFBundleTypeName: 'EPUB Publication',
  CFBundleTypeRole: 'Viewer',
  LSHandlerRank: 'Alternate',
  LSItemContentTypes: ['org.idpf.epub-container'],
};

const writeFileBreakingHardlinks = (filePath, contents) => {
  try {
    fs.unlinkSync(filePath);
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      throw error;
    }
  }
  fs.writeFileSync(filePath, contents, 'utf8');
};

const patchOpSqliteForRn88 = projectRoot => {
  const opSqlitePath = path.join(
    projectRoot,
    'node_modules',
    '@op-engineering',
    'op-sqlite',
    'ios',
    'OPSQLite.mm',
  );
  if (!fs.existsSync(opSqlitePath)) {
    return;
  }

  let contents = fs.readFileSync(opSqlitePath, 'utf8');
  if (!contents.includes('RCTCxxBridge')) {
    return;
  }

  const runtimeBridgePattern =
    /RCTCxxBridge \*cxxBridge = \(RCTCxxBridge \*\)_bridge;\r?\n\s*if \(cxxBridge == nil\) \{\r?\n\s*return @false;\r?\n\s*\}\r?\n\r?\n\s*auto jsiRuntime = \(facebook::jsi::Runtime \*\)cxxBridge\.runtime;/;
  if (!runtimeBridgePattern.test(contents)) {
    return;
  }

  const updated = contents
    .replace(
      '@implementation OPSQLite',
      contents.includes('OPSQLiteRuntime')
        ? '@implementation OPSQLite'
        : '// RN 0.88 drops RCTCxxBridge; bridgeless _bridge still responds to -runtime\n@interface RCTBridge (OPSQLiteRuntime)\n- (void *)runtime;\n@end\n\n@implementation OPSQLite',
    )
    .replace(
      runtimeBridgePattern,
      'if (_bridge == nil || ![_bridge respondsToSelector:@selector(runtime)]) {\n    return @false;\n  }\n\n  auto jsiRuntime = (facebook::jsi::Runtime *)[_bridge runtime];',
    );

  if (updated !== contents) {
    writeFileBreakingHardlinks(opSqlitePath, updated);
  }
};

const patchExpoModulesJsiForSwift62 = projectRoot => {
  const jsObjectPath = path.join(
    projectRoot,
    'node_modules',
    'expo-modules-jsi',
    'apple',
    'Sources',
    'ExpoModulesJSI',
    'Runtime',
    'Values',
    'JavaScriptObject.swift',
  );
  if (!fs.existsSync(jsObjectPath)) {
    return;
  }

  let contents = fs.readFileSync(jsObjectPath, 'utf8');
  if (
    contents.includes('UncheckedSendable(slot)') ||
    contents.includes('nonisolated(unsafe) let slot')
  ) {
    return;
  }

  const targetPattern =
    /try runtime\._withUnsafeGuaranteedRef \{ runtime in\r?\n\s*try JavaScriptActor\.assumeIsolated \{\r?\n\s*try encode\(JavaScriptValue\.Slot\(slot\), runtime\)\r?\n\s*\}\r?\n\s*\}/;
  if (!targetPattern.test(contents)) {
    return;
  }

  contents = contents.replace(
    targetPattern,
    [
      'let sendableSlot = UncheckedSendable(slot)',
      '    try runtime._withUnsafeGuaranteedRef { runtime in',
      '      try JavaScriptActor.assumeIsolated {',
      '        try encode(JavaScriptValue.Slot(sendableSlot.value), runtime)',
      '      }',
      '    }',
    ].join('\n'),
  );

  writeFileBreakingHardlinks(jsObjectPath, contents);
};

const readReaderFontResourcePaths = projectRoot => {
  const fontsDir = path.join(projectRoot, 'assets', 'reader', 'fonts');
  if (!fs.existsSync(fontsDir)) {
    return [];
  }
  return fs
    .readdirSync(fontsDir)
    .filter(name => /\.(ttf|otf)$/i.test(name))
    .sort()
    .map(name => `reader-assets/fonts/${name}`);
};

const readPlistStringValue = (plistContents, key) => {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `<key>${escapedKey}</key>\\s*<string>([^<]+)</string>`,
  );
  const match = plistContents.match(pattern);
  return match ? match[1].trim() : null;
};

const applyOptionalGoogleSignInPlist = (infoPlist, projectRoot) => {
  const plistCandidates = [
    path.join(projectRoot, 'GoogleService-Info.plist'),
    path.join(projectRoot, 'ios', 'GoogleService-Info.plist'),
  ];
  const googlePlistPath = plistCandidates.find(candidate =>
    fs.existsSync(candidate),
  );
  if (!googlePlistPath) {
    return;
  }

  const contents = fs.readFileSync(googlePlistPath, 'utf8');
  const clientId = readPlistStringValue(contents, 'CLIENT_ID');
  const reversedClientId = readPlistStringValue(contents, 'REVERSED_CLIENT_ID');

  if (clientId && !infoPlist.GIDClientID) {
    infoPlist.GIDClientID = clientId;
  }
  if (reversedClientId) {
    const existingUrlTypes = Array.isArray(infoPlist.CFBundleURLTypes)
      ? infoPlist.CFBundleURLTypes
      : [];
    const hasReversedScheme = existingUrlTypes.some(
      entry =>
        Array.isArray(entry?.CFBundleURLSchemes) &&
        entry.CFBundleURLSchemes.includes(reversedClientId),
    );
    if (!hasReversedScheme) {
      infoPlist.CFBundleURLTypes = [
        ...existingUrlTypes,
        {
          CFBundleURLSchemes: [reversedClientId],
        },
      ];
    }
  }
};

const withIosCustomizations = config => {
  config = withInfoPlist(config, modConfig => {
    const infoPlist = modConfig.modResults;
    const projectRoot = modConfig.modRequest.projectRoot;

    infoPlist.UIFileSharingEnabled = true;
    infoPlist.LSSupportsOpeningDocumentsInPlace = true;

    if (!infoPlist.NSFaceIDUsageDescription) {
      infoPlist.NSFaceIDUsageDescription =
        'Allow LNReader to unlock your library with Face ID.';
    }

    const ats =
      typeof infoPlist.NSAppTransportSecurity === 'object' &&
      infoPlist.NSAppTransportSecurity !== null
        ? infoPlist.NSAppTransportSecurity
        : {};
    infoPlist.NSAppTransportSecurity = {
      ...ats,
      NSAllowsArbitraryLoads: true,
    };

    const existingModes = Array.isArray(infoPlist.UIBackgroundModes)
      ? infoPlist.UIBackgroundModes
      : [];
    const requiredModes = ['audio', 'fetch', 'processing'];
    infoPlist.UIBackgroundModes = [
      ...new Set([...existingModes, ...requiredModes]),
    ];

    const bundleId =
      modConfig.ios?.bundleIdentifier || 'com.rajarsheechatterjee.LNReader';
    const existingBgIdentifiers = Array.isArray(
      infoPlist.BGTaskSchedulerPermittedIdentifiers,
    )
      ? infoPlist.BGTaskSchedulerPermittedIdentifiers
      : [];
    infoPlist.BGTaskSchedulerPermittedIdentifiers = [
      ...new Set([
        ...existingBgIdentifiers,
        `${bundleId}.libraryUpdate`,
        `${bundleId}.automaticBackup`,
      ]),
    ];

    const readerFonts = readReaderFontResourcePaths(projectRoot);
    if (readerFonts.length > 0) {
      const existingFonts = Array.isArray(infoPlist.UIAppFonts)
        ? infoPlist.UIAppFonts
        : [];
      infoPlist.UIAppFonts = [...new Set([...existingFonts, ...readerFonts])];
    }

    applyOptionalGoogleSignInPlist(infoPlist, projectRoot);

    const existingTypes = Array.isArray(infoPlist.CFBundleDocumentTypes)
      ? infoPlist.CFBundleDocumentTypes
      : [];
    const hasEpubType = existingTypes.some(
      entry =>
        Array.isArray(entry?.LSItemContentTypes) &&
        entry.LSItemContentTypes.includes('org.idpf.epub-container'),
    );
    if (!hasEpubType) {
      infoPlist.CFBundleDocumentTypes = [...existingTypes, EPUB_DOCUMENT_TYPE];
    }

    return modConfig;
  });

  config = withPodfile(config, modConfig => {
    const snippet = `
    # Ensure all pods target at least iOS 16.4 and disable bitcode / resource bundle signing
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |build_config|
        deployment_target = build_config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'].to_f
        if deployment_target < 16.4
          build_config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '16.4'
        end
        if target.respond_to?(:product_type) && target.product_type == 'com.apple.product-type.bundle'
          build_config.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'
        end
      end
    end`;

    let contents = modConfig.modResults.contents;
    if (!contents.includes('lnreader-ios-modular-headers')) {
      const modularMarker = 'use_expo_modules!';
      if (contents.includes(modularMarker)) {
        contents = contents.replace(
          modularMarker,
          `${modularMarker}\n  # lnreader-ios-modular-headers\n  pod 'GoogleUtilities', :modular_headers => true\n  pod 'RecaptchaInterop', :modular_headers => true`,
        );
      }
    }
    if (!contents.includes('lnreader-ios-pod-deployment-target')) {
      const marker = 'post_install do |installer|';
      if (contents.includes(marker)) {
        contents = contents.replace(
          marker,
          `${marker}\n    # lnreader-ios-pod-deployment-target${snippet}`,
        );
      }
    }
    modConfig.modResults.contents = contents;
    return modConfig;
  });

  config = withDangerousMod(config, [
    'ios',
    modConfig => {
      patchOpSqliteForRn88(modConfig.modRequest.projectRoot);
      patchExpoModulesJsiForSwift62(modConfig.modRequest.projectRoot);
      return modConfig;
    },
  ]);

  return config;
};

module.exports = withIosCustomizations;
