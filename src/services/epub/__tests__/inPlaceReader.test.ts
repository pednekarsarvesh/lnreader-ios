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

  test('extracts chapter assets into shared book assets dir, deduplicates across chapters, and invalidates on fingerprint change', async () => {
    const disk = new Map<string, string>();
    mockedFile.exists.mockImplementation(async p => disk.has(p));
    mockedFile.readFile.mockImplementation(async p => disk.get(p) ?? '');
    mockedFile.writeFile.mockImplementation(async (p, content) => {
      disk.set(p, content);
    });
    mockedFile.unlink.mockImplementation(async p => {
      for (const key of Array.from(disk.keys())) {
        if (key === p || key.startsWith(`${p}/`)) {
          disk.delete(key);
        }
      }
    });
    mockedZip.archiveEntryExists.mockResolvedValue(true);
    mockedZip.readArchiveFile.mockImplementation(async (_h, path) => {
      if (path === 'OEBPS/Text/ch1.xhtml') {
        return `<html><head><link rel="stylesheet" href="../Styles/main.css"/></head>
          <body><img src="../Images/scene.png"/><p>Hello</p></body></html>`;
      }
      if (path === 'OEBPS/Text/ch2.xhtml') {
        return `<html><head><link rel="stylesheet" href="../Styles/main.css"/></head>
          <body><img src="../Images/scene.png"/><p>Second</p></body></html>`;
      }
      if (path === 'OEBPS/Text/ch_empty.xhtml') {
        return `<html><body><p>Text only</p></body></html>`;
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
        disk.set(dest, 'bytes');
      },
    );

    const ref1 = `in-place://${encodeURIComponent('/docs/test.epub')}/${encodeURIComponent('OEBPS/Text/ch1.xhtml')}`;
    const ref2 = `in-place://${encodeURIComponent('/docs/test.epub')}/${encodeURIComponent('OEBPS/Text/ch2.xhtml')}`;
    const refEmpty = `in-place://${encodeURIComponent('/docs/test.epub')}/${encodeURIComponent('OEBPS/Text/ch_empty.xhtml')}`;

    mockedFile.fileSize.mockResolvedValue(1024);
    const html1 = await loadInPlaceEpubChapter(ref1);

    expect(html1).toContain('#LNReader-chapter { line-height: 1.5; }');
    expect(html1).toMatch(
      /url\('file:\/\/\/var\/mobile\/Library\/Caches%20with%20spaces\/in-place-epub\/chapters\/[0-9a-f]{8}\/assets\/img_[0-9a-f]{8}\.png'\)/,
    );
    expect(html1).toContain('<p>Hello</p>');
    expect(html1).not.toContain('@import');
    expect(mockedZip.extractArchiveFile).toHaveBeenCalledTimes(2);
    expect(mockedZip.extractArchiveFile).toHaveBeenCalledWith(
      42,
      'OEBPS/Images/ornament.png',
      expect.stringMatching(/\/assets\/img_[0-9a-f]{8}\.png$/),
    );
    expect(mockedZip.extractArchiveFile).toHaveBeenCalledWith(
      42,
      'OEBPS/Images/scene.png',
      expect.stringMatching(/\/assets\/img_[0-9a-f]{8}\.png$/),
    );

    // Second chapter referencing the same assets reuses cached files with no re-extraction or eviction
    await loadInPlaceEpubChapter(ref2);
    expect(mockedZip.extractArchiveFile).toHaveBeenCalledTimes(2);
    expect(mockedFile.unlink).not.toHaveBeenCalled();

    // Fingerprint change detected even on a 0-asset chapter
    mockedFile.fileSize.mockResolvedValue(2048);
    const emptyHtml = await loadInPlaceEpubChapter(refEmpty);
    expect(emptyHtml).toContain('<p>Text only</p>');
    expect(mockedFile.unlink).toHaveBeenCalledWith(
      expect.stringMatching(/\/chapters\/[0-9a-f]{8}$/),
    );

    // Subsequent asset chapter re-extracts under the new fingerprint
    await loadInPlaceEpubChapter(ref1);
    expect(mockedZip.extractArchiveFile).toHaveBeenCalledTimes(4);
    expect(mockedZip.closeArchive).toHaveBeenCalledWith(42);
  });

  test('falls back to XHTML cover document image and extracts dc:contributor as artist', async () => {
    const filesOnDisk = new Set<string>();
    mockedFile.exists.mockImplementation(async p => filesOnDisk.has(p));
    mockedZip.archiveEntryExists.mockImplementation(async (_h, entry) =>
      [
        'META-INF/container.xml',
        'OEBPS/content.opf',
        'OEBPS/Text/cover.xhtml',
        'OEBPS/Images/front.jpg',
      ].includes(entry),
    );
    mockedZip.readArchiveFile.mockImplementation(async (_h, path) => {
      if (path === 'META-INF/container.xml') {
        return '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>';
      }
      if (path === 'OEBPS/content.opf') {
        return `<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
            <dc:title>Illustrated Novel</dc:title>
            <dc:creator>Writer</dc:creator>
            <dc:contributor>Artist Name</dc:contributor>
            <meta name="cover" content="cover-page"/>
          </metadata>
          <manifest>
            <item id="backcover" href="Images/backcover.jpg" media-type="image/jpeg"/>
            <item id="cover-page" href="Text/cover.xhtml" media-type="application/xhtml+xml"/>
            <item id="front" href="Images/front.jpg" media-type="image/jpeg"/>
            <item id="ch1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
          </manifest>
          <spine>
            <itemref idref="cover-page" linear="no"/>
            <itemref idref="ch1"/>
          </spine>
        </package>`;
      }
      if (path === 'OEBPS/Text/cover.xhtml') {
        return '<html><body><img src="../Images/front.jpg"/></body></html>';
      }
      return '';
    });
    mockedZip.extractArchiveFile.mockImplementation(
      async (_h, _entry, dest) => {
        filesOnDisk.add(dest);
      },
    );

    const novel = await openAndParseInPlaceEpub('/docs/illustrated.epub');
    expect(novel.artist).toBe('Artist Name');
    expect(novel.chapters).toHaveLength(2);
    expect(mockedZip.extractArchiveFile).toHaveBeenCalledWith(
      42,
      'OEBPS/Images/front.jpg',
      expect.stringMatching(/\/covers\/[0-9a-f]{8}\.jpg$/),
    );
    expect(novel.cover).toMatch(/\/covers\/[0-9a-f]{8}\.jpg$/);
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
