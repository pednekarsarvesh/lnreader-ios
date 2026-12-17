import sanitizeHtml from 'sanitize-html';
import { sanitizeChapterText } from '../sanitizeChapterText';
import { buildTtsQueueFromHtml } from '../ttsQueue';

let capturedOptions: sanitizeHtml.IOptions | undefined;

jest.mock('@i18n/translations', () => ({
  getString: jest.fn(() => 'EMPTY_CHAPTER'),
}));

jest.mock('sanitize-html', () => {
  const sanitize = Object.assign(
    jest.fn((html: string, options?: sanitizeHtml.IOptions) => {
      capturedOptions = options;
      return html;
    }),
    { defaults: { allowedTags: ['p', 'h1', 'em'] } },
  );
  return {
    __esModule: true,
    default: sanitize,
  };
});

describe('EPUB chapter sanitization and TTS queue integration', () => {
  beforeEach(() => {
    capturedOptions = undefined;
  });

  it('configures sanitize-html to preserve SVG-wrapped cover and illustration <image> elements', () => {
    const html = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 800 1200">
      <image width="800" height="1200" xlink:href="file:///var/mobile/Caches/in-place-epub/chapters/cover.jpg" />
    </svg>`;

    const sanitized = sanitizeChapterText(
      'local-folder-epub',
      'Test Book',
      'Cover',
      html,
    );

    expect(sanitized).toBe(html);
    expect(capturedOptions?.allowedTags).toEqual(
      expect.arrayContaining([
        'svg',
        'image',
        'path',
        'rect',
        'circle',
        'g',
        'defs',
        'use',
        'symbol',
        'text',
        'tspan',
      ]),
    );
    const allowedAttrs =
      capturedOptions?.allowedAttributes &&
      typeof capturedOptions.allowedAttributes === 'object'
        ? capturedOptions.allowedAttributes
        : {};
    expect(allowedAttrs['*']).toContain('style');
    expect(allowedAttrs.image).toEqual(
      expect.arrayContaining([
        'href',
        'xlink:href',
        'width',
        'height',
        'x',
        'y',
        'preserveAspectRatio',
      ]),
    );
    expect(capturedOptions?.allowedSchemes).toContain('file');
  });

  it('ignores inlined <style>, <script>, <noscript>, and <template> blocks when building the TTS queue', () => {
    const epubChapterHtml = `<style data-epub-css="1">
      body { font-family: serif; margin: 1em; }
      p.lead { text-indent: 0; }
    </style>
    <script>console.log("ignore me")</script>
    <noscript><p>Enable JS</p></noscript>
    <template><p>Template text</p></template>
    <h1>Chapter One</h1>
    <p>First spoken sentence.</p>
    <p>Second <em>spoken</em> sentence.</p>`;

    expect(buildTtsQueueFromHtml(epubChapterHtml)).toEqual([
      'Chapter One',
      'First spoken sentence.',
      'Second spoken sentence.',
    ]);
  });
});
