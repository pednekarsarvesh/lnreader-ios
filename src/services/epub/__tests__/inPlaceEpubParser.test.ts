import {
  buildInPlaceChapterRef,
  extractChapterDependencies,
  extractCssDependencies,
  extractHtmlTitle,
  parseContainerXml,
  parseInPlaceChapterRef,
  parseNavToc,
  parseNcxToc,
  parseOpfXml,
  resolveZipRelativePath,
  rewriteCssUrls,
  rewriteInPlaceChapterHtml,
  stripEpubExtension,
  toSafeFileUri,
} from '../inPlaceEpubParser';

describe('inPlaceEpubParser', () => {
  test('encodes and decodes in-place chapter refs unambiguously', () => {
    const epubUri = 'file:///private/var/mobile/Books/Volume 1 [Special].epub';
    const ref = buildInPlaceChapterRef(epubUri, 'OEBPS/Text/ch01.xhtml');

    expect(parseInPlaceChapterRef(ref)).toEqual({
      epubPath: epubUri,
      entryPath: 'OEBPS/Text/ch01.xhtml',
    });
    expect(parseInPlaceChapterRef('https://example.com/ch1')).toBeNull();
  });

  test('resolves POSIX relative paths and decodes percent encoding', () => {
    expect(
      resolveZipRelativePath(
        'OEBPS/Text/chapter1.xhtml',
        '../Images/cover%20art.jpg#top',
      ),
    ).toBe('OEBPS/Images/cover art.jpg');
    expect(resolveZipRelativePath('content.opf', 'Styles/main.css')).toBe(
      'Styles/main.css',
    );
    expect(stripEpubExtension('Mushoku Tensei Vol. 01.EPUB')).toBe(
      'Mushoku Tensei Vol. 01',
    );
  });

  test('parses container.xml and OPF with opf: namespace prefixes', () => {
    const containerXml = `<?xml version="1.0"?>
      <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
        <rootfiles>
          <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
        </rootfiles>
      </container>`;
    expect(parseContainerXml(containerXml)).toBe('OEBPS/content.opf');

    const opfXml = `<?xml version="1.0" encoding="utf-8"?>
      <opf:package xmlns:opf="http://www.idpf.org/2007/opf" version="3.0">
        <opf:metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>Test Novel</dc:title>
          <dc:creator>Test Author</dc:creator>
          <dc:description>&lt;p&gt;A great story.&lt;/p&gt;</dc:description>
          <dc:subject>Fantasy</dc:subject>
          <dc:subject>Adventure</dc:subject>
          <opf:meta name="cover" content="cover-img"/>
        </opf:metadata>
        <opf:manifest>
          <opf:item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
          <opf:item id="nav" href="Text/nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
          <opf:item id="cover-img" href="Images/cover.png" media-type="image/png"/>
          <opf:item id="ch1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
          <opf:item id="ch2" href="Text/ch2.xhtml" media-type="application/xhtml+xml"/>
        </opf:manifest>
        <opf:spine toc="ncx">
          <opf:itemref idref="ch1"/>
          <opf:itemref idref="ch2"/>
        </opf:spine>
      </opf:package>`;

    const opf = parseOpfXml(opfXml, 'OEBPS/content.opf');
    expect(opf.title).toBe('Test Novel');
    expect(opf.author).toBe('Test Author');
    expect(opf.summary).toBe('A great story.');
    expect(opf.genres).toBe('Fantasy, Adventure');
    expect(opf.coverPath).toBe('OEBPS/Images/cover.png');
    expect(opf.tocPath).toBe('OEBPS/toc.ncx');
    expect(opf.navPath).toBe('OEBPS/Text/nav.xhtml');
    expect(opf.spineItems.map(item => item.resolvedPath)).toEqual([
      'OEBPS/Text/ch1.xhtml',
      'OEBPS/Text/ch2.xhtml',
    ]);
  });

  test('parses NCX and EPUB3 nav TOC labels', () => {
    const ncxXml = `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/">
      <navMap>
        <navPoint id="n1">
          <navLabel><text>Prologue</text></navLabel>
          <content src="Text/ch1.xhtml#start"/>
        </navPoint>
      </navMap>
    </ncx>`;
    expect(parseNcxToc(ncxXml, 'OEBPS/toc.ncx')).toEqual({
      'OEBPS/Text/ch1.xhtml': 'Prologue',
    });

    const navHtml = `<html><body><nav epub:type="toc">
      <ol><li><a href="ch2.xhtml#sec">Chapter Two</a></li></ol>
    </nav></body></html>`;
    expect(parseNavToc(navHtml, 'OEBPS/Text/nav.xhtml')).toEqual({
      'OEBPS/Text/ch2.xhtml': 'Chapter Two',
    });
  });

  test('extracts dependencies and rewrites chapter HTML safely without scripts', () => {
    const rawHtml = `<!DOCTYPE html>
      <html>
        <head>
          <title>Chapter One</title>
          <link rel="stylesheet" href="../Styles/book.css" />
          <style>.inline { color: red; }</style>
        </head>
        <body onload="evil()">
          <h1>Heading</h1>
          <script>alert('xss')</script>
          <p onclick="bad()">Hello world</p>
          <img src="../Images/scene.jpg" />
          <svg><image xlink:href="../Images/diagram.png" /></svg>
        </body>
      </html>`;

    expect(extractHtmlTitle(rawHtml)).toBe('Chapter One');
    expect(extractChapterDependencies(rawHtml, 'OEBPS/Text/ch1.xhtml')).toEqual(
      {
        cssPaths: ['OEBPS/Styles/book.css'],
        imagePaths: ['OEBPS/Images/scene.jpg', 'OEBPS/Images/diagram.png'],
      },
    );

    const rewritten = rewriteInPlaceChapterHtml({
      rawHtml,
      chapterEntryPath: 'OEBPS/Text/ch1.xhtml',
      cssBlocks: ['body { line-height: 1.6; }'],
      imageUriByEntryPath: {
        'OEBPS/Images/scene.jpg': 'file:///tmp/cache/scene.jpg',
        'OEBPS/Images/diagram.png': 'file:///tmp/cache/diagram.png',
      },
    });

    expect(rewritten).toContain('<style data-epub-css="1">');
    expect(rewritten).toContain('body { line-height: 1.6; }');
    expect(rewritten).toContain('.inline { color: red; }');
    expect(rewritten).toContain('file:///tmp/cache/scene.jpg');
    expect(rewritten).toContain('file:///tmp/cache/diagram.png');
    expect(rewritten).not.toContain('<script');
    expect(rewritten).not.toContain('onclick');
    expect(rewritten).not.toContain('onload');
    expect(rewritten).not.toContain('<link');
  });

  test('preserves body when XHTML has self-closing script/title/anchor tags', () => {
    const xhtml = `<?xml version="1.0" encoding="utf-8"?>
      <html xmlns="http://www.w3.org/1999/xhtml">
        <head>
          <title />
          <script src="reader.js" />
        </head>
        <body>
          <a id="top" />
          <div class="spacer" />
          <p>Visible paragraph</p>
        </body>
      </html>`;

    const rewritten = rewriteInPlaceChapterHtml({
      rawHtml: xhtml,
      chapterEntryPath: 'OEBPS/Text/ch1.xhtml',
      cssBlocks: ['/* </style> */ body { margin: 0; }'],
      imageUriByEntryPath: {},
    });

    expect(rewritten).toContain('<p>Visible paragraph</p>');
    expect(rewritten).not.toContain('<script');
    expect(rewritten).toContain('/* <\\/style> */ body { margin: 0; }');
  });

  test('ignores non-image meta cover items and falls back to cover-image', () => {
    const opfXml = `<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
      <metadata>
        <meta name="cover" content="cover-page"/>
      </metadata>
      <manifest>
        <item id="cover-page" href="Text/cover.xhtml" media-type="application/xhtml+xml"/>
        <item id="cover-img" href="Images/cover.svg" media-type="image/svg+xml" properties="cover-image"/>
        <item id="ch1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
      </manifest>
      <spine><itemref idref="ch1"/></spine>
    </package>`;

    const opf = parseOpfXml(opfXml, 'OEBPS/content.opf');
    expect(opf.coverPath).toBe('OEBPS/Images/cover.svg');
  });

  test('extracts CSS imports/urls, srcset, and prevents cross-chapter link hijacking', () => {
    const css = `/* url("../Images/ignored.png") */
      @import "../Styles/base.css";
      @font-face { src: url("../Fonts/serif.ttf"); }
      .bg { background-image: url('../Images/bg.png'); }`;

    expect(extractCssDependencies(css, 'OEBPS/Styles/main.css')).toEqual({
      importPaths: ['OEBPS/Styles/base.css'],
      assetPaths: ['OEBPS/Fonts/serif.ttf', 'OEBPS/Images/bg.png'],
    });

    const rewrittenCss = rewriteCssUrls(css, 'OEBPS/Styles/main.css', {
      'OEBPS/Fonts/serif.ttf': 'file:///cache/serif.ttf',
      'OEBPS/Images/bg.png': 'file:///cache/bg.png',
    });
    expect(rewrittenCss).not.toContain('@import');
    expect(rewrittenCss).toContain("url('file:///cache/serif.ttf')");
    expect(rewrittenCss).toContain("url('file:///cache/bg.png')");

    const html = `<html><body>
      <img srcset="../Images/a.jpg 1x, ../Images/b.jpg 2x" />
      <div style="background-image: url('../Images/bg.png')"></div>
      <a href="ch1.xhtml#fn1">Footnote</a>
      <a href="ch2.xhtml#sec">Next</a>
      <a href="https://example.com">External</a>
    </body></html>`;

    expect(extractChapterDependencies(html, 'OEBPS/Text/ch1.xhtml')).toEqual({
      cssPaths: [],
      imagePaths: [
        'OEBPS/Images/a.jpg',
        'OEBPS/Images/b.jpg',
        'OEBPS/Images/bg.png',
      ],
    });

    const rewritten = rewriteInPlaceChapterHtml({
      rawHtml: html,
      chapterEntryPath: 'OEBPS/Text/ch1.xhtml',
      cssBlocks: [],
      imageUriByEntryPath: {
        'OEBPS/Images/a.jpg': 'file:///cache/a.jpg',
        'OEBPS/Images/b.jpg': 'file:///cache/b.jpg',
        'OEBPS/Images/bg.png': 'file:///cache/bg.png',
      },
    });
    expect(rewritten).toContain(
      'file:///cache/a.jpg 1x, file:///cache/b.jpg 2x',
    );
    expect(rewritten).toContain("url('file:///cache/bg.png')");
    expect(rewritten).toContain('href="#fn1"');
    expect(rewritten).toContain('data-epub-href="OEBPS/Text/ch2.xhtml#sec"');
    expect(rewritten).not.toContain('href="ch2.xhtml#sec"');
    expect(rewritten).toContain('href="https://example.com"');
  });

  test('encodes file:// URIs safely for spaces, #, and ?', () => {
    expect(toSafeFileUri('/var/mobile/Book #1/cover?v=2.jpg')).toBe(
      'file:///var/mobile/Book%20%231/cover%3Fv=2.jpg',
    );
  });
});
