import {
  addInPlaceNovelToLibrary,
  getInPlaceNovelCanonicalPaths,
} from '@database/queries/NovelQueries';
import { getErrorMessage } from '@utils/error';
import {
  canonicalizeEpubUriForDedup,
  listFolderEpubEntries,
  listLinkedEpubFolders,
  openAndParseInPlaceEpub,
  pickAndLinkEpubFiles,
  pickAndLinkEpubFolder,
} from './inPlaceReader';

export interface InPlaceLinkResult {
  added: number;
  skipped: number;
  failed: number;
  cancelled: boolean;
  firstError?: string;
}

export interface InPlaceFolderLinkResult extends InPlaceLinkResult {
  folderName?: string;
}

export interface InPlaceSyncResult {
  added: number;
  skipped: number;
  failed: number;
}

export const hasLinkedEpubFolders = (): boolean =>
  listLinkedEpubFolders().length > 0;

export const linkInPlaceEpubFilesToLibrary = async (
  categoryId?: number,
): Promise<InPlaceLinkResult> => {
  const picked = await pickAndLinkEpubFiles();
  if (picked.length === 0) {
    return { added: 0, skipped: 0, failed: 0, cancelled: true };
  }

  let added = 0;
  let skipped = 0;
  let failed = 0;
  let firstError: string | undefined;

  for (const file of picked) {
    const targetUri = file.uri || file.path;
    try {
      const parsed = await openAndParseInPlaceEpub(targetUri);
      const result = await addInPlaceNovelToLibrary(parsed, categoryId);
      if (result.alreadyExists) {
        skipped++;
      } else {
        added++;
      }
    } catch (error) {
      failed++;
      if (!firstError) {
        firstError = getErrorMessage(error);
      }
    }
  }

  return {
    added,
    skipped,
    failed,
    cancelled: false,
    ...(firstError ? { firstError } : {}),
  };
};

export const linkInPlaceEpubFolderToLibrary = async (
  categoryId?: number,
): Promise<InPlaceFolderLinkResult> => {
  const folder = await pickAndLinkEpubFolder(categoryId);
  if (!folder) {
    return { added: 0, skipped: 0, failed: 0, cancelled: true };
  }

  const entries = await listFolderEpubEntries([folder]);
  let added = 0;
  let skipped = 0;
  let failed = 0;
  let firstError: string | undefined;

  for (const entry of entries) {
    const targetUri = entry.uri || entry.path;
    try {
      const parsed = await openAndParseInPlaceEpub(targetUri);
      const result = await addInPlaceNovelToLibrary(parsed, categoryId);
      if (result.alreadyExists) {
        skipped++;
      } else {
        added++;
      }
    } catch (error) {
      failed++;
      if (!firstError) {
        firstError = getErrorMessage(error);
      }
    }
  }

  return {
    added,
    skipped,
    failed,
    cancelled: false,
    folderName: folder.name,
    ...(firstError ? { firstError } : {}),
  };
};

export const syncLinkedEpubFoldersToLibrary =
  async (): Promise<InPlaceSyncResult> => {
    const folders = listLinkedEpubFolders();
    if (folders.length === 0) {
      return { added: 0, skipped: 0, failed: 0 };
    }

    const existingPaths = await getInPlaceNovelCanonicalPaths({
      includeRemoved: true,
    });
    let added = 0;
    let skipped = 0;
    let failed = 0;

    for (const folder of folders) {
      const entries = await listFolderEpubEntries([folder]);
      for (const entry of entries) {
        const targetUri = entry.uri || entry.path;
        const canonical = canonicalizeEpubUriForDedup(targetUri);
        if (existingPaths.has(targetUri) || existingPaths.has(canonical)) {
          skipped++;
          continue;
        }
        try {
          const parsed = await openAndParseInPlaceEpub(targetUri);
          const result = await addInPlaceNovelToLibrary(
            parsed,
            folder.targetCategoryId,
          );
          existingPaths.add(targetUri);
          existingPaths.add(canonical);
          if (result.alreadyExists) {
            skipped++;
          } else {
            added++;
          }
        } catch {
          failed++;
        }
      }
    }

    return { added, skipped, failed };
  };
