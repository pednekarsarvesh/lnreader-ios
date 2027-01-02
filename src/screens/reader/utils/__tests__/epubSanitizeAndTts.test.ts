import { execFileSync } from 'node:child_process';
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
    expect(allowedAttrs.svg).toEqual(
      expect.arrayContaining([
        'viewBox',
        'viewbox',
        'preserveAspectRatio',
        'preserveaspectratio',
      ]),
    );
    expect(allowedAttrs.image).toEqual(
      expect.arrayContaining([
        'href',
        'xlink:href',
        'width',
        'height',
        'x',
        'y',
        'preserveAspectRatio',
        'preserveaspectratio',
      ]),
    );
    expect(allowedAttrs.symbol).toEqual(
      expect.arrayContaining([
        'viewBox',
        'viewbox',
        'preserveAspectRatio',
        'preserveaspectratio',
      ]),
    );
    expect(capturedOptions?.allowedSchemes).toContain('file');
  });

  it('preserves viewbox, preserveaspectratio, and file:// URLs with real sanitize-html on multi-element SVGs', () => {
    const html = `<svg width="100%" height="100%" viewBox="0 0 1200 1700" preserveAspectRatio="xMidYMid meet">
      <rect x="0" y="0" width="1200" height="1700" fill="none" />
      <image width="1200" height="1700" xlink:href="file:///var/mobile/Caches/in-place-epub/chapters/art.jpg" />
    </svg>`;

    // First run through sanitizeChapterText to capture the exact options used in production.
    sanitizeChapterText('local-folder-epub', 'Test Book', 'Art', html);
    expect(capturedOptions).toBeDefined();

    // Run real sanitize-html via Node because Jest's runtime rejects ESM htmlparser2 inside node_modules.
    const realOutput = execFileSync(
      process.execPath,
      [
        '-e',
        `const fs = require('node:fs');
const sanitizeHtml = require('sanitize-html');
const { html, options } = JSON.parse(fs.readFileSync(0, 'utf8'));
process.stdout.write(sanitizeHtml(html, options));`,
      ],
      {
        input: JSON.stringify({ html, options: capturedOptions }),
        encoding: 'utf8',
      },
    );
    expect(realOutput).toContain('viewbox="0 0 1200 1700"');
    expect(realOutput).toContain('preserveaspectratio="xMidYMid meet"');
    expect(realOutput).toContain(
      'file:///var/mobile/Caches/in-place-epub/chapters/art.jpg',
    );
  });

  it('preserves <picture> elements with <source srcset> and fallback <img> in real sanitize-html', () => {
    const html = `<picture><source srcset="file:///var/mobile/Caches/in-place-epub/chapters/art.webp" type="image/webp" /><img src="file:///var/mobile/Caches/in-place-epub/chapters/art.jpg" alt="Scene" /></picture>`;

    sanitizeChapterText('local-folder-epub', 'Test Book', 'Art', html);
    expect(capturedOptions).toBeDefined();
    expect(capturedOptions?.allowedTags).toContain('picture');

    const realOutput = execFileSync(
      process.execPath,
      [
        '-e',
        `const fs = require('node:fs');
const sanitizeHtml = require('sanitize-html');
const { html, options } = JSON.parse(fs.readFileSync(0, 'utf8'));
process.stdout.write(sanitizeHtml(html, options));`,
      ],
      {
        input: JSON.stringify({ html, options: capturedOptions }),
        encoding: 'utf8',
      },
    );
    expect(realOutput).toContain('<picture>');
    expect(realOutput).toContain('</picture>');
    expect(realOutput).toContain(
      'srcset="file:///var/mobile/Caches/in-place-epub/chapters/art.webp"',
    );
    expect(realOutput).toContain(
      'src="file:///var/mobile/Caches/in-place-epub/chapters/art.jpg"',
    );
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
