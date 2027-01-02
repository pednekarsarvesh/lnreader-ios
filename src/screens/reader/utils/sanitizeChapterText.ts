import { getString } from '@i18n/translations';
import sanitizeHtml from 'sanitize-html';

const PLUGIN_ISSUE_REPORT_URL =
  'https://github.com/lnreader/lnreader-plugins/issues/new';

/** Custom scheme intercepted by the reader WebView to re-fetch the chapter. */
export const CHAPTER_REFRESH_URL = 'lnreader://refresh-chapter';

export const isPluginIssueReportUrl = (url: string): boolean =>
  url === PLUGIN_ISSUE_REPORT_URL ||
  url.startsWith(`${PLUGIN_ISSUE_REPORT_URL}?`);

export const isChapterRefreshUrl = (url: string): boolean =>
  url === CHAPTER_REFRESH_URL;

const htmlEntities = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    character => htmlEntities[character as keyof typeof htmlEntities],
  );

const getPluginIssueReportUrl = (
  pluginId: string,
  novelName: string,
  chapterName: string,
): string => {
  const title = `[${pluginId}] Empty chapter: ${novelName} — ${chapterName}`;

  return `${PLUGIN_ISSUE_REPORT_URL}?template=report_issue.yml&title=${encodeURIComponent(
    title,
  )}`;
};

/** Built once: rebuilding it per chapter allocates the whole tag list again. */
const sanitizeOptions: sanitizeHtml.IOptions = {
  allowedTags: sanitizeHtml.defaults.allowedTags.concat([
    'html',
    'head',
    'body',
    'link',
    'style',
    'meta',
    'del',
    'ins',
    'picture',
    'img',
    'audio',
    'video',
    'source',
    'object',
    'svg',
    'image',
    'path',
    'rect',
    'circle',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'g',
    'defs',
    'use',
    'symbol',
    'text',
    'tspan',
    'math',
    'title',
    'details',
    'summary',
    'ref',
  ]),
  allowedAttributes: {
    '*': [
      'data-*',
      'class',
      'id',
      'lang',
      'dir',
      'title',
      'style',
      'epub:type',
      'role',
      'aria-label',
      'aria-labelledby',
      'aria-describedby',
    ],
    a: ['href', 'name', 'target'],
    img: ['src', 'srcset', 'alt', 'width', 'height', 'loading'],
    ol: ['reversed', 'start', 'type'],
    ul: ['type'],
    li: ['value'],
    p: ['align'],
    ref: ['href'],
    blockquote: ['cite'],
    table: ['border', 'cellpadding', 'cellspacing', 'width', 'summary'],
    td: ['colspan', 'rowspan', 'align', 'valign'],
    th: ['colspan', 'rowspan', 'align', 'valign', 'scope'],
    audio: ['src', 'controls'],
    video: ['src', 'controls', 'width', 'height'],
    source: ['src', 'type', 'srcset'],
    svg: [
      'width',
      'height',
      'viewBox',
      'viewbox',
      'xmlns',
      'xmlns:xlink',
      'preserveAspectRatio',
      'preserveaspectratio',
    ],
    image: [
      'href',
      'xlink:href',
      'width',
      'height',
      'x',
      'y',
      'preserveAspectRatio',
      'preserveaspectratio',
    ],
    path: ['d', 'fill', 'stroke', 'stroke-width', 'transform'],
    rect: [
      'x',
      'y',
      'width',
      'height',
      'rx',
      'ry',
      'fill',
      'stroke',
      'transform',
    ],
    circle: ['cx', 'cy', 'r', 'fill', 'stroke', 'transform'],
    ellipse: ['cx', 'cy', 'rx', 'ry', 'fill', 'stroke', 'transform'],
    line: ['x1', 'y1', 'x2', 'y2', 'stroke', 'stroke-width', 'transform'],
    polyline: ['points', 'fill', 'stroke', 'transform'],
    polygon: ['points', 'fill', 'stroke', 'transform'],
    g: ['transform', 'fill', 'stroke'],
    use: ['href', 'xlink:href', 'x', 'y', 'width', 'height', 'transform'],
    symbol: [
      'viewBox',
      'viewbox',
      'width',
      'height',
      'preserveAspectRatio',
      'preserveaspectratio',
    ],
    text: ['x', 'y', 'dx', 'dy', 'text-anchor', 'fill'],
    tspan: ['x', 'y', 'dx', 'dy', 'fill'],
    q: ['cite'],
    time: ['datetime'],
    del: ['cite', 'datetime'],
    ins: ['cite', 'datetime'],
    link: ['rel', 'type', 'href', 'media'],
    meta: ['charset', 'name', 'content', 'http-equiv'],
  },
  allowedSchemes: ['data', 'http', 'https', 'file'],
};

export const sanitizeChapterText = (
  pluginId: string,
  novelName: string,
  chapterName: string,
  html: string,
): string => {
  const text = sanitizeHtml(html, sanitizeOptions);

  return (
    text ||
    getString('readerScreen.emptyChapterMessage', {
      pluginId: escapeHtml(pluginId),
      novelName: escapeHtml(novelName),
      chapterName: escapeHtml(chapterName),
      reportUrl: escapeHtml(
        getPluginIssueReportUrl(pluginId, novelName, chapterName),
      ),
      refreshUrl: CHAPTER_REFRESH_URL,
    })
  );
};
