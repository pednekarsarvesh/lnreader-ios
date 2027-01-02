import { useCallback, useState } from 'react';
import { NovelInfo } from '@database/types';
import { BackgroundTaskEnqueuer } from '@services/backgroundTasks';
import { updateNovel } from '@services/updates/LibraryUpdateQueries';
import { refreshInPlaceEpubNovel } from '@database/queries/NovelQueries';
import { LOCAL_FOLDER_EPUB_PLUGIN_ID } from '@plugins/constants';
import { LOCAL_PLUGIN_ID } from '@plugins/pluginManager';
import { getString } from '@i18n/translations';
import { showToast } from '@utils/showToast';
import { useLibraryActions } from '@components/Context/LibraryContext';

interface UseNovelRefreshOptions {
  novel: NovelInfo | undefined;
  downloadNewChapters: boolean;
  refreshNovelMetadata: boolean;
  enqueue: BackgroundTaskEnqueuer;
  reloadNovel: () => Promise<void>;
}

export const useNovelRefresh = ({
  novel,
  downloadNewChapters,
  refreshNovelMetadata,
  enqueue,
  reloadNovel,
}: UseNovelRefreshOptions) => {
  const [updating, setUpdating] = useState(false);
  const { refetchLibrary } = useLibraryActions();

  const refresh = useCallback(async () => {
    if (!novel || updating) {
      return;
    }

    if (novel.pluginId === LOCAL_PLUGIN_ID) {
      return;
    }

    setUpdating(true);
    try {
      if (novel.pluginId === LOCAL_FOLDER_EPUB_PLUGIN_ID) {
        await refreshInPlaceEpubNovel(novel.id, novel.path, novel.pluginId);
      } else {
        await updateNovel(novel.pluginId, novel.path, novel.id, {
          downloadNewChapters,
          refreshNovelMetadata,
          enqueue,
          manual: true,
        });
      }
      await Promise.all([
        reloadNovel(),
        novel.inLibrary ? refetchLibrary() : Promise.resolve(),
      ]);
      showToast(getString('novelScreen.updatedToast', { name: novel.name }));
    } catch (error) {
      showToast(
        `Failed updating: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      setUpdating(false);
    }
  }, [
    downloadNewChapters,
    enqueue,
    novel,
    refetchLibrary,
    refreshNovelMetadata,
    reloadNovel,
    updating,
  ]);

  return { updating, refresh };
};
