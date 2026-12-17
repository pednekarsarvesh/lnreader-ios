const {
  IOSConfig,
  withDangerousMod,
  withXcodeProject,
} = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

const ASSET_SUBDIRS = ['css', 'js', 'fonts'];

function copyReaderAssetSubdirs(sourceRoot, destRoot) {
  fs.mkdirSync(destRoot, { recursive: true });
  for (const subdir of ASSET_SUBDIRS) {
    const src = path.join(sourceRoot, subdir);
    const dest = path.join(destRoot, subdir);
    if (fs.existsSync(src)) {
      fs.cpSync(src, dest, { recursive: true });
    }
  }
}

function unquote(value) {
  return typeof value === 'string' ? value.replace(/^"|"$/g, '') : '';
}

const withReaderAssets = config => {
  config = withDangerousMod(config, [
    'android',
    modConfig => {
      const projectRoot = modConfig.modRequest.projectRoot;
      const platformRoot = modConfig.modRequest.platformProjectRoot;
      const assetsDir = path.join(platformRoot, 'app', 'src', 'main', 'assets');
      const sourceRoot = path.join(projectRoot, 'assets', 'reader');

      copyReaderAssetSubdirs(sourceRoot, assetsDir);
      return modConfig;
    },
  ]);

  config = withDangerousMod(config, [
    'ios',
    modConfig => {
      const projectRoot = modConfig.modRequest.projectRoot;
      const platformRoot = modConfig.modRequest.platformProjectRoot;
      const projectName = IOSConfig.XcodeUtils.getProjectName(projectRoot);
      const destAssetsRoot = path.join(
        platformRoot,
        projectName,
        'reader-assets',
      );
      const sourceRoot = path.join(projectRoot, 'assets', 'reader');

      fs.rmSync(destAssetsRoot, { recursive: true, force: true });
      copyReaderAssetSubdirs(sourceRoot, destAssetsRoot);
      return modConfig;
    },
  ]);

  config = withXcodeProject(config, modConfig => {
    const projectRoot = modConfig.modRequest.projectRoot;
    const projectName = IOSConfig.XcodeUtils.getProjectName(projectRoot);
    const project = modConfig.modResults;
    const resourcePath = `${projectName}/reader-assets`;

    const fileRefs = project.pbxFileReferenceSection();
    const hasReaderAssetsRef = Object.values(fileRefs).some(entry => {
      if (!entry || typeof entry !== 'object') {
        return false;
      }
      const entryPath = unquote(entry.path);
      const entryName = unquote(entry.name);
      return (
        entryPath === resourcePath ||
        entryPath === 'reader-assets' ||
        entryName === 'reader-assets'
      );
    });

    if (!hasReaderAssetsRef && !project.hasFile(resourcePath)) {
      IOSConfig.XcodeUtils.addResourceFileToGroup({
        filepath: resourcePath,
        groupName: projectName,
        project,
        isBuildFile: true,
        verbose: false,
      });
    }

    const updatedFileRefs = project.pbxFileReferenceSection();
    for (const key of Object.keys(updatedFileRefs)) {
      const entry = updatedFileRefs[key];
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      const entryPath = unquote(entry.path);
      const entryName = unquote(entry.name);
      if (
        entryPath === resourcePath ||
        entryPath === 'reader-assets' ||
        entryName === 'reader-assets'
      ) {
        entry.lastKnownFileType = 'folder';
        delete entry.explicitFileType;
        delete entry.fileEncoding;
      }
    }

    return modConfig;
  });

  return config;
};

module.exports = withReaderAssets;
