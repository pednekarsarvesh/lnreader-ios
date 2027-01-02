import { load } from 'cheerio';

export const IN_PLACE_CHAPTER_PREFIX = 'in-place://';

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const FOREIGN_CONTAINER_TAGS = new Set(['svg', 'math']);

export const toSafeFileUri = (pathOrUri: string): string => {
  if (!pathOrUri) {
    return pathOrUri;
  }
  if (/^(?:https?|content|data):/i.test(pathOrUri)) {
    return pathOrUri;
  }
  if (pathOrUri.startsWith('file://')) {
    const rawPath = safeDecodeUriComponent(pathOrUri.slice('file://'.length));
    return encodeURI(`file://${rawPath}`)
      .replace(/#/g, '%23')
      .replace(/\?/g, '%3F');
  }
  return encodeURI(`file://${pathOrUri}`)
    .replace(/#/g, '%23')
    .replace(/\?/g, '%3F');
};

/**
 * EPUB chapters are XHTML, where tags like `<script src="..."/>`, `<title/>`,
 * `<div class="break"/>`, or `<a id="p1"/>` are valid self-closing elements.
 * HTML5 parsing (`cheerio.load`) does not treat non-void tags with `/>` as
 * self-closing, causing `<script .../>` or `<title/>` in `<head>` to swallow
 * `<body>`. Expand non-void self-closing HTML tags before parsing.
 */
export const expandNonVoidSelfClosingHtmlTags = (html: string): string => {
  if (!html || !html.includes('/>')) {
    return html;
  }
  let out = '';
  let i = 0;
  let foreignDepth = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    if (lt > i) {
      out += html.slice(i, lt);
      i = lt;
    }

    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      const stop = end === -1 ? len : end + 3;
      out += html.slice(i, stop);
      i = stop;
      continue;
    }

    if (html.startsWith('<![CDATA[', i)) {
      const end = html.indexOf(']]>', i + 9);
      const stop = end === -1 ? len : end + 3;
      out += html.slice(i, stop);
      i = stop;
      continue;
    }

    const nextChar = html[i + 1];
    if (!nextChar || (nextChar !== '/' && !/[a-zA-Z]/.test(nextChar))) {
      out += '<';
      i += 1;
      continue;
    }

    const isClosing = nextChar === '/';
    const nameStart = i + (isClosing ? 2 : 1);
    let nameEnd = nameStart;
    while (nameEnd < len && /[a-zA-Z0-9:_-]/.test(html[nameEnd])) {
      nameEnd++;
    }
    if (nameEnd === nameStart) {
      out += '<';
      i += 1;
      continue;
    }
    const tagName = html.slice(nameStart, nameEnd);
    const tagLower = tagName.toLowerCase();

    let pos = nameEnd;
    let quote: string | null = null;
    while (pos < len) {
      const ch = html[pos];
      if (quote) {
        if (ch === quote) {
          quote = null;
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      pos++;
    }

    if (pos >= len) {
      out += html.slice(i);
      break;
    }

    const rawTag = html.slice(i, pos + 1);
    const innerBeforeGt = html.slice(nameEnd, pos);
    const trimmedInner = innerBeforeGt.replace(/\s+$/, '');
    const isSelfClosing = !isClosing && trimmedInner.endsWith('/');

    if (isClosing) {
      if (FOREIGN_CONTAINER_TAGS.has(tagLower) && foreignDepth > 0) {
        foreignDepth--;
      }
      out += rawTag;
      i = pos + 1;
      continue;
    }

    if (isSelfClosing) {
      const shouldExpand = foreignDepth === 0 && !VOID_HTML_TAGS.has(tagLower);
      if (shouldExpand) {
        const attrsWithoutSlash = trimmedInner.slice(0, -1).replace(/\s+$/, '');
        out += `<${tagName}${attrsWithoutSlash}></${tagName}>`;
      } else {
        out += rawTag;
      }
      i = pos + 1;
      continue;
    }

    if (FOREIGN_CONTAINER_TAGS.has(tagLower)) {
      foreignDepth++;
    }
    out += rawTag;
    i = pos + 1;

    if (tagLower === 'script' || tagLower === 'style') {
      const closePattern = new RegExp(`</${tagLower}\\s*>`, 'i');
      const rest = html.slice(i);
      const match = closePattern.exec(rest);
      if (match) {
        const closeEnd = i + match.index + match[0].length;
        out += html.slice(i, closeEnd);
        i = closeEnd;
      }
    }
  }

  return out;
};

export interface ParsedOpfManifestItem {
  id: string;
  href: string;
  resolvedPath: string;
  mediaType: string;
  properties: string[];
}

export interface ParsedOpfData {
  title?: string;
  author?: string;
  artist?: string;
  summary?: string;
  genres?: string;
  coverPath?: string;
  coverDocumentPath?: string;
  tocPath?: string;
  navPath?: string;
  spineItems: ParsedOpfManifestItem[];
  manifestById: Record<string, ParsedOpfManifestItem>;
}

export const stripEpubExtension = (fileName: string): string =>
  fileName.replace(/\.epub$/i, '').trim() || fileName;

export const normalizeZipPath = (entryPath: string): string => {
  const clean = entryPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts: string[] = [];
  for (const segment of clean.split('/')) {
    if (!segment || segment === '.') {
      continue;
    }
    if (segment === '..') {
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.join('/');
};

export const safeDecodeUriComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export const resolveZipRelativePath = (
  baseEntryPath: string,
  href: string,
): string => {
  const withoutFragment = href.split('#')[0]?.split('?')[0] ?? '';
  const decoded = safeDecodeUriComponent(withoutFragment).trim();
  if (!decoded) {
    return normalizeZipPath(baseEntryPath);
  }
  if (decoded.startsWith('/')) {
    return normalizeZipPath(decoded);
  }
  const normalizedBase = normalizeZipPath(baseEntryPath);
  const lastSlash = normalizedBase.lastIndexOf('/');
  const baseDir = lastSlash >= 0 ? normalizedBase.slice(0, lastSlash) : '';
  return normalizeZipPath(baseDir ? `${baseDir}/${decoded}` : decoded);
};

export const buildInPlaceChapterRef = (
  epubPath: string,
  entryPath: string,
): string =>
  `${IN_PLACE_CHAPTER_PREFIX}${encodeURIComponent(epubPath)}/${encodeURIComponent(
    normalizeZipPath(entryPath),
  )}`;

export const parseInPlaceChapterRef = (
  ref: string,
): { epubPath: string; entryPath: string } | null => {
  if (!ref.startsWith(IN_PLACE_CHAPTER_PREFIX)) {
    return null;
  }
  const rest = ref.slice(IN_PLACE_CHAPTER_PREFIX.length);
  const slashIndex = rest.indexOf('/');
  if (slashIndex <= 0) {
    return null;
  }
  const encodedEpub = rest.slice(0, slashIndex);
  const encodedEntry = rest.slice(slashIndex + 1);
  if (!encodedEpub || !encodedEntry) {
    return null;
  }
  return {
    epubPath: safeDecodeUriComponent(encodedEpub),
    entryPath: normalizeZipPath(safeDecodeUriComponent(encodedEntry)),
  };
};

const getTagLocalName = (el: unknown): string =>
  ((el as { name?: string })?.name?.split(':').pop() ?? '').toLowerCase();

export const parseContainerXml = (xml: string): string | null => {
  const $ = load(xml, { xmlMode: true });
  const rootfile = $('*')
    .filter((_, el) => getTagLocalName(el) === 'rootfile')
    .filter((_, el) => Boolean($(el).attr('full-path')))
    .first();
  const fullPath = rootfile.attr('full-path')?.trim();
  return fullPath ? normalizeZipPath(fullPath) : null;
};

const stripBasicHtml = (raw: string): string =>
  load(raw).text().replace(/\s+/g, ' ').trim();

export const extractHtmlTitle = (rawHtml: string): string =>
  load(rawHtml)('title').first().text().trim();

const isExternalOrDataUri = (value: string): boolean =>
  /^(?:https?:|data:|mailto:|tel:|file:|javascript:|#)/i.test(value.trim());

const isImageObjectElement = (
  typeAttr: string | undefined,
  dataAttr: string | undefined,
): boolean => {
  const type = (typeAttr ?? '').trim().toLowerCase();
  if (type.startsWith('image/')) {
    return true;
  }
  if (!type && dataAttr) {
    return /\.(?:jpe?g|png|webp|gif|svg|bmp|avif)(?:[?#].*)?$/i.test(
      dataAttr.trim(),
    );
  }
  return false;
};

export const extractCoverImageFromDocument = (
  rawHtml: string,
  coverDocPath: string,
): string | undefined => {
  const $ = load(expandNonVoidSelfClosingHtmlTags(rawHtml));
  let resolvedCover: string | undefined;

  $('img[src], image, object[data]').each((_, el) => {
    if (resolvedCover) {
      return;
    }
    const $el = $(el);
    const tagName = (el as { tagName?: string; name?: string }).tagName ?? '';
    const localName = tagName.split(':').pop()?.toLowerCase() ?? '';
    let rawRef: string | undefined;
    if (localName === 'img') {
      rawRef = $el.attr('src')?.trim();
    } else if (localName === 'image') {
      rawRef = ($el.attr('href') ?? $el.attr('xlink:href'))?.trim();
    } else if (localName === 'object') {
      const data = $el.attr('data')?.trim();
      const type = $el.attr('type')?.trim();
      if (isImageObjectElement(type, data)) {
        rawRef = data;
      }
    }
    if (rawRef && !isExternalOrDataUri(rawRef)) {
      resolvedCover = resolveZipRelativePath(coverDocPath, rawRef);
    }
  });

  return resolvedCover;
};

const isHtmlManifestItem = (item?: ParsedOpfManifestItem): boolean =>
  Boolean(
    item &&
    (/^(?:application\/xhtml\+xml|text\/html)$/i.test(item.mediaType) ||
      (!item.mediaType && /\.(?:x?html?)$/i.test(item.href))),
  );

export const parseOpfXml = (xml: string, opfPath: string): ParsedOpfData => {
  const $ = load(xml, { xmlMode: true });

  const metadataNode = $('*')
    .filter((_, el) => getTagLocalName(el) === 'metadata')
    .first();
  const metadataDescendants = metadataNode.find('*');

  const findMetadataText = (localName: string): string | undefined => {
    const match = metadataDescendants
      .filter((_, el) => getTagLocalName(el) === localName)
      .first()
      .text()
      .trim();
    return match || undefined;
  };

  const title = findMetadataText('title');
  const author = findMetadataText('creator');
  const artist = findMetadataText('contributor');
  const rawSummary = findMetadataText('description');
  const summary = rawSummary ? stripBasicHtml(rawSummary) : undefined;

  const subjectList: string[] = [];
  metadataDescendants.each((_, el) => {
    if (getTagLocalName(el) === 'subject') {
      const value = $(el).text().trim();
      if (value && !subjectList.includes(value)) {
        subjectList.push(value);
      }
    }
  });
  const genres = subjectList.length ? subjectList.join(', ') : undefined;

  const manifestById: Record<string, ParsedOpfManifestItem> = {};
  const manifestNode = $('*')
    .filter((_, el) => getTagLocalName(el) === 'manifest')
    .first();
  manifestNode.children().each((_, el) => {
    if (getTagLocalName(el) !== 'item') {
      return;
    }
    const id = $(el).attr('id')?.trim();
    const href = $(el).attr('href')?.trim();
    if (!id || !href) {
      return;
    }
    const mediaType = $(el).attr('media-type')?.trim() ?? '';
    const properties = ($(el).attr('properties')?.trim() ?? '')
      .split(/\s+/)
      .filter(Boolean);
    manifestById[id] = {
      id,
      href,
      resolvedPath: resolveZipRelativePath(opfPath, href),
      mediaType,
      properties,
    };
  });

  let coverIdFromMeta: string | undefined;
  metadataDescendants.each((_, el) => {
    if (
      getTagLocalName(el) === 'meta' &&
      $(el).attr('name')?.toLowerCase() === 'cover'
    ) {
      const content = $(el).attr('content')?.trim();
      if (content) {
        coverIdFromMeta = content;
      }
    }
  });

  const isImageManifestItem = (item?: ParsedOpfManifestItem): boolean =>
    Boolean(
      item &&
      (item.mediaType.toLowerCase().startsWith('image/') ||
        (!item.mediaType &&
          /\.(?:jpe?g|png|webp|gif|svg|bmp|avif)$/i.test(item.href))),
    );

  const manifestItems = Object.values(manifestById);
  const metaCoverItem = coverIdFromMeta
    ? manifestById[coverIdFromMeta]
    : undefined;
  const exactCoverItem = manifestById['cover-image'];
  const preferredCoverItem =
    (isImageManifestItem(metaCoverItem) ? metaCoverItem : undefined) ||
    manifestItems.find(
      item =>
        item.properties.includes('cover-image') &&
        (!item.mediaType || item.mediaType.toLowerCase().startsWith('image/')),
    ) ||
    (isImageManifestItem(exactCoverItem) ? exactCoverItem : undefined);

  const coverDocumentPath =
    !preferredCoverItem && isHtmlManifestItem(metaCoverItem)
      ? metaCoverItem?.resolvedPath
      : undefined;

  const genericCoverItem = manifestItems.find(
    item =>
      item.mediaType.toLowerCase().startsWith('image/') &&
      /cover/i.test(`${item.id} ${item.href}`),
  );

  const coverItem =
    preferredCoverItem ?? (coverDocumentPath ? undefined : genericCoverItem);

  const spineEl = $('*')
    .filter((_, el) => getTagLocalName(el) === 'spine')
    .first();
  const spineTocId = spineEl.attr('toc')?.trim();
  const ncxItem =
    (spineTocId && manifestById[spineTocId]) ||
    manifestItems.find(item => item.mediaType === 'application/x-dtbncx+xml');
  const navItem = manifestItems.find(item => item.properties.includes('nav'));

  const spineItems: ParsedOpfManifestItem[] = [];

  spineEl.children().each((_, el) => {
    if (getTagLocalName(el) !== 'itemref') {
      return;
    }
    const idref = $(el).attr('idref')?.trim();
    if (!idref) {
      return;
    }
    const item = manifestById[idref];
    if (!item) {
      return;
    }
    spineItems.push(item);
  });

  return {
    title,
    author,
    artist,
    summary,
    genres,
    coverPath: coverItem?.resolvedPath,
    coverDocumentPath,
    tocPath: ncxItem?.resolvedPath,
    navPath: navItem?.resolvedPath,
    spineItems,
    manifestById,
  };
};

export const parseNcxToc = (
  xml: string,
  ncxPath: string,
): Record<string, string> => {
  const $ = load(xml, { xmlMode: true });
  const titlesByPath: Record<string, string> = {};

  $('*')
    .filter((_, el) => getTagLocalName(el) === 'navpoint')
    .each((_, el) => {
      const children = $(el).children();
      const navLabel = children
        .filter((__, child) => getTagLocalName(child) === 'navlabel')
        .first();
      const textNode = navLabel
        .children()
        .filter((__, child) => getTagLocalName(child) === 'text')
        .first();
      const label = textNode.text().replace(/\s+/g, ' ').trim();
      const contentNode = children
        .filter((__, child) => getTagLocalName(child) === 'content')
        .first();
      const src = contentNode.attr('src')?.trim();
      if (!label || !src) {
        return;
      }
      const resolved = resolveZipRelativePath(ncxPath, src);
      if (!titlesByPath[resolved]) {
        titlesByPath[resolved] = label;
      }
    });

  return titlesByPath;
};

export const parseNavToc = (
  html: string,
  navPath: string,
): Record<string, string> => {
  const $ = load(html);
  const titlesByPath: Record<string, string> = {};

  let anchors = $('nav[epub\\:type~="toc"] a, nav[role="doc-toc"] a');
  if (!anchors.length) {
    anchors = $('nav[epub\\:type*="toc"] a');
  }
  if (!anchors.length) {
    anchors = $('nav')
      .filter((_, el) => {
        const epubType = ($(el).attr('epub:type') ?? '').toLowerCase();
        const role = ($(el).attr('role') ?? '').toLowerCase();
        if (/(?:^|\s)(?:landmarks|page-list|loi|lot)(?:\s|$)/.test(epubType)) {
          return false;
        }
        return role !== 'doc-pagelist' && role !== 'doc-landmarks';
      })
      .find('a');
  }

  anchors.each((_, el) => {
    const href = $(el).attr('href')?.trim();
    const label = $(el).text().replace(/\s+/g, ' ').trim();
    if (!href || !label || href.startsWith('#')) {
      return;
    }
    const resolved = resolveZipRelativePath(navPath, href);
    if (!titlesByPath[resolved]) {
      titlesByPath[resolved] = label;
    }
  });

  return titlesByPath;
};

export interface ChapterAssetDependencies {
  cssPaths: string[];
  imagePaths: string[];
}

export interface CssAssetDependencies {
  importPaths: string[];
  assetPaths: string[];
}

const CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const CSS_IMPORT_RE =
  /@import\s+(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s]+))\s*\)|"([^"]+)"|'([^']+)')[^;]*;?/gi;
const CSS_URL_RE = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)"'\s]+))\s*\)/gi;
const RECURSIVE_AT_RULE_RE =
  /^@(?:media|supports|layer|container|document|scope)(?:\s|\(|$)/i;
const ROOT_SELECTOR_START_RE = /^(?:html|body|:root)(?=$|[\s>+~.:#\[])/i;
const ROOT_SELECTOR_CHAIN_RE =
  /^[\s>+~]+(?:html|body|:root)(?=$|[\s>+~.:#\[])/i;

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const splitTopLevelSelectors = (selectorList: string): string[] => {
  const parts: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  const len = selectorList.length;

  for (let i = 0; i < len; i++) {
    const ch = selectorList[i];
    if (ch === '/' && selectorList[i + 1] === '*') {
      const end = selectorList.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < len) {
        if (selectorList[i] === '\\') {
          i += 2;
          continue;
        }
        if (selectorList[i] === quote) {
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '(') {
      parenDepth++;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth--;
    } else if (ch === '[') {
      bracketDepth++;
    } else if (ch === ']' && bracketDepth > 0) {
      bracketDepth--;
    } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      parts.push(selectorList.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(selectorList.slice(start));
  return parts;
};

const scopeSingleSelector = (raw: string, scopeSelector: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  if (
    trimmed === scopeSelector ||
    new RegExp(`^${escapeRegExp(scopeSelector)}(?:[\\s>+~.:#\\[]|$)`).test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  if (ROOT_SELECTOR_START_RE.test(trimmed)) {
    let rest = trimmed.replace(ROOT_SELECTOR_START_RE, '');
    while (ROOT_SELECTOR_CHAIN_RE.test(rest)) {
      rest = rest.replace(ROOT_SELECTOR_CHAIN_RE, '');
    }
    return `${scopeSelector}${rest}`;
  }
  return `${scopeSelector} ${trimmed}`;
};

const findMatchingBrace = (css: string, openIndex: number): number => {
  let depth = 0;
  let i = openIndex;
  const len = css.length;
  while (i < len) {
    const ch = css[i];
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < len) {
        if (css[i] === '\\') {
          i += 2;
          continue;
        }
        if (css[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  return -1;
};

export const EPUB_CSS_SCOPE_SELECTOR = '#LNReader-chapter';

/**
 * Scope EPUB stylesheet rules to the reader chapter container so author CSS
 * cannot bleed into reader UI chrome or override document-level html/body.
 * Leaves @font-face / @keyframes / @page untouched and recurses into grouping
 * at-rules such as @media and @supports.
 */
export const scopeEpubCss = (
  cssText: string,
  scopeSelector = EPUB_CSS_SCOPE_SELECTOR,
): string => {
  if (!cssText) {
    return cssText;
  }
  let out = '';
  let i = 0;
  const len = cssText.length;

  while (i < len) {
    const ch = cssText[i];
    if (/\s/.test(ch)) {
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && cssText[i + 1] === '*') {
      const end = cssText.indexOf('*/', i + 2);
      const stop = end === -1 ? len : end + 2;
      out += cssText.slice(i, stop);
      i = stop;
      continue;
    }

    const preludeStart = i;
    let stopChar = '';
    while (i < len) {
      const cur = cssText[i];
      if (cur === '/' && cssText[i + 1] === '*') {
        const end = cssText.indexOf('*/', i + 2);
        i = end === -1 ? len : end + 2;
        continue;
      }
      if (cur === '"' || cur === "'") {
        const quote = cur;
        i++;
        while (i < len) {
          if (cssText[i] === '\\') {
            i += 2;
            continue;
          }
          if (cssText[i] === quote) {
            i++;
            break;
          }
          i++;
        }
        continue;
      }
      if (cur === '{' || cur === ';') {
        stopChar = cur;
        break;
      }
      i++;
    }

    if (!stopChar) {
      out += cssText.slice(preludeStart);
      break;
    }

    const prelude = cssText.slice(preludeStart, i);
    if (stopChar === ';') {
      out += `${prelude};`;
      i++;
      continue;
    }

    const closeIndex = findMatchingBrace(cssText, i);
    if (closeIndex === -1) {
      out += cssText.slice(preludeStart);
      break;
    }

    const inner = cssText.slice(i + 1, closeIndex);
    const trimmedPrelude = prelude.trim();
    if (trimmedPrelude.startsWith('@')) {
      if (RECURSIVE_AT_RULE_RE.test(trimmedPrelude)) {
        out += `${prelude}{${scopeEpubCss(inner, scopeSelector)}}`;
      } else {
        out += `${prelude}{${inner}}`;
      }
    } else {
      const scopedSelectors: string[] = [];
      for (const part of splitTopLevelSelectors(trimmedPrelude)) {
        const scoped = scopeSingleSelector(part, scopeSelector);
        if (scoped && !scopedSelectors.includes(scoped)) {
          scopedSelectors.push(scoped);
        }
      }
      const trailingSpace = /\s+$/.exec(prelude)?.[0] ?? ' ';
      out += `${scopedSelectors.join(', ')}${trailingSpace}{${inner}}`;
    }
    i = closeIndex + 1;
  }

  return out;
};

export const extractCssDependencies = (
  cssText: string,
  cssEntryPath: string,
): CssAssetDependencies => {
  const cleanCss = cssText.replace(CSS_COMMENT_RE, ' ');
  const importSet = new Set<string>();
  const assetSet = new Set<string>();

  const cssWithoutImports = cleanCss.replace(
    CSS_IMPORT_RE,
    (_match, u1, u2, u3, u4, u5) => {
      const rawUrl = (u1 ?? u2 ?? u3 ?? u4 ?? u5 ?? '').trim();
      if (rawUrl && !isExternalOrDataUri(rawUrl)) {
        importSet.add(resolveZipRelativePath(cssEntryPath, rawUrl));
      }
      return ' ';
    },
  );

  let match: RegExpExecArray | null;
  CSS_URL_RE.lastIndex = 0;
  while ((match = CSS_URL_RE.exec(cssWithoutImports)) !== null) {
    const rawUrl = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (rawUrl && !isExternalOrDataUri(rawUrl)) {
      assetSet.add(resolveZipRelativePath(cssEntryPath, rawUrl));
    }
  }

  return {
    importPaths: Array.from(importSet),
    assetPaths: Array.from(assetSet),
  };
};

export const rewriteCssUrls = (
  cssText: string,
  cssEntryPath: string,
  assetUriByEntryPath: Record<string, string>,
  stripImports = true,
): string => {
  const body = stripImports ? cssText.replace(CSS_IMPORT_RE, '') : cssText;
  return body.replace(CSS_URL_RE, (full, u1, u2, u3) => {
    const rawUrl = (u1 ?? u2 ?? u3 ?? '').trim();
    if (!rawUrl || isExternalOrDataUri(rawUrl)) {
      return full;
    }
    const resolved = resolveZipRelativePath(cssEntryPath, rawUrl);
    const localUri = assetUriByEntryPath[resolved];
    return localUri ? `url('${localUri}')` : full;
  });
};

const splitSrcsetCandidates = (srcset: string): string[] => {
  const candidates: string[] = [];
  let start = 0;
  const len = srcset.length;
  while (start < len) {
    while (start < len && (srcset[start] === ',' || /\s/.test(srcset[start]))) {
      start++;
    }
    if (start >= len) {
      break;
    }
    if (/^data:/i.test(srcset.slice(start))) {
      const firstComma = srcset.indexOf(',', start);
      if (firstComma === -1) {
        candidates.push(srcset.slice(start).trim());
        break;
      }
      const nextComma = srcset.indexOf(',', firstComma + 1);
      if (nextComma === -1) {
        candidates.push(srcset.slice(start).trim());
        break;
      }
      candidates.push(srcset.slice(start, nextComma).trim());
      start = nextComma + 1;
      continue;
    }
    const comma = srcset.indexOf(',', start);
    if (comma === -1) {
      candidates.push(srcset.slice(start).trim());
      break;
    }
    candidates.push(srcset.slice(start, comma).trim());
    start = comma + 1;
  }
  return candidates.filter(Boolean);
};

export const extractSrcsetUrls = (srcset: string): string[] =>
  splitSrcsetCandidates(srcset)
    .map(candidate => candidate.split(/\s+/)[0] ?? '')
    .filter(url => Boolean(url) && !isExternalOrDataUri(url));

const rewriteSrcsetAttr = (
  srcset: string,
  baseEntryPath: string,
  uriByEntryPath: Record<string, string>,
): string =>
  splitSrcsetCandidates(srcset)
    .map(candidate => {
      const parts = candidate.split(/\s+/);
      const rawUrl = parts[0] ?? '';
      if (!rawUrl || isExternalOrDataUri(rawUrl)) {
        return candidate;
      }
      const resolved = resolveZipRelativePath(baseEntryPath, rawUrl);
      const localUri = uriByEntryPath[resolved];
      if (!localUri) {
        return candidate;
      }
      parts[0] = localUri;
      return parts.join(' ');
    })
    .join(', ');

export const extractChapterDependencies = (
  rawHtml: string,
  chapterEntryPath: string,
): ChapterAssetDependencies => {
  const $ = load(expandNonVoidSelfClosingHtmlTags(rawHtml));
  const cssSet = new Set<string>();
  const imgSet = new Set<string>();

  $('link[href]').each((_, el) => {
    const rel = ($(el).attr('rel') ?? '').toLowerCase();
    const type = ($(el).attr('type') ?? '').toLowerCase();
    const href = $(el).attr('href')?.trim();
    if (!href || isExternalOrDataUri(href)) {
      return;
    }
    if (
      rel.includes('stylesheet') ||
      type === 'text/css' ||
      /\.css$/i.test(href)
    ) {
      cssSet.add(resolveZipRelativePath(chapterEntryPath, href));
    }
  });

  $('img[src]').each((_, el) => {
    const src = $(el).attr('src')?.trim();
    if (src && !isExternalOrDataUri(src)) {
      imgSet.add(resolveZipRelativePath(chapterEntryPath, src));
    }
  });

  $('img[srcset], source[srcset]').each((_, el) => {
    const srcset = $(el).attr('srcset')?.trim();
    if (!srcset) {
      return;
    }
    for (const url of extractSrcsetUrls(srcset)) {
      imgSet.add(resolveZipRelativePath(chapterEntryPath, url));
    }
  });

  $('image').each((_, el) => {
    const href = ($(el).attr('href') ?? $(el).attr('xlink:href'))?.trim();
    if (href && !isExternalOrDataUri(href)) {
      imgSet.add(resolveZipRelativePath(chapterEntryPath, href));
    }
  });

  $('object[data]').each((_, el) => {
    const data = $(el).attr('data')?.trim();
    const type = $(el).attr('type')?.trim();
    if (!data || isExternalOrDataUri(data)) {
      return;
    }
    if (isImageObjectElement(type, data)) {
      imgSet.add(resolveZipRelativePath(chapterEntryPath, data));
    }
  });

  $('style').each((_, el) => {
    const cssText = $(el).html();
    if (!cssText) {
      return;
    }
    const cssDeps = extractCssDependencies(cssText, chapterEntryPath);
    for (const imp of cssDeps.importPaths) {
      cssSet.add(imp);
    }
    for (const asset of cssDeps.assetPaths) {
      imgSet.add(asset);
    }
  });

  $('[style]').each((_, el) => {
    const inlineCss = $(el).attr('style');
    if (!inlineCss) {
      return;
    }
    const cssDeps = extractCssDependencies(inlineCss, chapterEntryPath);
    for (const asset of cssDeps.assetPaths) {
      imgSet.add(asset);
    }
  });

  return {
    cssPaths: Array.from(cssSet),
    imagePaths: Array.from(imgSet),
  };
};

export const rewriteInPlaceChapterHtml = ({
  rawHtml,
  chapterEntryPath,
  cssBlocks,
  imageUriByEntryPath,
}: {
  rawHtml: string;
  chapterEntryPath: string;
  cssBlocks: string[];
  imageUriByEntryPath: Record<string, string>;
}): string => {
  const $ = load(expandNonVoidSelfClosingHtmlTags(rawHtml));

  $('object').each((_, el) => {
    const $obj = $(el);
    const data = $obj.attr('data')?.trim();
    const type = $obj.attr('type')?.trim();
    const fallbackImg = $obj.find('img').first();
    if (data && isImageObjectElement(type, data)) {
      const localUri = isExternalOrDataUri(data)
        ? /^(?:https?:|data:image\/)/i.test(data)
          ? data
          : undefined
        : imageUriByEntryPath[resolveZipRelativePath(chapterEntryPath, data)];
      if (localUri) {
        const $img = $('<img>').attr('src', localUri);
        for (const attrName of ['width', 'height', 'class', 'id', 'style']) {
          const val = $obj.attr(attrName);
          if (val) {
            $img.attr(attrName, val);
          }
        }
        const alt =
          fallbackImg.attr('alt') ??
          $obj.attr('aria-label') ??
          $obj.attr('title') ??
          $obj.text().trim();
        if (alt) {
          $img.attr('alt', alt);
        }
        $obj.replaceWith($img);
        return;
      }
    }
    if (fallbackImg.length > 0) {
      $obj.replaceWith(fallbackImg);
      return;
    }
    $obj.remove();
  });

  $('script, iframe, object, embed, base, link[rel*="stylesheet"]').remove();

  $('*').each((_, el) => {
    const attribs = (el as { attribs?: Record<string, string> }).attribs;
    if (!attribs) {
      return;
    }
    for (const attrName of Object.keys(attribs)) {
      if (attrName.toLowerCase().startsWith('on')) {
        $(el).removeAttr(attrName);
      }
    }
  });

  $('img[src]').each((_, el) => {
    const src = $(el).attr('src')?.trim();
    if (!src || isExternalOrDataUri(src)) {
      return;
    }
    const resolved = resolveZipRelativePath(chapterEntryPath, src);
    const localUri = imageUriByEntryPath[resolved];
    if (localUri) {
      $(el).attr('src', localUri);
    }
  });

  $('img[srcset], source[srcset]').each((_, el) => {
    const srcset = $(el).attr('srcset')?.trim();
    if (!srcset) {
      return;
    }
    $(el).attr(
      'srcset',
      rewriteSrcsetAttr(srcset, chapterEntryPath, imageUriByEntryPath),
    );
  });

  $('image').each((_, el) => {
    const rawHref = ($(el).attr('href') ?? $(el).attr('xlink:href'))?.trim();
    if (!rawHref || isExternalOrDataUri(rawHref)) {
      return;
    }
    const resolved = resolveZipRelativePath(chapterEntryPath, rawHref);
    const localUri = imageUriByEntryPath[resolved];
    if (localUri) {
      if ($(el).attr('href') !== undefined) {
        $(el).attr('href', localUri);
      }
      if ($(el).attr('xlink:href') !== undefined) {
        $(el).attr('xlink:href', localUri);
      }
    }
  });

  // Unwrap image-only <svg> wrappers (matching EpubChapterNormalizer.cpp) so
  // covers and illustrations render as responsive <img> elements.
  $('svg').each((_, svgEl) => {
    const $svg = $(svgEl);
    const imageEls: (typeof svgEl)[] = [];
    let description = '';
    let canUnwrap = true;

    for (const child of $svg.contents().toArray()) {
      if (child.type === 'text') {
        if (child.data?.trim()) {
          canUnwrap = false;
          break;
        }
        continue;
      }
      if (child.type !== 'tag') {
        continue;
      }
      const tagName = child.tagName?.toLowerCase() ?? '';
      const localName = tagName.includes(':')
        ? tagName.slice(tagName.indexOf(':') + 1)
        : tagName;
      if (localName === 'image') {
        const href = (
          $(child).attr('href') ?? $(child).attr('xlink:href')
        )?.trim();
        if (!href) {
          canUnwrap = false;
          break;
        }
        imageEls.push(child);
      } else if (localName === 'title' || localName === 'desc') {
        if (!description) {
          description = $(child).text().trim();
        }
      } else {
        canUnwrap = false;
        break;
      }
    }

    if (!canUnwrap || imageEls.length === 0) {
      return;
    }

    const replacementHtml = imageEls
      .map(imgEl => {
        const $source = $(imgEl);
        const $img = $('<img>');
        const attribs = (imgEl as { attribs?: Record<string, string> }).attribs;
        if (attribs) {
          for (const [attrName, attrValue] of Object.entries(attribs)) {
            const lower = attrName.toLowerCase();
            if (lower !== 'href' && lower !== 'xlink:href') {
              $img.attr(attrName, attrValue);
            }
          }
        }
        const src = (
          $source.attr('href') ?? $source.attr('xlink:href')
        )?.trim();
        if (src) {
          $img.attr('src', src);
        }
        if (description && !$img.attr('alt')) {
          $img.attr('alt', description);
        }
        return $.html($img);
      })
      .join('');

    $svg.replaceWith(replacementHtml);
  });

  $('[style]').each((_, el) => {
    const inlineCss = $(el).attr('style');
    if (inlineCss) {
      $(el).attr(
        'style',
        rewriteCssUrls(inlineCss, chapterEntryPath, imageUriByEntryPath, false),
      );
    }
  });

  const normalizedChapterEntry = normalizeZipPath(chapterEntryPath);
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href')?.trim();
    if (!href || isExternalOrDataUri(href)) {
      return;
    }
    const resolved = resolveZipRelativePath(chapterEntryPath, href);
    const hashIndex = href.indexOf('#');
    const fragment = hashIndex >= 0 ? href.slice(hashIndex) : '';
    if (resolved === normalizedChapterEntry) {
      $(el).attr('href', fragment || '#');
    } else {
      $(el).attr('data-epub-href', `${resolved}${fragment}`);
      $(el).removeAttr('href');
    }
  });

  const headStyles: string[] = [];
  $('head style').each((_, el) => {
    const text = $(el).html()?.trim();
    if (text) {
      headStyles.push(
        rewriteCssUrls(text, chapterEntryPath, imageUriByEntryPath, true),
      );
    }
  });

  $('body style').each((_, el) => {
    const text = $(el).html()?.trim();
    if (text) {
      $(el).html(
        scopeEpubCss(
          rewriteCssUrls(text, chapterEntryPath, imageUriByEntryPath, true),
        ).replace(/<\/style/gi, '<\\/style'),
      );
    }
  });

  const combinedStyles = [...cssBlocks, ...headStyles]
    .map(css => scopeEpubCss(css.trim()).replace(/<\/style/gi, '<\\/style'))
    .filter(Boolean);

  const styleBlock = combinedStyles.length
    ? `<style data-epub-css="1">\n${combinedStyles.join('\n')}\n</style>\n`
    : '';

  const bodyHtml = $('body').html();
  const content = bodyHtml !== null ? bodyHtml : $.html();
  return `${styleBlock}${content}`;
};
