import {
  addInPlaceNovelToLibrary,
  getInPlaceNovelCanonicalPaths,
} from '@database/queries/NovelQueries';
import { NovelStatus, type SourceNovel } from '@plugins/types';
import {
  hasLinkedEpubFolders,
  linkInPlaceEpubFilesToLibrary,
  linkInPlaceEpubFolderToLibrary,
  syncLinkedEpubFoldersToLibrary,
} from '../inPlaceLibrarySync';
import {
  canonicalizeEpubUriForDedup,
  listFolderEpubEntries,
  listLinkedEpubFolders,
  openAndParseInPlaceEpub,
  pickAndLinkEpubFiles,
  pickAndLinkEpubFolder,
  type FolderEpubEntry,
  type LinkedEpubFile,
  type LinkedEpubFolder,
} from '../inPlaceReader';

jest.mock('@database/queries/NovelQueries', () => ({
  addInPlaceNovelToLibrary: jest.fn(),
  getInPlaceNovelCanonicalPaths: jest.fn(),
}));

jest.mock('../inPlaceReader', () => ({
  canonicalizeEpubUriForDedup: jest.fn((uri: string) =>
    decodeURIComponent(uri.replace(/^file:\/\//i, ''))
      .replace(/^\/private\/var\//, '/var/')
      .replace(/\/+$/, ''),
  ),
  listFolderEpubEntries: jest.fn(),
  listLinkedEpubFolders: jest.fn(),
  openAndParseInPlaceEpub: jest.fn(),
  pickAndLinkEpubFiles: jest.fn(),
  pickAndLinkEpubFolder: jest.fn(),
}));

const mockedAddNovel = jest.mocked(addInPlaceNovelToLibrary);
const mockedGetPaths = jest.mocked(getInPlaceNovelCanonicalPaths);
const mockedPickFiles = jest.mocked(pickAndLinkEpubFiles);
const mockedPickFolder = jest.mocked(pickAndLinkEpubFolder);
const mockedListFolders = jest.mocked(listLinkedEpubFolders);
const mockedListEntries = jest.mocked(listFolderEpubEntries);
const mockedParseEpub = jest.mocked(openAndParseInPlaceEpub);
const mockedCanonicalize = jest.mocked(canonicalizeEpubUriForDedup);

const makeNovel = (path: string, name: string): SourceNovel => ({
  id: undefined,
  name,
  path,
  status: NovelStatus.Completed,
  chapters: [{ name: 'Chapter 1', path: `in-place://${path}/ch1.xhtml` }],
});

const makeLinkedFile = (uri: string, name: string): LinkedEpubFile => ({
  id: `id-${name}`,
  name,
  fileName: `${name}.epub`,
  path: uri,
  uri,
  size: 1024,
  modifiedAt: 1,
  addedAt: 1,
});

const makeEntry = (
  uri: string,
  name: string,
  folder: LinkedEpubFolder,
): FolderEpubEntry => ({
  id: `${folder.id}:${name}`,
  name,
  fileName: `${name}.epub`,
  path: uri,
  uri,
  relativePath: `${name}.epub`,
  size: 1024,
  modifiedAt: 1,
  folderId: folder.id,
  folderName: folder.name,
});

describe('inPlaceLibrarySync', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedCanonicalize.mockImplementation((uri: string) =>
      decodeURIComponent(uri.replace(/^file:\/\//i, ''))
        .replace(/^\/private\/var\//, '/var/')
        .replace(/\/+$/, ''),
    );
  });

  test('hasLinkedEpubFolders reflects MMKV folder list', () => {
    mockedListFolders.mockReturnValueOnce([]);
    expect(hasLinkedEpubFolders()).toBe(false);

    mockedListFolders.mockReturnValueOnce([
      { id: 'f1', name: 'Books', uri: 'file:///books', addedAt: 1 },
    ]);
    expect(hasLinkedEpubFolders()).toBe(true);
  });

  test('linkInPlaceEpubFilesToLibrary adds picked files into custom category', async () => {
    const file1 = makeLinkedFile('file:///docs/book1.epub', 'book1');
    const file2 = makeLinkedFile('file:///docs/book2.epub', 'book2');
    mockedPickFiles.mockResolvedValue([file1, file2]);
    mockedParseEpub
      .mockResolvedValueOnce(makeNovel(file1.uri, 'Book 1'))
      .mockResolvedValueOnce(makeNovel(file2.uri, 'Book 2'));
    mockedAddNovel
      .mockResolvedValueOnce({ id: 10, alreadyExists: false })
      .mockResolvedValueOnce({ id: 11, alreadyExists: true });

    const result = await linkInPlaceEpubFilesToLibrary(7);

    expect(result).toEqual({
      added: 1,
      skipped: 1,
      failed: 0,
      cancelled: false,
    });
    expect(mockedAddNovel).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ name: 'Book 1' }),
      7,
    );
    expect(mockedAddNovel).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ name: 'Book 2' }),
      7,
    );
  });

  test('linkInPlaceEpubFilesToLibrary handles cancellation and parse failures gracefully', async () => {
    mockedPickFiles.mockResolvedValueOnce([]);
    await expect(linkInPlaceEpubFilesToLibrary(3)).resolves.toEqual({
      added: 0,
      skipped: 0,
      failed: 0,
      cancelled: true,
    });
    expect(mockedParseEpub).not.toHaveBeenCalled();

    const good = makeLinkedFile('file:///docs/good.epub', 'good');
    const bad = makeLinkedFile('file:///docs/bad.epub', 'bad');
    mockedPickFiles.mockResolvedValueOnce([bad, good]);
    mockedParseEpub
      .mockRejectedValueOnce(new Error('Corrupt EPUB'))
      .mockResolvedValueOnce(makeNovel(good.uri, 'Good Book'));
    mockedAddNovel.mockResolvedValueOnce({ id: 20, alreadyExists: false });

    await expect(linkInPlaceEpubFilesToLibrary(3)).resolves.toEqual({
      added: 1,
      skipped: 0,
      failed: 1,
      cancelled: false,
    });
  });

  test('linkInPlaceEpubFolderToLibrary saves targetCategoryId and imports folder entries', async () => {
    const folder: LinkedEpubFolder = {
      id: 'folder-1',
      name: 'Light Novels',
      uri: 'file:///docs/LightNovels',
      addedAt: 100,
      targetCategoryId: 5,
    };
    mockedPickFolder.mockResolvedValueOnce(null);
    await expect(linkInPlaceEpubFolderToLibrary(5)).resolves.toEqual({
      added: 0,
      skipped: 0,
      failed: 0,
      cancelled: true,
    });

    const entry = makeEntry(
      'file:///docs/LightNovels/vol1.epub',
      'vol1',
      folder,
    );
    mockedPickFolder.mockResolvedValueOnce(folder);
    mockedListEntries.mockResolvedValueOnce([entry]);
    mockedParseEpub.mockResolvedValueOnce(makeNovel(entry.uri, 'Volume 1'));
    mockedAddNovel.mockResolvedValueOnce({ id: 30, alreadyExists: false });

    const result = await linkInPlaceEpubFolderToLibrary(5);

    expect(mockedPickFolder).toHaveBeenLastCalledWith(5);
    expect(mockedListEntries).toHaveBeenCalledWith([folder]);
    expect(mockedAddNovel).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Volume 1' }),
      5,
    );
    expect(result).toEqual({
      added: 1,
      skipped: 0,
      failed: 0,
      cancelled: false,
      folderName: 'Light Novels',
    });
  });

  test('syncLinkedEpubFoldersToLibrary skips already-existing EPUBs without re-parsing', async () => {
    const folder: LinkedEpubFolder = {
      id: 'folder-2',
      name: 'Synced',
      uri: 'file:///var/mobile/Documents/EPUBs',
      addedAt: 100,
      targetCategoryId: 9,
    };
    const existingEntry = makeEntry(
      'file:///private/var/mobile/Documents/EPUBs/Old%20Book.epub',
      'Old Book',
      folder,
    );
    const newEntry = makeEntry(
      'file:///var/mobile/Documents/EPUBs/New%20Book.epub',
      'New Book',
      folder,
    );

    mockedListFolders.mockReturnValueOnce([folder]);
    mockedGetPaths.mockResolvedValueOnce(
      new Set(['/var/mobile/Documents/EPUBs/Old Book.epub']),
    );
    mockedListEntries.mockResolvedValueOnce([existingEntry, newEntry]);
    mockedParseEpub.mockResolvedValueOnce(makeNovel(newEntry.uri, 'New Book'));
    mockedAddNovel.mockResolvedValueOnce({ id: 40, alreadyExists: false });

    const result = await syncLinkedEpubFoldersToLibrary();

    expect(result).toEqual({ added: 1, skipped: 1, failed: 0 });
    expect(mockedParseEpub).toHaveBeenCalledTimes(1);
    expect(mockedParseEpub).toHaveBeenCalledWith(newEntry.uri);
    expect(mockedAddNovel).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'New Book' }),
      9,
    );
  });
});
