import { load } from 'cheerio';

export const IN_PLACE_CHAPTER_PREFIX = 'in-place://';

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

  const manifestItems = Object.values(manifestById);
  const coverItem =
    (coverIdFromMeta && manifestById[coverIdFromMeta]) ||
    manifestItems.find(item => item.properties.includes('cover-image')) ||
    manifestItems.find(
      item =>
        item.mediaType.startsWith('image/') &&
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

const isExternalOrDataUri = (value: string): boolean =>
  /^(?:https?:|data:|mailto:|tel:|file:|javascript:|#)/i.test(value.trim());

export const extractChapterDependencies = (
  rawHtml: string,
  chapterEntryPath: string,
): ChapterAssetDependencies => {
  const $ = load(rawHtml);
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

  $('image').each((_, el) => {
    const href = ($(el).attr('href') ?? $(el).attr('xlink:href'))?.trim();
    if (href && !isExternalOrDataUri(href)) {
      imgSet.add(resolveZipRelativePath(chapterEntryPath, href));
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
  const $ = load(rawHtml);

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

  const headStyles: string[] = [];
  $('head style').each((_, el) => {
    const text = $(el).html()?.trim();
    if (text) {
      headStyles.push(text);
    }
  });

  const combinedStyles = [...cssBlocks, ...headStyles]
    .map(css => css.trim())
    .filter(Boolean);

  const styleBlock = combinedStyles.length
    ? `<style data-epub-css="1">\n${combinedStyles.join('\n')}\n</style>\n`
    : '';

  const bodyHtml = $('body').html();
  const content = bodyHtml !== null ? bodyHtml : $.html();
  return `${styleBlock}${content}`;
};
