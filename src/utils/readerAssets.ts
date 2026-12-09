import { Platform } from 'react-native';
import NativeFile from '@modules/native-file';

const READER_CSS_FILES = [
  'index.css',
  'pageReader.css',
  'toolWrapper.css',
  'tts.css',
] as const;

const textAssetCache = new Map<string, string | null>();
const fontUrlCache = new Map<string, string | null>();

const getBundleAssetsDir = (): string | null => {
  if (Platform.OS !== 'ios' || !NativeFile.BundleResourcePath) {
    return null;
  }
  return `${NativeFile.BundleResourcePath}/reader-assets`;
};

const readBundledAssetText = (
  subdir: 'css' | 'js',
  filename: string,
): string | null => {
  const assetsDir = getBundleAssetsDir();
  if (!assetsDir || !NativeFile.readFileSync) {
    return null;
  }
  const key = `${subdir}/${filename}`;
  if (textAssetCache.has(key)) {
    return textAssetCache.get(key) ?? null;
  }
  const content = NativeFile.readFileSync(`${assetsDir}/${key}`) ?? null;
  textAssetCache.set(key, content);
  return content;
};

export const getReaderAssetsUriPrefix = (): string => {
  if (__DEV__) {
    return 'http://localhost:8081/assets';
  }
  if (Platform.OS === 'ios') {
    const bundlePath = NativeFile.BundleResourcePath;
    return bundlePath ? `file://${bundlePath}/reader-assets` : '';
  }
  return 'file:///android_asset';
};

export const getReaderCssTags = (assetsUriPrefix: string): string =>
  READER_CSS_FILES.map(filename => {
    const inlineCss = readBundledAssetText('css', filename);
    if (inlineCss !== null) {
      return `<style data-ln-asset="css/${filename}">${inlineCss}</style>`;
    }
    return `<link rel="stylesheet" href="${assetsUriPrefix}/css/${filename}">`;
  }).join('\n');

export const getReaderScriptTags = (
  assetsUriPrefix: string,
  scripts: readonly string[],
): string =>
  scripts
    .map(filename => {
      const inlineJs = readBundledAssetText('js', filename);
      if (inlineJs !== null) {
        const escaped = inlineJs.replace(/<\/script/gi, '<\\/script');
        return `<script data-ln-asset="js/${filename}">${escaped}</script>`;
      }
      return `<script src="${assetsUriPrefix}/js/${filename}"></script>`;
    })
    .join('\n');

export const getReaderFontUrl = (
  fontFamily: string | undefined,
  assetsUriPrefix: string,
): string | null => {
  if (!fontFamily) {
    return null;
  }
  const assetsDir = getBundleAssetsDir();
  if (assetsDir && NativeFile.readFileBase64Sync) {
    if (fontUrlCache.has(fontFamily)) {
      const cached = fontUrlCache.get(fontFamily);
      if (cached) {
        return cached;
      }
    } else {
      const base64 = NativeFile.readFileBase64Sync(
        `${assetsDir}/fonts/${fontFamily}.ttf`,
      );
      if (base64) {
        const dataUri = `data:font/ttf;base64,${base64}`;
        fontUrlCache.set(fontFamily, dataUri);
        return dataUri;
      }
      fontUrlCache.set(fontFamily, null);
    }
  }
  return `${assetsUriPrefix}/fonts/${fontFamily}.ttf`;
};

export const renderReaderFontFaceRule = (
  fontFamily: string | undefined,
  assetsUriPrefix: string,
): string => {
  const fontUrl = getReaderFontUrl(fontFamily, assetsUriPrefix);
  if (!fontFamily || !fontUrl) {
    return '';
  }
  return `@font-face {
  font-family: ${fontFamily};
  src: url("${fontUrl}");
}`;
};
