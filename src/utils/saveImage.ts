import { Platform, Share } from 'react-native';
import {
  EncodingType,
  readAsStringAsync,
  StorageAccessFramework,
  writeAsStringAsync,
} from 'expo-file-system/legacy';

import NativeFile from '@modules/native-file';
import { downloadFile } from '@plugins/helpers/fetch';
import type { ImageRequestInit } from '@plugins/types';

const IMAGE_EXTENSIONS = [
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'avif',
  'bmp',
  'svg',
];

const mimeTypeFor = (extension: string) => {
  switch (extension) {
    case 'jpg':
      return 'image/jpeg';
    case 'svg':
      return 'image/svg+xml';
    default:
      return `image/${extension}`;
  }
};

const extensionFromMimeSubtype = (subtype: string) => {
  const normalized = subtype.toLowerCase();
  if (normalized === 'jpeg') {
    return 'jpg';
  }
  if (normalized === 'svg+xml') {
    return 'svg';
  }
  return IMAGE_EXTENSIONS.includes(normalized) ? normalized : 'png';
};

const extensionFromUri = (uri: string) => {
  const raw = uri.split(/[?#]/)[0].split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_EXTENSIONS.includes(raw) ? raw : 'png';
};

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const decodeBase64 = (base64: string) => {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of base64) {
    const value = BASE64_ALPHABET.indexOf(char);
    if (value < 0) {
      continue;
    }
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return bytes;
};

const HEADER_LENGTH = 256;

/** Identifies an image format from the first bytes of the file. */
export const sniffImageExtension = (bytes: number[]): string | undefined => {
  const ascii = (start: number, end?: number) =>
    String.fromCharCode(...bytes.slice(start, end));
  if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') {
    return 'png';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg';
  }
  if (ascii(0, 4) === 'GIF8') {
    return 'gif';
  }
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    return 'webp';
  }
  if (ascii(4, 8) === 'ftyp' && ['avif', 'avis'].includes(ascii(8, 12))) {
    return 'avif';
  }
  if (ascii(0, 2) === 'BM') {
    return 'bmp';
  }
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(ascii(0))) {
    return 'svg';
  }
  return undefined;
};

/**
 * Downloaded chapter images are all stored as `<index>.b64.png`, whatever
 * their format, and remote URLs often have no extension, so the file's own
 * bytes decide its type.
 */
const detectFileExtension = async (path: string, fallback: string) => {
  try {
    const header = await readAsStringAsync(
      path.includes('://') ? path : `file://${path}`,
      { encoding: EncodingType.Base64, position: 0, length: HEADER_LENGTH },
    );
    return sniffImageExtension(decodeBase64(header)) ?? fallback;
  } catch {
    return fallback;
  }
};

export const sanitizeFileName = (name: string) =>
  name.replace(/[^a-zA-Z0-9]/g, '_');

const writeDataUri = async (
  directoryUri: string,
  baseName: string,
  uri: string,
) => {
  const commaIndex = uri.indexOf(',');
  const meta = uri.slice('data:'.length, commaIndex);
  const payload = uri.slice(commaIndex + 1);
  const [mimeType, ...params] = meta.split(';');
  const isBase64 = params.some(param => param.toLowerCase() === 'base64');
  const extension = extensionFromMimeSubtype(mimeType.split('/')[1] ?? '');

  const destination = await StorageAccessFramework.createFileAsync(
    directoryUri,
    `${baseName}.${extension}`,
    mimeTypeFor(extension),
  );
  await StorageAccessFramework.writeAsStringAsync(
    destination,
    isBase64 ? payload : decodeURIComponent(payload),
    { encoding: isBase64 ? EncodingType.Base64 : EncodingType.UTF8 },
  );
};

const copyLocalFile = async (
  directoryUri: string,
  baseName: string,
  path: string,
  fallbackExtension: string,
) => {
  const extension = await detectFileExtension(path, fallbackExtension);
  const destination = await StorageAccessFramework.createFileAsync(
    directoryUri,
    `${baseName}.${extension}`,
    mimeTypeFor(extension),
  );
  await NativeFile.copyFile(path, destination);
};

const getIosTempDir = () =>
  NativeFile.ExternalCachesDirectoryPath ||
  NativeFile.DocumentDirectoryPath ||
  NativeFile.ExternalDirectoryPath;

const toFileUri = (path: string) => {
  const normalized = path.startsWith('file://')
    ? path
    : `file://${path.startsWith('/') ? path : `/${path}`}`;
  return encodeURI(normalized);
};

const parseDataUri = (uri: string) => {
  const commaIndex = uri.indexOf(',');
  const meta = uri.slice('data:'.length, commaIndex);
  const payload = uri.slice(commaIndex + 1);
  const [mimeType, ...params] = meta.split(';');
  const isBase64 = params.some(param => param.toLowerCase() === 'base64');
  const extension = extensionFromMimeSubtype(mimeType.split('/')[1] ?? '');
  return { payload, isBase64, extension };
};

const saveImageOnIos = async ({
  uri,
  baseName,
  requestInit,
}: {
  uri: string;
  baseName: string;
  requestInit?: ImageRequestInit;
}): Promise<boolean> => {
  const tempDir = getIosTempDir();
  if (!tempDir) {
    throw new Error('Temporary directory unavailable');
  }
  const safeBase = sanitizeFileName(baseName) || 'image';
  const cleanupPaths: string[] = [];

  try {
    let sharePath: string;
    if (uri.startsWith('data:')) {
      const { payload, isBase64, extension } = parseDataUri(uri);
      sharePath = `${tempDir}/${safeBase}.${extension}`;
      cleanupPaths.push(sharePath);
      await writeAsStringAsync(
        toFileUri(sharePath),
        isBase64 ? payload : decodeURIComponent(payload),
        { encoding: isBase64 ? EncodingType.Base64 : EncodingType.UTF8 },
      );
    } else if (/^https?:/i.test(uri)) {
      const downloadPath = `${tempDir}/${safeBase}.download`;
      cleanupPaths.push(downloadPath);
      await downloadFile(
        uri,
        downloadPath,
        requestInit && { ...requestInit, headers: { ...requestInit.headers } },
      );
      const extension = await detectFileExtension(
        downloadPath,
        extensionFromUri(uri),
      );
      sharePath = `${tempDir}/${safeBase}.${extension}`;
      cleanupPaths.push(sharePath);
      await NativeFile.copyFile(downloadPath, sharePath);
    } else {
      const localUri = uri.split(/[?#]/)[0];
      const extension = await detectFileExtension(
        localUri,
        extensionFromUri(localUri),
      );
      sharePath = `${tempDir}/${safeBase}.${extension}`;
      cleanupPaths.push(sharePath);
      await NativeFile.copyFile(localUri, sharePath);
    }

    const result = await Share.share({ url: toFileUri(sharePath) });
    return result.action !== Share.dismissedAction;
  } finally {
    await Promise.all(
      cleanupPaths.map(path => NativeFile.unlink(path).catch(() => undefined)),
    );
  }
};

/**
 * Asks for a folder and writes the image at `uri` into it as
 * `<baseName>.<ext>`. Handles remote URLs, local paths (with or without a
 * `file://` scheme) and `data:` URIs.
 *
 * @returns `false` when the user did not grant a folder (or dismissed the iOS share sheet).
 */
export const saveImage = async ({
  uri,
  baseName,
  requestInit,
}: {
  uri: string;
  baseName: string;
  requestInit?: ImageRequestInit;
}): Promise<boolean> => {
  if (Platform.OS === 'ios') {
    return saveImageOnIos({ uri, baseName, requestInit });
  }

  const permissions =
    await StorageAccessFramework.requestDirectoryPermissionsAsync();
  if (!permissions.granted) {
    return false;
  }
  const { directoryUri } = permissions;

  if (uri.startsWith('data:')) {
    await writeDataUri(directoryUri, baseName, uri);
    return true;
  }

  if (/^https?:/i.test(uri)) {
    const tempPath = `${NativeFile.ExternalCachesDirectoryPath}/${baseName}.download`;
    try {
      // `downloadFile` merges default headers into the init it is given.
      await downloadFile(
        uri,
        tempPath,
        requestInit && { ...requestInit, headers: { ...requestInit.headers } },
      );
      await copyLocalFile(
        directoryUri,
        baseName,
        tempPath,
        extensionFromUri(uri),
      );
    } finally {
      await NativeFile.unlink(tempPath).catch(() => undefined);
    }
    return true;
  }

  await copyLocalFile(directoryUri, baseName, uri, extensionFromUri(uri));
  return true;
};
