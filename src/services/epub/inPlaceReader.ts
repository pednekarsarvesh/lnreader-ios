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
  extractHtmlTitle,
  normalizeZipPath,
  parseContainerXml,
  parseInPlaceChapterRef,
  parseNavToc,
  parseNcxToc,
  parseOpfXml,
  rewriteInPlaceChapterHtml,
  stripEpubExtension,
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

const MAX_CACHED_CHAPTER_DIRS = 6;
const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

export interface LinkedEpubFolder {
  id: string;
  name: string;
  uri: string;
  addedAt: number;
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

export const addLinkedEpubFolder =
  async (): Promise<LinkedEpubFolder | null> => {
    try {
      const selected = await NativeFile.pickDirectory();
      const folders = getLinkedEpubFolders();
      const existing = folders.find(folder => folder.uri === selected.uri);
      if (existing) {
        return existing;
      }
      const nextFolder: LinkedEpubFolder = {
        id: fnv1aHash(selected.uri),
        name: selected.name || 'Selected folder',
        uri: selected.uri,
        addedAt: Date.now(),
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
        const rawName = decodeURIComponent(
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

    const epubFiles = picked.filter(item => /\.epub$/i.test(item.name));
    if (epubFiles.length === 0) {
      return [];
    }

    const existing = getLinkedEpubFiles();
    const existingUris = new Set(existing.map(file => file.uri));
    const added: LinkedEpubFile[] = [];

    for (const file of epubFiles) {
      const targetUri = file.uri || file.path;
      if (!targetUri || existingUris.has(targetUri)) {
        continue;
      }
      existingUris.add(targetUri);
      added.push({
        id: `${LINKED_FILES_GROUP_ID}:${fnv1aHash(targetUri)}`,
        name: stripEpubExtension(file.name),
        fileName: file.name,
        path: file.path || targetUri,
        uri: targetUri,
        size: file.size || 0,
        modifiedAt: file.modifiedAt || Date.now(),
        addedAt: Date.now(),
      });
    }

    if (added.length > 0) {
      setMMKVObject(LINKED_EPUB_FILES_KEY, [...added, ...existing]);
    }
    return added;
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
    const cover = await resolveCachedCoverIfPresent(file.uri);
    entries.push({
      id: file.id,
      name: file.name,
      fileName: file.fileName,
      path: file.path,
      uri: file.uri,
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
): Promise<string | undefined> => {
  const coversDir = `${getCacheRoot()}/covers`;
  const bookKey = fnv1aHash(epubTarget);
  for (const ext of ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.cover']) {
    const candidate = `${coversDir}/${bookKey}${ext}`;
    if (await NativeFile.exists(candidate)) {
      return `file://${candidate}`;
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
          : `file://${item.path}`,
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
        const cover = await resolveCachedCoverIfPresent(targetUri);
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
    } catch {
      // Skip folders whose permission expired or became temporarily unavailable
    }
  }

  return allEntries;
};

const pruneBookChapterCache = async (bookCacheDir: string): Promise<void> => {
  try {
    const dirs = await NativeFile.readDir(bookCacheDir);
    const cacheDirs = dirs.filter(item => item.isDirectory);
    if (cacheDirs.length <= MAX_CACHED_CHAPTER_DIRS) {
      return;
    }
    const staleCount = cacheDirs.length - MAX_CACHED_CHAPTER_DIRS;
    for (const dir of cacheDirs.slice(0, staleCount)) {
      await NativeFile.unlink(dir.path).catch(() => {});
    }
  } catch {
    // Ignore cache pruning failures
  }
};

export const openAndParseInPlaceEpub = async (
  epubPathOrUri: string,
): Promise<SourceNovel> => {
  const handle = await NativeZipArchive.openArchive(epubPathOrUri);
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
      decodeURIComponent(epubPathOrUri.split('/').pop() || 'Untitled EPUB'),
    );

    let coverUri = await resolveCachedCoverIfPresent(epubPathOrUri);
    if (!coverUri && opf.coverPath) {
      try {
        const coverExt = getExtension(opf.coverPath, '.cover');
        const coversDir = `${getCacheRoot()}/covers`;
        await NativeFile.mkdir(coversDir);
        const coverDest = `${coversDir}/${fnv1aHash(epubPathOrUri)}${coverExt}`;
        await NativeZipArchive.extractArchiveFile(
          handle,
          opf.coverPath,
          coverDest,
        );
        coverUri = `file://${coverDest}`;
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

  const handle = await NativeZipArchive.openArchive(parsed.epubPath);
  try {
    const rawHtml = await readArchiveTextIfExists(handle, parsed.entryPath);
    if (rawHtml === null) {
      throw new Error(
        `Chapter entry '${parsed.entryPath}' not found inside EPUB.`,
      );
    }

    const deps = extractChapterDependencies(rawHtml, parsed.entryPath);
    const cssBlocks: string[] = [];
    for (const cssPath of deps.cssPaths) {
      const css = await readArchiveTextIfExists(handle, cssPath);
      if (css) {
        cssBlocks.push(css);
      }
    }

    const imageUriByEntryPath: Record<string, string> = {};
    if (deps.imagePaths.length > 0) {
      const bookDir = `${getCacheRoot()}/chapters/${fnv1aHash(parsed.epubPath)}`;
      const chapterDir = `${bookDir}/${fnv1aHash(parsed.entryPath)}`;
      await NativeFile.mkdir(chapterDir);

      for (let i = 0; i < deps.imagePaths.length; i++) {
        const imgEntry = deps.imagePaths[i];
        const ext = getExtension(imgEntry, '.img');
        const destPath = `${chapterDir}/img_${fnv1aHash(imgEntry)}${ext}`;
        try {
          if (!(await NativeFile.exists(destPath))) {
            if (await NativeZipArchive.archiveEntryExists(handle, imgEntry)) {
              await NativeZipArchive.extractArchiveFile(
                handle,
                imgEntry,
                destPath,
              );
            }
          }
          if (await NativeFile.exists(destPath)) {
            imageUriByEntryPath[imgEntry] = `file://${destPath}`;
          }
        } catch {
          // Skip broken image reference without blocking text
        }
      }

      void pruneBookChapterCache(bookDir);
    }

    const titleFallback = extractHtmlTitle(rawHtml);
    const html = rewriteInPlaceChapterHtml({
      rawHtml,
      chapterEntryPath: parsed.entryPath,
      cssBlocks,
      imageUriByEntryPath,
    });

    if (html.trim()) {
      return html;
    }
    return titleFallback ? `<p>${titleFallback}</p>` : '';
  } finally {
    await NativeZipArchive.closeArchive(handle).catch(() => {});
  }
};
