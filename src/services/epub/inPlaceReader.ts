import { Platform } from 'react-native';
import NativeFile, { type DirectoryFileEntry } from '@modules/native-file';
import NativeZipArchive from '@modules/native-zip-archive';
import {
  NovelStatus,
  type ChapterItem,
  type SourceNovel,
} from '@plugins/types';
import { getMMKVObject, setMMKVObject } from '@utils/mmkv/mmkv';
import {
  buildInPlaceChapterRef,
  extractChapterDependencies,
  extractCssDependencies,
  extractHtmlTitle,
  normalizeZipPath,
  parseContainerXml,
  parseInPlaceChapterRef,
  parseNavToc,
  parseNcxToc,
  parseOpfXml,
  rewriteCssUrls,
  rewriteInPlaceChapterHtml,
  safeDecodeUriComponent,
  stripEpubExtension,
  toSafeFileUri,
} from './inPlaceEpubParser';

export const LINKED_EPUB_FOLDERS_KEY = 'LINKED_EPUB_FOLDERS';
export const LINKED_EPUB_FILES_KEY = 'LINKED_EPUB_FILES';
export const LINKED_FILES_GROUP_ID = '__linked_files__';
export const BUILTIN_IOS_FILES_FOLDER_ID = '__ios_app_documents__';

const INTERNAL_DOCUMENTS_PREFIXES = [
  'Plugins/',
  'Novels/',
  'Backups/',
  'in-place-epub/',
];

const COVER_EXTENSIONS = [
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.svg',
  '.avif',
  '.bmp',
  '.cover',
] as const;

const MAX_CACHED_CHAPTER_DIRS = 6;
const MAX_CSS_IMPORTS = 32;
const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

const recentChapterDirsByBook = new Map<string, string[]>();
const bookCacheLocks = new Map<string, Promise<void>>();

export interface LinkedEpubFolder {
  id: string;
  name: string;
  uri: string;
  addedAt: number;
  targetCategoryId?: number;
}

export interface FolderEpubEntry {
  id: string;
  name: string;
  fileName: string;
  path: string;
  uri: string;
  relativePath: string;
  size: number;
  modifiedAt: number;
  folderId: string;
  folderName: string;
  cover?: string;
}

const getCacheRoot = (): string => {
  const baseDir =
    NativeFile.ExternalCachesDirectoryPath ||
    NativeFile.DocumentDirectoryPath ||
    NativeFile.ExternalDirectoryPath;
  return `${baseDir}/in-place-epub`;
};

const fnv1aHash = (value: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
};

const getExtension = (entryPath: string, fallback = '.bin'): string => {
  const match = entryPath.match(/\.([a-zA-Z0-9]{1,8})$/);
  return match ? `.${match[1].toLowerCase()}` : fallback;
};

const escapeBasicHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const canonicalizeEpubUriForDedup = (uri: string): string => {
  const withoutScheme = uri.replace(/^file:\/\/(?:localhost)?/i, '');
  const decoded = safeDecodeUriComponent(withoutScheme);
  return decoded.replace(/^\/private\/var\//, '/var/').replace(/\/+$/, '');
};

export const buildInPlaceNovelPath = (uri: string): string => {
  const trimmed = uri.trim();
  if (!trimmed) {
    return trimmed;
  }
  if (trimmed.startsWith('in-place://') || trimmed.startsWith('content://')) {
    return trimmed;
  }
  return canonicalizeEpubUriForDedup(trimmed);
};

export const resolveInPlaceEpubPath = async (
  pathOrUri: string,
): Promise<string> => {
  if (Platform.OS !== 'ios' || !NativeFile.DocumentDirectoryPath) {
    return pathOrUri;
  }
  const isFileUri = /^file:\/\//i.test(pathOrUri);
  const rawPath = isFileUri
    ? safeDecodeUriComponent(pathOrUri.slice('file://'.length))
    : pathOrUri;
  const match = rawPath.match(
    /\/Containers\/Data\/Application\/[^/]+\/Documents\/(.+)$/,
  );
  if (!match) {
    return pathOrUri;
  }
  try {
    if (await NativeFile.exists(pathOrUri)) {
      return pathOrUri;
    }
  } catch {
    // Try relocated Documents path below
  }
  const relocatedPosix = `${NativeFile.DocumentDirectoryPath.replace(/\/+$/, '')}/${match[1]}`;
  try {
    if (await NativeFile.exists(relocatedPosix)) {
      return isFileUri ? toSafeFileUri(relocatedPosix) : relocatedPosix;
    }
  } catch {
    // Keep original path if relocated file is absent
  }
  return pathOrUri;
};

const getEpubFingerprint = async (epubPathOrUri: string): Promise<string> => {
  try {
    const size = await NativeFile.fileSize(epubPathOrUri);
    return Number.isFinite(size) && size > 0 ? String(size) : '0';
  } catch {
    return '0';
  }
};

const withBookCacheLock = async <T>(
  bookDir: string,
  task: () => Promise<T>,
): Promise<T> => {
  const previous = bookCacheLocks.get(bookDir) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => {
    release = resolve;
  });
  bookCacheLocks.set(bookDir, current);
  await previous.catch(() => {});
  try {
    return await task();
  } finally {
    release();
    if (bookCacheLocks.get(bookDir) === current) {
      bookCacheLocks.delete(bookDir);
    }
  }
};

const readArchiveTextIfExists = async (
  handle: number,
  entryPath: string,
): Promise<string | null> => {
  const normalized = normalizeZipPath(entryPath);
  if (!normalized) {
    return null;
  }
  try {
    if (!(await NativeZipArchive.archiveEntryExists(handle, normalized))) {
      return null;
    }
    return await NativeZipArchive.readArchiveFile(handle, normalized);
  } catch {
    return null;
  }
};

export const getLinkedEpubFolders = (): LinkedEpubFolder[] =>
  getMMKVObject<LinkedEpubFolder[]>(LINKED_EPUB_FOLDERS_KEY) ?? [];

export const listLinkedEpubFolders = getLinkedEpubFolders;

export const addLinkedEpubFolder = async (
  targetCategoryId?: number,
): Promise<LinkedEpubFolder | null> => {
  try {
    const selected = await NativeFile.pickDirectory();
    const folders = getLinkedEpubFolders();
    const selectedCanonical = canonicalizeEpubUriForDedup(selected.uri);
    const existingIndex = folders.findIndex(
      folder => canonicalizeEpubUriForDedup(folder.uri) === selectedCanonical,
    );
    if (existingIndex !== -1) {
      const existing = folders[existingIndex];
      if (
        targetCategoryId !== undefined &&
        existing.targetCategoryId !== targetCategoryId
      ) {
        const updated: LinkedEpubFolder = {
          ...existing,
          targetCategoryId,
        };
        const nextFolders = [...folders];
        nextFolders[existingIndex] = updated;
        setMMKVObject(LINKED_EPUB_FOLDERS_KEY, nextFolders);
        return updated;
      }
      return existing;
    }
    const nextFolder: LinkedEpubFolder = {
      id: fnv1aHash(selected.uri),
      name: selected.name || 'Selected folder',
      uri: selected.uri,
      addedAt: Date.now(),
      ...(targetCategoryId !== undefined ? { targetCategoryId } : {}),
    };
    setMMKVObject(LINKED_EPUB_FOLDERS_KEY, [nextFolder, ...folders]);
    return nextFolder;
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (code === 'ECANCELLED') {
      return null;
    }
    throw error;
  }
};

export const pickAndLinkEpubFolder = addLinkedEpubFolder;

export const removeLinkedEpubFolder = (
  folderId: string,
): LinkedEpubFolder[] => {
  const remaining = getLinkedEpubFolders().filter(
    folder => folder.id !== folderId,
  );
  setMMKVObject(LINKED_EPUB_FOLDERS_KEY, remaining);
  return remaining;
};

export interface LinkedEpubFile {
  id: string;
  name: string;
  fileName: string;
  path: string;
  uri: string;
  size: number;
  modifiedAt: number;
  addedAt: number;
}

export const getLinkedEpubFiles = (): LinkedEpubFile[] =>
  getMMKVObject<LinkedEpubFile[]>(LINKED_EPUB_FILES_KEY) ?? [];

export const addLinkedEpubFiles = async (): Promise<LinkedEpubFile[]> => {
  try {
    let picked: DirectoryFileEntry[] = [];
    if (NativeFile.pickDocuments) {
      picked = await NativeFile.pickDocuments('application/epub+zip', true);
    } else {
      const uri = await NativeFile.pickDocument('application/epub+zip');
      if (uri) {
        const cleanUri = uri.split('?')[0];
        const rawName = safeDecodeUriComponent(
          cleanUri.split('/').pop() || 'book.epub',
        );
        picked = [
          {
            name: rawName,
            path: uri,
            uri,
            relativePath: rawName,
            size: 0,
            modifiedAt: Date.now(),
          },
        ];
      }
    }

    const epubFiles = picked.filter(
      item =>
        /\.epub$/i.test(item.name) ||
        /\.epub(?:[?#].*)?$/i.test(item.uri || ''),
    );
    if (epubFiles.length === 0) {
      return [];
    }

    const existing = getLinkedEpubFiles();
    const existingByCanonical = new Map(
      existing.map(file => [canonicalizeEpubUriForDedup(file.uri), file]),
    );
    const added: LinkedEpubFile[] = [];
    const selected: LinkedEpubFile[] = [];
    const seenInPick = new Set<string>();

    for (const file of epubFiles) {
      const targetUri = file.uri || file.path;
      if (!targetUri) {
        continue;
      }
      const canonical = canonicalizeEpubUriForDedup(targetUri);
      if (seenInPick.has(canonical)) {
        continue;
      }
      seenInPick.add(canonical);
      const alreadyLinked = existingByCanonical.get(canonical);
      if (alreadyLinked) {
        selected.push(alreadyLinked);
        continue;
      }
      const nextFile: LinkedEpubFile = {
        id: `${LINKED_FILES_GROUP_ID}:${fnv1aHash(targetUri)}`,
        name: stripEpubExtension(file.name),
        fileName: file.name,
        path: file.path || targetUri,
        uri: targetUri,
        size: file.size || 0,
        modifiedAt: file.modifiedAt || Date.now(),
        addedAt: Date.now(),
      };
      existingByCanonical.set(canonical, nextFile);
      added.push(nextFile);
      selected.push(nextFile);
    }

    if (added.length > 0) {
      setMMKVObject(LINKED_EPUB_FILES_KEY, [...added, ...existing]);
    }
    return selected;
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (code === 'ECANCELLED') {
      return [];
    }
    throw error;
  }
};

export const pickAndLinkEpubFiles = addLinkedEpubFiles;

export const clearLinkedEpubFiles = (): LinkedEpubFile[] => {
  setMMKVObject(LINKED_EPUB_FILES_KEY, []);
  return [];
};

export const listLinkedFileEpubEntries = async (
  files: readonly LinkedEpubFile[],
  folderName: string,
): Promise<FolderEpubEntry[]> => {
  const entries: FolderEpubEntry[] = [];
  for (const file of files) {
    const resolvedUri = await resolveInPlaceEpubPath(file.uri);
    const cover = await resolveCachedCoverIfPresent(
      resolvedUri,
      file.size > 0 ? String(file.size) : undefined,
    );
    entries.push({
      id: file.id,
      name: file.name,
      fileName: file.fileName,
      path: file.path,
      uri: resolvedUri,
      relativePath: file.fileName,
      size: file.size,
      modifiedAt: file.modifiedAt,
      folderId: LINKED_FILES_GROUP_ID,
      folderName,
      cover,
    });
  }
  return entries;
};

export const ensureDefaultIosFilesFolder = async (
  label = 'On My iPhone → LNReader',
): Promise<LinkedEpubFolder | null> => {
  if (Platform.OS !== 'ios') {
    return null;
  }
  const docsPath = NativeFile.DocumentDirectoryPath;
  if (!docsPath) {
    return null;
  }
  try {
    await NativeFile.mkdir(`${docsPath}/EPUBs`);
  } catch {
    // Keep scanning Documents even if EPUBs subfolder creation fails
  }
  return {
    id: BUILTIN_IOS_FILES_FOLDER_ID,
    name: label,
    uri: docsPath,
    addedAt: 0,
  };
};

const resolveCachedCoverIfPresent = async (
  epubTarget: string,
  expectedFingerprint?: string,
): Promise<string | undefined> => {
  const coversDir = `${getCacheRoot()}/covers`;
  const bookKey = fnv1aHash(epubTarget);
  const metaPath = `${coversDir}/${bookKey}.meta.json`;

  if (expectedFingerprint && expectedFingerprint !== '0') {
    try {
      if (await NativeFile.exists(metaPath)) {
        const meta = JSON.parse(await NativeFile.readFile(metaPath)) as {
          fingerprint?: string;
          coverPath?: string;
        };
        if (meta.fingerprint && meta.fingerprint !== expectedFingerprint) {
          return undefined;
        }
        if (meta.coverPath && (await NativeFile.exists(meta.coverPath))) {
          return toSafeFileUri(meta.coverPath);
        }
      }
    } catch {
      // Fall back to extension scan
    }
  }

  for (const ext of COVER_EXTENSIONS) {
    const candidate = `${coversDir}/${bookKey}${ext}`;
    if (await NativeFile.exists(candidate)) {
      return toSafeFileUri(candidate);
    }
  }
  return undefined;
};

const listRawFolderEpubs = async (
  folder: LinkedEpubFolder,
): Promise<DirectoryFileEntry[]> => {
  if (NativeFile.listDirectoryFiles) {
    return await NativeFile.listDirectoryFiles(folder.uri, ['epub'], true);
  }
  const items = await NativeFile.readDir(folder.uri);
  return items
    .filter(item => !item.isDirectory && /\.epub$/i.test(item.name))
    .map(item => ({
      name: item.name,
      path: item.path,
      uri:
        item.path.startsWith('content://') || item.path.startsWith('file://')
          ? item.path
          : toSafeFileUri(item.path),
      relativePath: item.name,
      size: 0,
      modifiedAt: 0,
    }));
};

export const listFolderEpubEntries = async (
  folders: readonly LinkedEpubFolder[],
): Promise<FolderEpubEntry[]> => {
  const allEntries: FolderEpubEntry[] = [];

  for (const folder of folders) {
    try {
      const rawFiles = await listRawFolderEpubs(folder);
      const filteredRawFiles =
        folder.id === BUILTIN_IOS_FILES_FOLDER_ID
          ? rawFiles.filter(file => {
              const rel = file.relativePath || file.name;
              return !INTERNAL_DOCUMENTS_PREFIXES.some(prefix =>
                rel.startsWith(prefix),
              );
            })
          : rawFiles;
      const sorted = [...filteredRawFiles].sort((a, b) =>
        naturalCollator.compare(
          a.relativePath || a.name,
          b.relativePath || b.name,
        ),
      );
      for (const file of sorted) {
        const targetUri = file.uri || file.path;
        const cover = await resolveCachedCoverIfPresent(
          targetUri,
          file.size > 0 ? String(file.size) : undefined,
        );
        allEntries.push({
          id: `${folder.id}:${fnv1aHash(targetUri)}`,
          name: stripEpubExtension(file.name),
          fileName: file.name,
          path: file.path,
          uri: targetUri,
          relativePath: file.relativePath || file.name,
          size: file.size,
          modifiedAt: file.modifiedAt,
          folderId: folder.id,
          folderName: folder.name,
          cover,
        });
      }
    } catch (error) {
      // Skip folders whose permission expired or became temporarily unavailable
      // oxlint-disable-next-line no-console
      console.warn(
        `[inPlaceReader] Failed to list EPUBs in folder "${folder.name}" (${folder.uri}):`,
        error,
      );
    }
  }

  return allEntries;
};

const touchRecentChapterDir = (bookDir: string, chapterDirName: string) => {
  const list = recentChapterDirsByBook.get(bookDir) ?? [];
  const next = list.filter(name => name !== chapterDirName);
  next.push(chapterDirName);
  recentChapterDirsByBook.set(bookDir, next);
  return next;
};

const pruneBookChapterCache = async (
  bookCacheDir: string,
  activeChapterDirName: string,
): Promise<void> => {
  try {
    const recent = touchRecentChapterDir(bookCacheDir, activeChapterDirName);
    const dirs = await NativeFile.readDir(bookCacheDir);
    const cacheDirs = dirs.filter(item => item.isDirectory);
    if (cacheDirs.length <= MAX_CACHED_CHAPTER_DIRS) {
      return;
    }
    const recentIndex = new Map(recent.map((name, idx) => [name, idx]));
    const evictable = cacheDirs
      .filter(dir => dir.name !== activeChapterDirName)
      .sort(
        (a, b) =>
          (recentIndex.get(a.name) ?? -1) - (recentIndex.get(b.name) ?? -1),
      );
    const staleCount = cacheDirs.length - MAX_CACHED_CHAPTER_DIRS;
    for (const dir of evictable.slice(0, staleCount)) {
      await NativeFile.unlink(dir.path).catch(() => {});
    }
  } catch {
    // Ignore cache pruning failures
  }
};

export const openAndParseInPlaceEpub = async (
  epubPathOrUri: string,
): Promise<SourceNovel> => {
  const resolvedEpubTarget = await resolveInPlaceEpubPath(epubPathOrUri);
  const fingerprint = await getEpubFingerprint(resolvedEpubTarget);
  const handle = await NativeZipArchive.openArchive(resolvedEpubTarget);
  try {
    const containerXml = await readArchiveTextIfExists(
      handle,
      'META-INF/container.xml',
    );
    if (!containerXml) {
      throw new Error('Invalid EPUB: META-INF/container.xml not found.');
    }

    const opfPath = parseContainerXml(containerXml);
    if (!opfPath) {
      throw new Error('Invalid EPUB: root OPF path not found.');
    }

    const opfXml = await readArchiveTextIfExists(handle, opfPath);
    if (!opfXml) {
      throw new Error(`Invalid EPUB: OPF file '${opfPath}' could not be read.`);
    }

    const opf = parseOpfXml(opfXml, opfPath);

    const tocTitles: Record<string, string> = {};
    if (opf.navPath) {
      const navHtml = await readArchiveTextIfExists(handle, opf.navPath);
      if (navHtml) {
        Object.assign(tocTitles, parseNavToc(navHtml, opf.navPath));
      }
    }
    if (opf.tocPath) {
      const ncxXml = await readArchiveTextIfExists(handle, opf.tocPath);
      if (ncxXml) {
        const ncxMap = parseNcxToc(ncxXml, opf.tocPath);
        for (const [entryPath, label] of Object.entries(ncxMap)) {
          if (!tocTitles[entryPath]) {
            tocTitles[entryPath] = label;
          }
        }
      }
    }

    const fallbackFileName = stripEpubExtension(
      safeDecodeUriComponent(
        resolvedEpubTarget.split('/').pop() || 'Untitled EPUB',
      ),
    );

    let coverUri = await resolveCachedCoverIfPresent(
      resolvedEpubTarget,
      fingerprint,
    );
    if (!coverUri && opf.coverPath) {
      try {
        const coverExt = getExtension(opf.coverPath, '.cover');
        const coversDir = `${getCacheRoot()}/covers`;
        await NativeFile.mkdir(coversDir);
        const bookKey = fnv1aHash(resolvedEpubTarget);
        for (const ext of COVER_EXTENSIONS) {
          const oldPath = `${coversDir}/${bookKey}${ext}`;
          if (await NativeFile.exists(oldPath)) {
            await NativeFile.unlink(oldPath).catch(() => {});
          }
        }
        const coverDest = `${coversDir}/${bookKey}${coverExt}`;
        await NativeZipArchive.extractArchiveFile(
          handle,
          opf.coverPath,
          coverDest,
        );
        await NativeFile.writeFile(
          `${coversDir}/${bookKey}.meta.json`,
          JSON.stringify({ fingerprint, coverPath: coverDest }),
        ).catch(() => {});
        coverUri = toSafeFileUri(coverDest);
      } catch {
        // Optional cover extraction failure should never block reading
      }
    }

    const chapters: ChapterItem[] = opf.spineItems.map((spineItem, index) => {
      const baseTitle =
        tocTitles[spineItem.resolvedPath] || `Chapter ${index + 1}`;
      return {
        name: baseTitle,
        chapterNumber: index + 1,
        path: buildInPlaceChapterRef(epubPathOrUri, spineItem.resolvedPath),
      };
    });

    if (!chapters.length) {
      throw new Error('No readable chapters found inside EPUB spine.');
    }

    return {
      id: undefined,
      name: opf.title || fallbackFileName,
      path: epubPathOrUri,
      cover: coverUri,
      author: opf.author,
      summary: opf.summary,
      genres: opf.genres,
      status: NovelStatus.Completed,
      chapters,
    };
  } finally {
    await NativeZipArchive.closeArchive(handle).catch(() => {});
  }
};

export const loadInPlaceEpubChapter = async (
  chapterRef: string,
): Promise<string> => {
  const parsed = parseInPlaceChapterRef(chapterRef);
  if (!parsed) {
    throw new Error(`Invalid in-place EPUB chapter reference: ${chapterRef}`);
  }

  const resolvedEpubPath = await resolveInPlaceEpubPath(parsed.epubPath);
  const fingerprint = await getEpubFingerprint(resolvedEpubPath);
  const handle = await NativeZipArchive.openArchive(resolvedEpubPath);
  try {
    const rawHtml = await readArchiveTextIfExists(handle, parsed.entryPath);
    if (rawHtml === null) {
      throw new Error(
        `Chapter entry '${parsed.entryPath}' not found inside EPUB.`,
      );
    }

    const deps = extractChapterDependencies(rawHtml, parsed.entryPath);

    const visitedCss = new Set<string>();
    const orderedCssEntries: { entryPath: string; cssText: string }[] = [];
    const cssAssetPaths = new Set<string>();

    const loadCssWithImports = async (cssEntryPath: string) => {
      const normalized = normalizeZipPath(cssEntryPath);
      if (
        !normalized ||
        visitedCss.has(normalized) ||
        visitedCss.size >= MAX_CSS_IMPORTS
      ) {
        return;
      }
      visitedCss.add(normalized);
      const css = await readArchiveTextIfExists(handle, normalized);
      if (!css) {
        return;
      }
      const cssDeps = extractCssDependencies(css, normalized);
      for (const imp of cssDeps.importPaths) {
        await loadCssWithImports(imp);
      }
      for (const assetPath of cssDeps.assetPaths) {
        cssAssetPaths.add(assetPath);
      }
      orderedCssEntries.push({ entryPath: normalized, cssText: css });
    };

    for (const cssPath of deps.cssPaths) {
      await loadCssWithImports(cssPath);
    }

    const allAssetPaths = Array.from(
      new Set([...deps.imagePaths, ...cssAssetPaths]),
    );
    const bookDir = `${getCacheRoot()}/chapters/${fnv1aHash(resolvedEpubPath)}`;
    const chapterDirName = fnv1aHash(parsed.entryPath);
    const chapterDir = `${bookDir}/${chapterDirName}`;
    const assetUriByEntryPath: Record<string, string> = {};

    if (allAssetPaths.length > 0) {
      await withBookCacheLock(bookDir, async () => {
        const fingerprintPath = `${bookDir}/.fingerprint`;
        if (fingerprint !== '0') {
          let storedFingerprint: string | null = null;
          try {
            if (await NativeFile.exists(fingerprintPath)) {
              storedFingerprint = (
                await NativeFile.readFile(fingerprintPath)
              ).trim();
            }
          } catch {
            storedFingerprint = null;
          }
          if (storedFingerprint && storedFingerprint !== fingerprint) {
            await NativeFile.unlink(bookDir).catch(() => {});
            recentChapterDirsByBook.delete(bookDir);
          }
        }

        await NativeFile.mkdir(chapterDir);
        if (fingerprint !== '0') {
          await NativeFile.writeFile(fingerprintPath, fingerprint).catch(
            () => {},
          );
        }

        for (let i = 0; i < allAssetPaths.length; i++) {
          const assetEntry = allAssetPaths[i];
          const ext = getExtension(assetEntry, '.img');
          const destPath = `${chapterDir}/img_${fnv1aHash(assetEntry)}${ext}`;
          try {
            if (!(await NativeFile.exists(destPath))) {
              if (
                await NativeZipArchive.archiveEntryExists(handle, assetEntry)
              ) {
                await NativeZipArchive.extractArchiveFile(
                  handle,
                  assetEntry,
                  destPath,
                );
              }
            }
            if (await NativeFile.exists(destPath)) {
              assetUriByEntryPath[assetEntry] = toSafeFileUri(destPath);
            }
          } catch {
            // Skip broken asset reference without blocking text
          }
        }

        await pruneBookChapterCache(bookDir, chapterDirName);
      });
    }

    const cssBlocks = orderedCssEntries.map(({ entryPath, cssText }) =>
      rewriteCssUrls(cssText, entryPath, assetUriByEntryPath, true),
    );

    const titleFallback = extractHtmlTitle(rawHtml);
    const html = rewriteInPlaceChapterHtml({
      rawHtml,
      chapterEntryPath: parsed.entryPath,
      cssBlocks,
      imageUriByEntryPath: assetUriByEntryPath,
    });

    if (html.trim()) {
      return html;
    }
    return titleFallback ? `<p>${escapeBasicHtml(titleFallback)}</p>` : '';
  } finally {
    await NativeZipArchive.closeArchive(handle).catch(() => {});
  }
};
