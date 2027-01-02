import * as DocumentPicker from 'expo-document-picker';
import {
  eq,
  and,
  or,
  like,
  desc,
  sql,
  inArray,
  ne,
  getColumns,
  is,
  SQL,
} from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Scalar, Transaction } from '@op-engineering/op-sqlite';

import { fetchNovel } from '@services/plugin/fetch';
import { insertChapters } from './ChapterQueries';
import { updateNovelSchedule } from '@services/updates/novelSchedule';

import { showToast } from '@utils/showToast';
import { getString } from '@i18n/translations';
import {
  BackupNovel,
  DBNovelInfo,
  NovelInfo,
  type RestoredNovelMapping,
} from '../types';
import { SourceNovel } from '@plugins/types';
import { NOVEL_STORAGE } from '@utils/Storages';
import { downloadFile } from '@plugins/helpers/fetch';
import { getPlugin } from '@plugins/pluginManager';
import { dbManager } from '@database/db';
import {
  novelSchema,
  novelCategorySchema,
  categorySchema,
  chapterSchema,
} from '@database/schema';
import type { TransactionParameter } from '@database/manager/manager.d';
import { getLibraryDefaultCategoryId } from '@hooks/persisted/useSettings';
import NativeFile from '@modules/native-file';
import { BUILT_IN_CATEGORY_IDS } from '@database/constants';
import { LOCAL_FOLDER_EPUB_PLUGIN_ID } from '@plugins/constants';
import {
  createNovelTriggerQueryDelete,
  createNovelTriggerQueryInsert,
} from '@database/queryStrings/triggers';

const LOCAL_PLUGIN_ID = 'local';

const isLocalPlugin = (pluginId: string): boolean =>
  pluginId === LOCAL_PLUGIN_ID || pluginId === LOCAL_FOLDER_EPUB_PLUGIN_ID;

const shouldForceLocalCategory = (
  pluginId: string,
  categoryIds?: number[],
): boolean => {
  if (pluginId === LOCAL_PLUGIN_ID) {
    return true;
  }
  if (pluginId === LOCAL_FOLDER_EPUB_PLUGIN_ID) {
    return !categoryIds?.length;
  }
  return false;
};

const toSafeFileUri = (path: string): string =>
  path.startsWith('file://')
    ? path
    : encodeURI(`file://${path}`).replace(/#/g, '%23').replace(/\?/g, '%3F');

const decodeFileUriPath = (uri: string): string => {
  const raw = uri.replace(/^file:\/\//i, '');
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

const canonicalizeInPlacePath = (uri: string): string => {
  const withoutScheme = uri
    .replace(/^in-place:\/\//i, '')
    .replace(/^file:\/\/(?:localhost)?/i, '');
  const decoded = decodeFileUriPath(withoutScheme);
  return decoded.replace(/^\/private\/var\//, '/var/').replace(/\/+$/, '');
};

const normalizeLocalNovel = <
  T extends { pluginId: string; isLocal?: boolean | null },
>(
  novel: T,
): T =>
  isLocalPlugin(novel.pluginId) && !novel.isLocal
    ? { ...novel, isLocal: true }
    : novel;

const getBuiltInDefaultCategory = async (tx: TransactionParameter) => {
  const defaultCategory = await tx
    .select({ id: categorySchema.id })
    .from(categorySchema)
    .where(eq(categorySchema.id, BUILT_IN_CATEGORY_IDS.default))
    .get();

  return defaultCategory ? [defaultCategory] : [];
};

const getCategoriesForNewNovel = async (
  tx: TransactionParameter,
  categoryIds?: number[],
) => {
  if (categoryIds !== undefined) {
    if (categoryIds.length) {
      const selectedCategories = await tx
        .select({ id: categorySchema.id })
        .from(categorySchema)
        .where(inArray(categorySchema.id, categoryIds))
        .all();

      if (selectedCategories.length) {
        return selectedCategories;
      }
    }

    return getBuiltInDefaultCategory(tx);
  }

  const preferredCategoryId = getLibraryDefaultCategoryId();

  if (preferredCategoryId) {
    const preferredCategory = await tx
      .select({ id: categorySchema.id })
      .from(categorySchema)
      .where(eq(categorySchema.id, preferredCategoryId))
      .get();

    if (preferredCategory) {
      return [preferredCategory];
    }
  }

  return getBuiltInDefaultCategory(tx);
};

const getCategoryForNewNovel = async (tx: TransactionParameter) =>
  (await getCategoriesForNewNovel(tx))[0];

/**
 * Inserts a novel and its chapters into the database using Drizzle ORM.
 * Also handles downloading the novel cover if available.
 */
export const insertNovelAndChapters = async (
  pluginId: string,
  sourceNovel: SourceNovel,
): Promise<number | undefined> => {
  const result = await dbManager.write(async tx => {
    return tx
      .insert(novelSchema)
      .values({
        path: sourceNovel.path,
        pluginId,
        name: sourceNovel.name,
        cover: sourceNovel.cover || null,
        summary: sourceNovel.summary || null,
        author: sourceNovel.author || null,
        artist: sourceNovel.artist || null,
        status: sourceNovel.status || null,
        genres: sourceNovel.genres || null,
        totalPages: sourceNovel.totalPages || 0,
        isLocal: isLocalPlugin(pluginId),
      })
      .onConflictDoNothing()
      .returning()
      .all();
  });

  const novelId = result?.[0]?.id;

  if (novelId) {
    if (sourceNovel.cover) {
      const novelDir = NOVEL_STORAGE + '/' + pluginId + '/' + novelId;
      await NativeFile.mkdir(novelDir);
      const novelCoverPath = novelDir + '/cover.png';
      const novelCoverUri = toSafeFileUri(novelCoverPath);

      try {
        if (sourceNovel.cover.startsWith('file://')) {
          await NativeFile.copyFile(
            decodeFileUriPath(sourceNovel.cover),
            novelCoverPath,
          );
        } else {
          await downloadFile(
            sourceNovel.cover,
            novelCoverPath,
            getPlugin(pluginId)?.imageRequestInit,
          );
        }
        await dbManager.write(async tx => {
          tx.update(novelSchema)
            .set({ cover: novelCoverUri })
            .where(eq(novelSchema.id, novelId))
            .run();
        });
      } catch {
        // Silently fail cover download
      }
    }
    await insertChapters(novelId, sourceNovel.chapters);
  }
  return novelId;
};

export const getAllNovels = async (): Promise<NovelInfo[]> => {
  const rows = await dbManager.select().from(novelSchema).all();
  return rows.map(normalizeLocalNovel);
};

export const getNovelById = (novelId: number): DBNovelInfo | undefined => {
  const res = dbManager.getSync(
    dbManager.select().from(novelSchema).where(eq(novelSchema.id, novelId)),
  );
  return res ? normalizeLocalNovel(res) : undefined;
};

export const getNovelByPath = (
  novelPath: string,
  pluginId: string,
): DBNovelInfo | undefined => {
  const res = dbManager.getSync(
    dbManager
      .select()
      .from(novelSchema)
      .where(
        and(
          eq(novelSchema.path, novelPath),
          eq(novelSchema.pluginId, pluginId),
        ),
      ),
  );
  return res ? normalizeLocalNovel(res) : undefined;
};

/**
 * Finds a stored novel by its path or a longer path below it, library entries
 * first. Shared URLs store a site's long form ("fiction/1/title") while browse
 * results use the short one ("fiction/1"), so both can name one novel.
 */
export const getNovelByPathPrefix = (
  novelPath: string,
  pluginId: string,
): DBNovelInfo | undefined => {
  const res = dbManager.getSync(
    dbManager
      .select()
      .from(novelSchema)
      .where(
        and(
          eq(novelSchema.pluginId, pluginId),
          or(
            eq(novelSchema.path, novelPath),
            like(novelSchema.path, `${novelPath}/%`),
          ),
        ),
      )
      .orderBy(desc(novelSchema.inLibrary), novelSchema.id),
  );
  return res ? normalizeLocalNovel(res) : undefined;
};

/**
 * Toggles a novel's presence in the library.
 * Manages category associations and novel info retrieval if it doesn't exist.
 */
export const switchNovelToLibraryQuery = async (
  novelPath: string,
  pluginId: string,
  categoryIds?: number[],
): Promise<NovelInfo | undefined> => {
  const novel = await getNovelByPath(novelPath, pluginId);
  if (novel) {
    const newInLibrary = !novel.inLibrary;
    const isLocal = isLocalPlugin(novel.pluginId);
    await dbManager.write(async tx => {
      await tx
        .update(novelSchema)
        .set({
          inLibrary: newInLibrary,
          ...(isLocal && !novel.isLocal ? { isLocal: true } : {}),
        })
        .where(eq(novelSchema.id, novel.id))
        .run();

      if (!newInLibrary) {
        // Remove from library: delete categories
        await tx
          .delete(novelCategorySchema)
          .where(eq(novelCategorySchema.novelId, novel.id))
          .run();
        showToast(getString('browseScreen.removeFromLibrary'));
      } else {
        // Add to library with the selected or configured default categories.
        const categories = await getCategoriesForNewNovel(tx, categoryIds);

        if (categories.length) {
          await tx
            .insert(novelCategorySchema)
            .values(
              categories.map((category: { id: number }) => ({
                novelId: novel.id,
                categoryId: category.id,
              })),
            )
            .run();
        }

        if (shouldForceLocalCategory(novel.pluginId, categoryIds)) {
          await tx
            .insert(novelCategorySchema)
            .values({
              novelId: novel.id,
              categoryId: BUILT_IN_CATEGORY_IDS.local,
            })
            .onConflictDoNothing()
            .run();
        }
        showToast(getString('browseScreen.addedToLibrary'));
      }
    });
    if (newInLibrary) {
      await updateNovelSchedule(novel.id);
    }
    const updated: DBNovelInfo = { ...novel, inLibrary: newInLibrary };
    return normalizeLocalNovel(updated);
  } else {
    const sourceNovel = await fetchNovel(pluginId, novelPath);
    const novelId = await insertNovelAndChapters(pluginId, sourceNovel);
    if (novelId) {
      const isLocal = isLocalPlugin(pluginId);
      await dbManager.write(async tx => {
        await tx
          .update(novelSchema)
          .set({
            inLibrary: true,
            ...(isLocal ? { isLocal: true } : {}),
          })
          .where(eq(novelSchema.id, novelId))
          .run();

        const categories = await getCategoriesForNewNovel(tx, categoryIds);

        if (categories.length) {
          await tx
            .insert(novelCategorySchema)
            .values(
              categories.map((category: { id: number }) => ({
                novelId: novelId,
                categoryId: category.id,
              })),
            )
            .run();
        }

        if (shouldForceLocalCategory(pluginId, categoryIds)) {
          await tx
            .insert(novelCategorySchema)
            .values({
              novelId,
              categoryId: BUILT_IN_CATEGORY_IDS.local,
            })
            .onConflictDoNothing()
            .run();
        }
      });
      await updateNovelSchedule(novelId);
      showToast(getString('browseScreen.addedToLibrary'));
      return getNovelById(novelId);
    }
  }
};

/**
 * Removes multiple novels from the library and clears their categories.
 */
export const removeNovelsFromLibrary = async (novelIds: number[]) => {
  if (!novelIds.length) return;

  await dbManager.write(async tx => {
    await tx
      .update(novelSchema)
      .set({ inLibrary: false })
      .where(inArray(novelSchema.id, novelIds))
      .run();

    await tx
      .delete(novelCategorySchema)
      .where(inArray(novelCategorySchema.novelId, novelIds))
      .run();
  });
  showToast(getString('browseScreen.removeFromLibrary'));
};

export const getCachedNovels = async (): Promise<NovelInfo[]> => {
  return dbManager
    .select()
    .from(novelSchema)
    .where(eq(novelSchema.inLibrary, false))
    .all();
};

export const deleteCachedNovels = async () => {
  await dbManager.write(async tx => {
    await tx.delete(novelSchema).where(eq(novelSchema.inLibrary, false)).run();
  });
  showToast(getString('advancedSettingsScreen.cachedNovelsDeletedToast'));
};

/**
 * Restore a novel from backup using Drizzle ORM.
 */
export const restoreLibrary = async (novel: NovelInfo) => {
  const sourceNovel = await fetchNovel(novel.pluginId, novel.path).catch(e => {
    throw e;
  });

  const novelId = await dbManager.write(async tx => {
    const row = await tx
      .insert(novelSchema)
      .values({
        path: sourceNovel.path,
        name: novel.name,
        pluginId: novel.pluginId,
        cover: novel.cover || '',
        summary: novel.summary || '',
        author: novel.author || '',
        artist: novel.artist || '',
        status: novel.status || '',
        genres: novel.genres || '',
        totalPages: sourceNovel.totalPages || 0,
        inLibrary: true,
        isLocal: isLocalPlugin(novel.pluginId),
      })
      .onConflictDoUpdate({
        target: [novelSchema.path, novelSchema.pluginId],
        set: {
          name: novel.name,
          cover: novel.cover || '',
          summary: novel.summary || '',
          author: novel.author || '',
          artist: novel.artist || '',
          status: novel.status || '',
          genres: novel.genres || '',
          totalPages: sourceNovel.totalPages || 0,
          inLibrary: true,
          isLocal: isLocalPlugin(novel.pluginId),
        },
      })
      .returning()
      .get();

    if (row) {
      const defaultCategory = await getCategoryForNewNovel(tx);

      if (defaultCategory) {
        await tx
          .insert(novelCategorySchema)
          .values({
            novelId: row.id,
            categoryId: defaultCategory.id,
          })
          .onConflictDoNothing()
          .run();
      }
    }
    return row?.id;
  });

  if (novelId && sourceNovel.chapters) {
    await insertChapters(novelId, sourceNovel.chapters);
  }
};

export const getInPlaceNovelCanonicalPaths = async (
  options: { includeRemoved?: boolean } = {},
): Promise<Set<string>> => {
  const { includeRemoved = false } = options;
  const whereClause = includeRemoved
    ? eq(novelSchema.pluginId, LOCAL_FOLDER_EPUB_PLUGIN_ID)
    : and(
        eq(novelSchema.pluginId, LOCAL_FOLDER_EPUB_PLUGIN_ID),
        eq(novelSchema.inLibrary, true),
      );

  const rows = await dbManager
    .select({ path: novelSchema.path })
    .from(novelSchema)
    .where(whereClause)
    .all();

  const paths = new Set<string>();
  for (const row of rows) {
    paths.add(row.path);
    paths.add(canonicalizeInPlacePath(row.path));
  }
  return paths;
};

const persistInPlaceCover = async (
  novelId: number,
  cover: string,
  options?: { cacheBust?: boolean },
): Promise<string | null> => {
  const cleanCover = cover.split(/[?#]/, 1)[0];
  if (!cleanCover || /^https?:/i.test(cleanCover)) {
    return null;
  }
  const novelDir =
    NOVEL_STORAGE + '/' + LOCAL_FOLDER_EPUB_PLUGIN_ID + '/' + novelId;
  const novelCoverPath = novelDir + '/cover.png';
  const baseCoverUri = toSafeFileUri(novelCoverPath);
  try {
    await NativeFile.mkdir(novelDir);
    await NativeFile.copyFile(decodeFileUriPath(cleanCover), novelCoverPath);
    return options?.cacheBust ? `${baseCoverUri}?${Date.now()}` : baseCoverUri;
  } catch {
    return null;
  }
};

export const addInPlaceNovelToLibrary = async (
  novel: SourceNovel,
  categoryId?: number,
): Promise<{ id: number; alreadyExists: boolean }> => {
  const targetCanonical = canonicalizeInPlacePath(novel.path);
  const targetCategoryIds = categoryId !== undefined ? [categoryId] : undefined;

  const existingRows = await dbManager
    .select()
    .from(novelSchema)
    .where(eq(novelSchema.pluginId, LOCAL_FOLDER_EPUB_PLUGIN_ID))
    .all();

  const existing = existingRows.find(
    row =>
      row.path === novel.path ||
      canonicalizeInPlacePath(row.path) === targetCanonical,
  );

  if (existing) {
    if (existing.inLibrary) {
      return { id: existing.id, alreadyExists: true };
    }

    const storageDirUri = toSafeFileUri(
      `${NOVEL_STORAGE}/${LOCAL_FOLDER_EPUB_PLUGIN_ID}/${existing.id}/`,
    );
    const shouldPersistCover =
      Boolean(novel.cover) &&
      (!existing.cover || !existing.cover.startsWith(storageDirUri));
    const persistedCover =
      shouldPersistCover && novel.cover
        ? await persistInPlaceCover(existing.id, novel.cover)
        : null;

    await dbManager.write(async tx => {
      await tx
        .update(novelSchema)
        .set({
          inLibrary: true,
          isLocal: true,
          ...(persistedCover ? { cover: persistedCover } : {}),
        })
        .where(eq(novelSchema.id, existing.id))
        .run();

      const categories = await getCategoriesForNewNovel(tx, targetCategoryIds);
      for (const category of categories) {
        await tx
          .insert(novelCategorySchema)
          .values({ novelId: existing.id, categoryId: category.id })
          .onConflictDoNothing()
          .run();
      }

      if (
        shouldForceLocalCategory(LOCAL_FOLDER_EPUB_PLUGIN_ID, targetCategoryIds)
      ) {
        await tx
          .insert(novelCategorySchema)
          .values({
            novelId: existing.id,
            categoryId: BUILT_IN_CATEGORY_IDS.local,
          })
          .onConflictDoNothing()
          .run();
      }
    });

    return { id: existing.id, alreadyExists: false };
  }

  const novelId = await insertNovelAndChapters(
    LOCAL_FOLDER_EPUB_PLUGIN_ID,
    novel,
  );
  if (!novelId) {
    const raced = getNovelByPath(novel.path, LOCAL_FOLDER_EPUB_PLUGIN_ID);
    if (raced) {
      return { id: raced.id, alreadyExists: true };
    }
    throw new Error(`Failed to add in-place EPUB to library: ${novel.path}`);
  }

  const storageDirUri = toSafeFileUri(
    `${NOVEL_STORAGE}/${LOCAL_FOLDER_EPUB_PLUGIN_ID}/${novelId}/`,
  );
  const insertedNovel = getNovelById(novelId);
  const needsCoverPersist =
    Boolean(novel.cover) &&
    (!insertedNovel?.cover || !insertedNovel.cover.startsWith(storageDirUri));
  const persistedCover =
    needsCoverPersist && novel.cover
      ? await persistInPlaceCover(novelId, novel.cover)
      : null;

  await dbManager.write(async tx => {
    await tx
      .update(novelSchema)
      .set({
        inLibrary: true,
        isLocal: true,
        ...(persistedCover ? { cover: persistedCover } : {}),
      })
      .where(eq(novelSchema.id, novelId))
      .run();

    const categories = await getCategoriesForNewNovel(tx, targetCategoryIds);
    for (const category of categories) {
      await tx
        .insert(novelCategorySchema)
        .values({ novelId, categoryId: category.id })
        .onConflictDoNothing()
        .run();
    }

    if (
      shouldForceLocalCategory(LOCAL_FOLDER_EPUB_PLUGIN_ID, targetCategoryIds)
    ) {
      await tx
        .insert(novelCategorySchema)
        .values({
          novelId,
          categoryId: BUILT_IN_CATEGORY_IDS.local,
        })
        .onConflictDoNothing()
        .run();
    }
  });

  return { id: novelId, alreadyExists: false };
};

export const refreshInPlaceEpubNovel = async (
  novelId: number,
  novelPath: string,
  pluginId: string = LOCAL_FOLDER_EPUB_PLUGIN_ID,
): Promise<void> => {
  const sourceNovel = await fetchNovel(pluginId, novelPath);
  const existing = getNovelById(novelId);
  let nextCover = existing?.cover ?? sourceNovel.cover ?? null;

  const novelDir = NOVEL_STORAGE + '/' + pluginId + '/' + novelId;
  const novelCoverPath = novelDir + '/cover.png';
  const defaultCoverUri = toSafeFileUri(novelCoverPath);
  const existingCoverBase = existing?.cover?.split(/[?#]/, 1)[0];
  const hasCustomCover = Boolean(
    existingCoverBase &&
    existingCoverBase !== defaultCoverUri &&
    existingCoverBase !== novelCoverPath &&
    !existingCoverBase.includes('/in-place-epub/covers/'),
  );

  if (!hasCustomCover && sourceNovel.cover) {
    await NativeFile.mkdir(novelDir);
    const novelCoverUri = `${defaultCoverUri}?${Date.now()}`;
    try {
      const cleanCover = sourceNovel.cover.split(/[?#]/, 1)[0];
      if (!/^https?:/i.test(cleanCover)) {
        await NativeFile.copyFile(
          decodeFileUriPath(cleanCover),
          novelCoverPath,
        );
        nextCover = novelCoverUri;
      }
    } catch {
      // Keep existing cover if updating cached cover fails
    }
  }

  await dbManager.write(async tx => {
    await tx
      .update(novelSchema)
      .set({
        name: sourceNovel.name,
        cover: nextCover,
        summary: sourceNovel.summary || null,
        author: sourceNovel.author || null,
        artist: sourceNovel.artist || null,
        genres: sourceNovel.genres || null,
        status: sourceNovel.status || null,
        isLocal: true,
      })
      .where(eq(novelSchema.id, novelId))
      .run();
  });

  if (sourceNovel.chapters?.length) {
    await insertChapters(novelId, sourceNovel.chapters);
    const validPaths = new Set(sourceNovel.chapters.map(ch => ch.path));
    await dbManager.write(async tx => {
      const storedChapters = await tx
        .select({ id: chapterSchema.id, path: chapterSchema.path })
        .from(chapterSchema)
        .where(eq(chapterSchema.novelId, novelId))
        .all();
      const removedIds = storedChapters
        .filter(ch => !validPaths.has(ch.path))
        .map(ch => ch.id);
      for (let i = 0; i < removedIds.length; i += 500) {
        const chunk = removedIds.slice(i, i + 500);
        await tx
          .delete(chapterSchema)
          .where(inArray(chapterSchema.id, chunk))
          .run();
      }
    });
  }
};

export const updateNovelInfo = async (info: NovelInfo) => {
  await dbManager.write(async tx => {
    await tx
      .update(novelSchema)
      .set({
        name: info.name,
        cover: info.cover || '',
        path: info.path,
        summary: info.summary || '',
        author: info.author || '',
        artist: info.artist || '',
        genres: info.genres || '',
        status: info.status || '',
        isLocal: info.isLocal || isLocalPlugin(info.pluginId),
      })
      .where(eq(novelSchema.id, info.id))
      .run();
  });
};

/**
 * Handles picking and saving a custom novel cover.
 */
export const pickCustomNovelCover = async (novel: NovelInfo) => {
  const image = await DocumentPicker.getDocumentAsync({ type: 'image/*' });
  if (image.assets && image.assets[0]) {
    const novelDir = NOVEL_STORAGE + '/' + novel.pluginId + '/' + novel.id;
    let novelCoverUri = toSafeFileUri(novelDir + '/cover.png');
    if (!(await NativeFile.exists(novelDir))) {
      await NativeFile.mkdir(novelDir);
    }
    await NativeFile.copyFile(image.assets[0].uri, novelCoverUri);
    novelCoverUri += '?' + Date.now();
    await dbManager.write(async tx => {
      await tx
        .update(novelSchema)
        .set({ cover: novelCoverUri })
        .where(eq(novelSchema.id, novel.id))
        .run();
    });
    return novelCoverUri;
  }
};

export const updateNovelCategoryById = async (
  novelId: number,
  categoryIds: number[],
) => {
  await dbManager.write(async tx => {
    for (const categoryId of categoryIds) {
      await tx
        .insert(novelCategorySchema)
        .values({ novelId, categoryId })
        .onConflictDoNothing()
        .run();
    }
  });
};

/**
 * Updates categories for multiple novels.
 */
export const updateNovelCategories = async (
  novelIds: number[],
  categoryIds: number[],
): Promise<void> => {
  if (!novelIds.length) return;

  await dbManager.write(async tx => {
    await tx
      .update(novelSchema)
      .set({ inLibrary: true })
      .where(inArray(novelSchema.id, novelIds))
      .run();

    // Delete existing categories (keeping local category if present)
    await tx
      .delete(novelCategorySchema)
      .where(
        and(
          inArray(novelCategorySchema.novelId, novelIds),
          ne(novelCategorySchema.categoryId, BUILT_IN_CATEGORY_IDS.local),
        ),
      )
      .run();

    if (categoryIds.length) {
      for (const novelId of novelIds) {
        for (const categoryId of categoryIds) {
          await tx
            .insert(novelCategorySchema)
            .values({ novelId, categoryId })
            .onConflictDoNothing()
            .run();
        }
      }
    } else {
      // If no category is selected, use the preferred category and fall back
      // to the app's built-in default.
      const defaultCategory = await getCategoryForNewNovel(tx);

      if (defaultCategory) {
        for (const novelId of novelIds) {
          // Check if it already has some category (e.g. local)
          const hasCategory = await tx
            .select({ count: sql<number>`count(*)` })
            .from(novelCategorySchema)
            .where(eq(novelCategorySchema.novelId, novelId))
            .get();

          if (!hasCategory || hasCategory.count === 0) {
            await tx
              .insert(novelCategorySchema)
              .values({
                novelId: novelId,
                categoryId: defaultCategory.id,
              })
              .run();
          }
        }
      }
    }
  });
};

type RestoreColumns = { keys: string[]; columns: SQLiteColumn[] };

const getRestoreColumns = (table: SQLiteTable): RestoreColumns => {
  const entries = Object.entries(getColumns(table)).filter(
    ([key]) => key !== 'id',
  );
  // toDriverValue only reproduces Drizzle's handling of literal defaults.
  for (const [key, column] of entries) {
    if (column.defaultFn || column.onUpdateFn || is(column.default, SQL)) {
      throw new Error(
        `Restore cannot encode column "${key}": only literal defaults are supported`,
      );
    }
  }
  return {
    keys: entries.map(([key]) => key),
    columns: entries.map(([, column]) => column),
  };
};

const novelRestoreColumns = getRestoreColumns(novelSchema);
const chapterRestoreColumns = getRestoreColumns(chapterSchema);
const chapterNovelIdIndex = chapterRestoreColumns.keys.indexOf('novelId');
const chapterIsDownloadedIndex =
  chapterRestoreColumns.keys.indexOf('isDownloaded');
const chapterUnreadIndex = chapterRestoreColumns.keys.indexOf('unread');
const chapterUpdatedTimeIndex =
  chapterRestoreColumns.keys.indexOf('updatedTime');

const quoteColumns = ({ columns }: RestoreColumns) =>
  columns.map(column => `"${column.name}"`).join(', ');

const rowPlaceholders = (columnCount: number) =>
  `(${new Array(columnCount).fill('?').join(', ')})`;

// Encodes a backup value the way Drizzle's insert builder does: a missing
// value falls back to the column default (else NULL) and booleans become 0/1.
const toDriverValue = (column: SQLiteColumn, value: unknown): Scalar => {
  const resolved = value === undefined ? (column.default ?? null) : value;
  return resolved === null
    ? null
    : (column.mapToDriverValue(resolved) as Scalar);
};

const NOVEL_UPSERT_PREFIX = `INSERT INTO Novel (${quoteColumns(
  novelRestoreColumns,
)}) VALUES ${rowPlaceholders(
  novelRestoreColumns.keys.length,
)} ON CONFLICT ("path", "pluginId") DO UPDATE SET `;

const CHAPTER_INSERT_BATCH_SIZE = 100;
const chapterInsertPrefix = `INSERT INTO Chapter (${quoteColumns(
  chapterRestoreColumns,
)}) VALUES `;
const chapterInsertSql = (rowCount: number) =>
  chapterInsertPrefix +
  new Array(rowCount)
    .fill(rowPlaceholders(chapterRestoreColumns.keys.length))
    .join(', ');
const fullChapterBatchSql = chapterInsertSql(CHAPTER_INSERT_BATCH_SIZE);

// The chapter insert trigger rewrites the novel row once per inserted chapter.
// It is suspended during restore, and these statements apply what it would
// have left behind after a novel's chapters were inserted in id order.
const NOVEL_STATS_AFTER_INSERT =
  'UPDATE Novel SET totalChapters = totalChapters + ?, chaptersDownloaded = chaptersDownloaded + ?, chaptersUnread = chaptersUnread + ?';
// The trigger keeps the first chapter that carries the latest valid date; a
// value without a valid date can only be taken while lastUpdatedAt is NULL,
// and then it blocks every later comparison.
const NOVEL_STATS_AFTER_INSERT_WITH_DATES = `${NOVEL_STATS_AFTER_INSERT},
  lastUpdatedAt = CASE
    WHEN lastUpdatedAt IS NOT NULL AND julianday(lastUpdatedAt) IS NULL
      THEN lastUpdatedAt
    WHEN lastUpdatedAt IS NOT NULL THEN COALESCE(
      (SELECT updatedTime FROM Chapter
        WHERE novelId = Novel.id AND updatedTime IS NOT NULL
          AND julianday(updatedTime) > julianday(Novel.lastUpdatedAt)
        ORDER BY julianday(updatedTime) DESC, id ASC LIMIT 1),
      lastUpdatedAt)
    ELSE (
      SELECT CASE
        WHEN julianday(firstDated.updatedTime) IS NULL
          THEN firstDated.updatedTime
        ELSE (SELECT updatedTime FROM Chapter
          WHERE novelId = Novel.id AND id >= firstDated.id
            AND julianday(updatedTime) IS NOT NULL
          ORDER BY julianday(updatedTime) DESC, id ASC LIMIT 1)
      END
      FROM (SELECT id, updatedTime FROM Chapter
        WHERE novelId = Novel.id AND updatedTime IS NOT NULL
        ORDER BY id ASC LIMIT 1) AS firstDated)
  END`;

const restoreNovelAndChapters = async (
  tx: Transaction,
  backupNovel: BackupNovel,
  withChapterMappings: boolean,
): Promise<RestoredNovelMapping> => {
  const { chapters, id: backupNovelId, ...novel } = backupNovel;
  const novelValues: Record<string, unknown> = {
    ...novel,
    totalChapters: 0,
    chaptersDownloaded: 0,
    chaptersUnread: 0,
  };

  // Match novels by their stable source identity, not the database-local ID.
  // Like Drizzle's onConflictDoUpdate, only keys present in the backup are
  // overwritten on conflict.
  const updatedColumns = novelRestoreColumns.columns
    .filter((_, i) => novelValues[novelRestoreColumns.keys[i]] !== undefined)
    .map(column => `"${column.name}" = excluded."${column.name}"`)
    .join(', ');
  await tx.execute(
    NOVEL_UPSERT_PREFIX + updatedColumns,
    novelRestoreColumns.columns.map((column, i) =>
      toDriverValue(column, novelValues[novelRestoreColumns.keys[i]]),
    ),
  );
  const restoredNovel = (
    await tx.execute('SELECT id FROM Novel WHERE path = ? AND pluginId = ?', [
      toDriverValue(novelSchema.path, novel.path),
      toDriverValue(novelSchema.pluginId, novel.pluginId),
    ])
  ).rows[0] as { id: number };

  if (novel.cover?.startsWith(`file://${NOVEL_STORAGE}/`)) {
    const cacheSuffix = novel.cover.match(/[?#].*$/)?.[0] ?? '';
    await tx.execute('UPDATE Novel SET cover = ? WHERE id = ?', [
      `file://${NOVEL_STORAGE}/${novel.pluginId}/${restoredNovel.id}/cover.png${cacheSuffix}`,
      restoredNovel.id,
    ]);
  }

  const { rowsAffected } = await tx.execute(
    'DELETE FROM Chapter WHERE novelId = ?',
    [restoredNovel.id],
  );
  if (rowsAffected > 0) {
    // The chapter delete trigger is suspended during restore; this is the
    // state it leaves behind once a novel has no chapters.
    await tx.execute(
      'UPDATE Novel SET chaptersDownloaded = 0, chaptersUnread = 0, totalChapters = 0, lastReadAt = NULL, lastUpdatedAt = NULL WHERE id = ?',
      [restoredNovel.id],
    );
  }

  const { keys, columns } = chapterRestoreColumns;
  let downloadedCount = 0;
  let unreadCount = 0;
  let hasUpdatedTime = false;
  // SQLite runs each insert on its own thread, so the next statement's
  // parameters are built while the previous one executes. Statements run in
  // the order they are issued; a failure is rethrown once both have settled,
  // which keeps the caller's savepoint rollback behind every statement.
  let insertError: unknown;
  let hasInsertError = false;
  let previousInsert: Promise<void> | undefined;
  for (let i = 0; i < chapters.length; i += CHAPTER_INSERT_BATCH_SIZE) {
    const batch = chapters.slice(i, i + CHAPTER_INSERT_BATCH_SIZE);
    const params: Scalar[] = [];
    for (const chapter of batch) {
      const values = chapter as unknown as Record<string, unknown>;
      for (let c = 0; c < keys.length; c++) {
        if (c === chapterNovelIdIndex) {
          params.push(restoredNovel.id);
          continue;
        }
        const value = toDriverValue(columns[c], values[keys[c]]);
        if (c === chapterIsDownloadedIndex) {
          if (value === 1) downloadedCount++;
        } else if (c === chapterUnreadIndex) {
          if (value === 1) unreadCount++;
        } else if (c === chapterUpdatedTimeIndex) {
          if (value !== null) hasUpdatedTime = true;
        }
        params.push(value);
      }
    }
    const insert = tx
      .execute(
        batch.length === CHAPTER_INSERT_BATCH_SIZE
          ? fullChapterBatchSql
          : chapterInsertSql(batch.length),
        params,
      )
      .then(
        () => {},
        error => {
          if (!hasInsertError) {
            hasInsertError = true;
            insertError = error;
          }
        },
      );
    await previousInsert;
    previousInsert = insert;
    if (hasInsertError) {
      break;
    }
  }
  await previousInsert;
  if (hasInsertError) {
    throw insertError;
  }

  if (chapters.length > 0) {
    await tx.execute(
      (hasUpdatedTime
        ? NOVEL_STATS_AFTER_INSERT_WITH_DATES
        : NOVEL_STATS_AFTER_INSERT) + ' WHERE id = ?',
      [chapters.length, downloadedCount, unreadCount, restoredNovel.id],
    );
  }

  const chapterMappings: RestoredNovelMapping['chapters'] = [];
  if (withChapterMappings && chapters.length > 0) {
    const restoredChapters = (
      await tx.execute('SELECT id, path FROM Chapter WHERE novelId = ?', [
        restoredNovel.id,
      ])
    ).rows as { id: number; path: string }[];
    const restoredIdsByPath = new Map(
      restoredChapters.map(chapter => [chapter.path, chapter.id]),
    );
    for (const chapter of chapters) {
      const restoredChapterId = restoredIdsByPath.get(chapter.path);
      if (restoredChapterId !== undefined) {
        chapterMappings.push({
          backupChapterId: chapter.id,
          restoredChapterId,
        });
      }
    }
  }

  return {
    pluginId: novel.pluginId,
    backupNovelId,
    restoredNovelId: restoredNovel.id,
    chapters: chapterMappings,
  };
};

export type RestoreNovelResult =
  | { mapping: RestoredNovelMapping; error?: undefined }
  | { mapping?: undefined; error: unknown };

/**
 * Restores novels and their chapters from backup objects in one transaction.
 * Each novel is isolated in a savepoint, so a failing novel is rolled back
 * without affecting the others. Results are returned in input order.
 *
 * Chapter id mappings are only needed to move downloaded chapter files, and
 * reading them back costs one row per chapter; pass `withChapterMappings:
 * false` to leave `mapping.chapters` empty.
 */
export const _restoreNovelsAndChapters = async (
  backupNovels: BackupNovel[],
  { withChapterMappings = true }: { withChapterMappings?: boolean } = {},
): Promise<RestoreNovelResult[]> => {
  if (!backupNovels.length) return [];

  try {
    return await writeRestoreBatch(backupNovels, withChapterMappings);
  } catch (error) {
    // A rollback normally brings the suspended trigger back with it. If the
    // transaction was instead ended from outside (a statement issued on the
    // connection outside the write queue), the DROP may have been committed.
    await dbManager
      .write(async tx => {
        await tx.run(sql.raw(createNovelTriggerQueryDelete));
        await tx.run(sql.raw(createNovelTriggerQueryInsert));
      })
      .catch(() => {});
    throw error;
  }
};

const writeRestoreBatch = (
  backupNovels: BackupNovel[],
  withChapterMappings: boolean,
): Promise<RestoreNovelResult[]> =>
  dbManager.writeRaw(async tx => {
    // The delete trigger recounts a novel's chapters once per deleted row,
    // which is quadratic when a restore replaces a large chapter list, and
    // the insert trigger rewrites the novel row once per inserted chapter.
    await tx.execute('DROP TRIGGER IF EXISTS update_novel_stats_on_delete');
    await tx.execute('DROP TRIGGER IF EXISTS update_novel_stats');
    const results: RestoreNovelResult[] = [];
    for (const backupNovel of backupNovels) {
      await tx.execute('SAVEPOINT restore_novel');
      try {
        const mapping = await restoreNovelAndChapters(
          tx,
          backupNovel,
          withChapterMappings,
        );
        await tx.execute('RELEASE restore_novel');
        results.push({ mapping });
      } catch (error) {
        await tx.execute('ROLLBACK TO restore_novel');
        await tx.execute('RELEASE restore_novel');
        results.push({ error });
      }
    }
    await tx.execute(createNovelTriggerQueryDelete);
    await tx.execute(createNovelTriggerQueryInsert);
    return results;
  });
