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
  summary?: string;
  genres?: string;
  coverPath?: string;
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

export const parseOpfXml = (xml: string, opfPath: string): ParsedOpfData => {
  const $ = load(xml, { xmlMode: true });

  const findMetadataText = (localName: string): string | undefined => {
    const match = $('*')
      .filter((_, el) => getTagLocalName(el) === localName)
      .first()
      .text()
      .trim();
    return match || undefined;
  };

  const title = findMetadataText('title');
  const author = findMetadataText('creator');
  const rawSummary = findMetadataText('description');
  const summary = rawSummary ? stripBasicHtml(rawSummary) : undefined;

  const subjectList: string[] = [];
  $('*').each((_, el) => {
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
  $('*').each((_, el) => {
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
  const coverItem =
    (isImageManifestItem(metaCoverItem) ? metaCoverItem : undefined) ||
    manifestItems.find(
      item =>
        item.properties.includes('cover-image') &&
        (!item.mediaType || item.mediaType.toLowerCase().startsWith('image/')),
    ) ||
    manifestItems.find(
      item =>
        item.mediaType.toLowerCase().startsWith('image/') &&
        /cover/i.test(`${item.id} ${item.href}`),
    );

  const spineEl = $('*')
    .filter((_, el) => getTagLocalName(el) === 'spine')
    .first();
  const spineTocId = spineEl.attr('toc')?.trim();
  const ncxItem =
    (spineTocId && manifestById[spineTocId]) ||
    manifestItems.find(item => item.mediaType === 'application/x-dtbncx+xml');
  const navItem = manifestItems.find(item => item.properties.includes('nav'));

  const allItemRefs: ParsedOpfManifestItem[] = [];
  const linearItems: ParsedOpfManifestItem[] = [];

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
    allItemRefs.push(item);
    const linear = $(el).attr('linear')?.trim().toLowerCase();
    if (linear !== 'no') {
      linearItems.push(item);
    }
  });

  return {
    title,
    author,
    summary,
    genres,
    coverPath: coverItem?.resolvedPath,
    tocPath: ncxItem?.resolvedPath,
    navPath: navItem?.resolvedPath,
    spineItems: linearItems.length ? linearItems : allItemRefs,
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

  let anchors = $('nav[epub\\:type*="toc"] a, nav[role="doc-toc"] a');
  if (!anchors.length) {
    anchors = $('nav a');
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

const isExternalOrDataUri = (value: string): boolean =>
  /^(?:https?:|data:|mailto:|tel:|file:|javascript:|#)/i.test(value.trim());

const CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const CSS_IMPORT_RE =
  /@import\s+(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s]+))\s*\)|"([^"]+)"|'([^']+)')[^;]*;?/gi;
const CSS_URL_RE = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)"'\s]+))\s*\)/gi;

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
        rewriteCssUrls(
          text,
          chapterEntryPath,
          imageUriByEntryPath,
          true,
        ).replace(/<\/style/gi, '<\\/style'),
      );
    }
  });

  const combinedStyles = [...cssBlocks, ...headStyles]
    .map(css => css.trim().replace(/<\/style/gi, '<\\/style'))
    .filter(Boolean);

  const styleBlock = combinedStyles.length
    ? `<style data-epub-css="1">\n${combinedStyles.join('\n')}\n</style>\n`
    : '';

  const bodyHtml = $('body').html();
  const content = bodyHtml !== null ? bodyHtml : $.html();
  return `${styleBlock}${content}`;
};
