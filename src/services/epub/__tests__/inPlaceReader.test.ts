import { Platform } from 'react-native';
import NativeFile from '@modules/native-file';
import NativeZipArchive from '@modules/native-zip-archive';
import { getMMKVObject, setMMKVObject } from '@utils/mmkv/mmkv';
import {
  buildInPlaceNovelPath,
  canonicalizeEpubUriForDedup,
  LINKED_EPUB_FOLDERS_KEY,
  loadInPlaceEpubChapter,
  openAndParseInPlaceEpub,
  pickAndLinkEpubFolder,
  resolveInPlaceEpubPath,
} from '../inPlaceReader';

jest.mock('@modules/native-file', () => ({
  __esModule: true,
  default: {
    DocumentDirectoryPath:
      '/var/mobile/Containers/Data/Application/NEW-UUID/Documents',
    ExternalCachesDirectoryPath: '/var/mobile/Library/Caches with spaces',
    ExternalDirectoryPath: '/var/mobile/Documents',
    exists: jest.fn(),
    mkdir: jest.fn(),
    readFile: jest.fn(),
    writeFile: jest.fn(),
    readDir: jest.fn(),
    unlink: jest.fn(),
    pickDirectory: jest.fn(),
    fileSize: jest.fn(),
  },
}));

jest.mock('@modules/native-zip-archive', () => ({
  __esModule: true,
  default: {
    openArchive: jest.fn(),
    closeArchive: jest.fn(),
    archiveEntryExists: jest.fn(),
    readArchiveFile: jest.fn(),
    extractArchiveFile: jest.fn(),
  },
}));

jest.mock('@utils/mmkv/mmkv', () => ({
  getMMKVObject: jest.fn(),
  setMMKVObject: jest.fn(),
}));

const mockedFile = jest.mocked(NativeFile);
const mockedZip = jest.mocked(NativeZipArchive);
const mockedGetMMKVObject = jest.mocked(getMMKVObject);
const mockedSetMMKVObject = jest.mocked(setMMKVObject);

describe('inPlaceReader', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Platform.OS = 'ios';
    mockedFile.mkdir.mockResolvedValue(undefined);
    mockedFile.writeFile.mockResolvedValue(undefined);
    mockedFile.unlink.mockResolvedValue(undefined);
    mockedFile.readDir.mockResolvedValue([]);
    mockedFile.fileSize.mockResolvedValue(1024);
    mockedZip.openArchive.mockResolvedValue(42);
    mockedZip.closeArchive.mockResolvedValue(undefined);
    mockedZip.extractArchiveFile.mockResolvedValue(undefined);
  });

  test('handles % characters in EPUB filenames without throwing URIError and always closes archive', async () => {
    mockedZip.archiveEntryExists.mockResolvedValue(true);
    mockedZip.readArchiveFile.mockImplementation(async (_h, path) => {
      if (path === 'META-INF/container.xml') {
        return '<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>';
      }
      if (path === 'content.opf') {
        return `<package>
          <metadata><meta name="cover" content="cov"/></metadata>
          <manifest>
            <item id="cov" href="cover.svg" media-type="image/svg+xml"/>
            <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
          </manifest>
          <spine><itemref idref="ch1"/></spine>
        </package>`;
      }
      return '';
    });

    const filesOnDisk = new Set<string>();
    mockedFile.exists.mockImplementation(async p => filesOnDisk.has(p));
    mockedZip.extractArchiveFile.mockImplementation(
      async (_h, _entry, dest) => {
        filesOnDisk.add(dest);
      },
    );

    const novel = await openAndParseInPlaceEpub('/docs/100% Pure.epub');

    expect(novel.name).toBe('100% Pure');
    expect(novel.cover).toMatch(
      /^file:\/\/\/var\/mobile\/Library\/Caches%20with%20spaces\/in-place-epub\/covers\/[0-9a-f]{8}\.svg$/,
    );
    expect(mockedZip.closeArchive).toHaveBeenCalledWith(42);
  });

  test('closes archive handle when container.xml is missing', async () => {
    mockedZip.archiveEntryExists.mockResolvedValue(false);

    await expect(openAndParseInPlaceEpub('/docs/broken.epub')).rejects.toThrow(
      'META-INF/container.xml not found',
    );
    expect(mockedZip.closeArchive).toHaveBeenCalledWith(42);
  });

  test('invalidates cached cover when EPUB file size changes', async () => {
    const filesOnDisk = new Map<string, string>();
    mockedFile.exists.mockImplementation(async p => filesOnDisk.has(p));
    mockedFile.readFile.mockImplementation(async p => filesOnDisk.get(p) ?? '');
    mockedFile.writeFile.mockImplementation(async (p, content) => {
      filesOnDisk.set(p, content);
    });
    mockedFile.unlink.mockImplementation(async p => {
      filesOnDisk.delete(p);
    });
    mockedZip.archiveEntryExists.mockResolvedValue(true);
    mockedZip.readArchiveFile.mockImplementation(async (_h, path) => {
      if (path === 'META-INF/container.xml') {
        return '<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>';
      }
      return `<package>
        <metadata><dc:title>Book</dc:title><meta name="cover" content="cov"/></metadata>
        <manifest>
          <item id="cov" href="cover.jpg" media-type="image/jpeg"/>
          <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
        </manifest>
        <spine><itemref idref="ch1"/></spine>
      </package>`;
    });
    mockedZip.extractArchiveFile.mockImplementation(
      async (_h, _entry, dest) => {
        filesOnDisk.set(dest, 'image-bytes');
      },
    );

    mockedFile.fileSize.mockResolvedValueOnce(1000);
    await openAndParseInPlaceEpub('/docs/book.epub');
    expect(mockedZip.extractArchiveFile).toHaveBeenCalledTimes(1);

    // Same size -> uses cached cover
    mockedFile.fileSize.mockResolvedValueOnce(1000);
    await openAndParseInPlaceEpub('/docs/book.epub');
    expect(mockedZip.extractArchiveFile).toHaveBeenCalledTimes(1);

    // Different size -> invalidates and re-extracts cover
    mockedFile.fileSize.mockResolvedValueOnce(2048);
    await openAndParseInPlaceEpub('/docs/book.epub');
    expect(mockedZip.extractArchiveFile).toHaveBeenCalledTimes(2);
  });

  test('relocates stale iOS container UUID paths and canonicalizes dedup URIs', async () => {
    const staleUri =
      'file:///var/mobile/Containers/Data/Application/OLD-UUID/Documents/EPUBs/My%20Book.epub';
    const relocatedPosix =
      '/var/mobile/Containers/Data/Application/NEW-UUID/Documents/EPUBs/My Book.epub';

    mockedFile.exists.mockImplementation(async p => p === relocatedPosix);

    await expect(resolveInPlaceEpubPath(staleUri)).resolves.toBe(
      'file:///var/mobile/Containers/Data/Application/NEW-UUID/Documents/EPUBs/My%20Book.epub',
    );

    expect(
      canonicalizeEpubUriForDedup(
        'file:///private/var/mobile/Documents/EPUBs/My%20Book.epub',
      ),
    ).toBe(
      canonicalizeEpubUriForDedup(
        'file:///var/mobile/Documents/EPUBs/My Book.epub',
      ),
    );
    expect(
      canonicalizeEpubUriForDedup(
        'file://localhost/var/mobile/Documents/EPUBs/My%20Book.epub',
      ),
    ).toBe('/var/mobile/Documents/EPUBs/My Book.epub');
  });

  test('resolves CSS @import and url() assets without deleting active chapter cache dir', async () => {
    const disk = new Set<string>();
    mockedFile.exists.mockImplementation(async p => disk.has(p));
    mockedZip.archiveEntryExists.mockResolvedValue(true);
    mockedZip.readArchiveFile.mockImplementation(async (_h, path) => {
      if (path === 'OEBPS/Text/ch1.xhtml') {
        return `<html><head><link rel="stylesheet" href="../Styles/main.css"/></head>
          <body><img src="../Images/scene.png"/><p>Hello</p></body></html>`;
      }
      if (path === 'OEBPS/Styles/main.css') {
        return `@import "base.css";\n.art { background: url("../Images/ornament.png"); }`;
      }
      if (path === 'OEBPS/Styles/base.css') {
        return `body { line-height: 1.5; }`;
      }
      return '';
    });
    mockedZip.extractArchiveFile.mockImplementation(
      async (_h, _entry, dest) => {
        disk.add(dest);
      },
    );
    mockedFile.readDir.mockImplementation(async bookDir => [
      { name: 'old1', path: `${bookDir}/old1`, isDirectory: true },
      { name: 'old2', path: `${bookDir}/old2`, isDirectory: true },
      { name: 'old3', path: `${bookDir}/old3`, isDirectory: true },
      { name: 'old4', path: `${bookDir}/old4`, isDirectory: true },
      { name: 'old5', path: `${bookDir}/old5`, isDirectory: true },
      { name: 'old6', path: `${bookDir}/old6`, isDirectory: true },
      { name: 'old7', path: `${bookDir}/old7`, isDirectory: true },
    ]);

    const ref = `in-place://${encodeURIComponent('/docs/test.epub')}/${encodeURIComponent('OEBPS/Text/ch1.xhtml')}`;
    const html = await loadInPlaceEpubChapter(ref);

    expect(html).toContain('body { line-height: 1.5; }');
    expect(html).toContain(
      "url('file:///var/mobile/Library/Caches%20with%20spaces/in-place-epub/chapters/",
    );
    expect(html).toContain('<p>Hello</p>');
    expect(html).not.toContain('@import');
    expect(mockedZip.extractArchiveFile).toHaveBeenCalledWith(
      42,
      'OEBPS/Images/ornament.png',
      expect.stringContaining('img_'),
    );
    expect(mockedZip.extractArchiveFile).toHaveBeenCalledWith(
      42,
      'OEBPS/Images/scene.png',
      expect.stringContaining('img_'),
    );
    expect(mockedFile.unlink).toHaveBeenCalled();
    expect(mockedFile.unlink).not.toHaveBeenCalledWith(
      expect.stringMatching(/14aa7970$/),
    );
    expect(mockedZip.closeArchive).toHaveBeenCalledWith(42);
  });

  test('buildInPlaceNovelPath canonicalizes file URIs and preserves in-place/content schemes', () => {
    expect(
      buildInPlaceNovelPath(
        'file:///private/var/mobile/Documents/EPUBs/My%20Book.epub',
      ),
    ).toBe('/var/mobile/Documents/EPUBs/My Book.epub');
    expect(buildInPlaceNovelPath('in-place://foo/bar')).toBe(
      'in-place://foo/bar',
    );
    expect(buildInPlaceNovelPath('content://com.android/book.epub')).toBe(
      'content://com.android/book.epub',
    );
  });

  test('pickAndLinkEpubFolder stores and updates targetCategoryId on folder records', async () => {
    mockedGetMMKVObject.mockReturnValue([]);
    mockedFile.pickDirectory.mockResolvedValueOnce({
      uri: 'file:///var/mobile/Documents/MyBooks',
      name: 'MyBooks',
    });

    const created = await pickAndLinkEpubFolder(12);
    expect(created).toMatchObject({
      name: 'MyBooks',
      uri: 'file:///var/mobile/Documents/MyBooks',
      targetCategoryId: 12,
    });
    expect(mockedSetMMKVObject).toHaveBeenCalledWith(LINKED_EPUB_FOLDERS_KEY, [
      expect.objectContaining({ targetCategoryId: 12 }),
    ]);

    mockedGetMMKVObject.mockReturnValue([created]);
    mockedFile.pickDirectory.mockResolvedValueOnce({
      uri: 'file:///private/var/mobile/Documents/MyBooks',
      name: 'MyBooks',
    });

    const updated = await pickAndLinkEpubFolder(24);
    expect(updated?.targetCategoryId).toBe(24);
    expect(mockedSetMMKVObject).toHaveBeenLastCalledWith(
      LINKED_EPUB_FOLDERS_KEY,
      [expect.objectContaining({ id: created?.id, targetCategoryId: 24 })],
    );
  });
});
