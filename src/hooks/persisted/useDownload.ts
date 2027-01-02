import { ChapterInfo, NovelInfo } from '@database/types';
import {
  LOCAL_FOLDER_EPUB_PLUGIN_ID,
  LOCAL_PLUGIN_ID,
} from '@plugins/pluginManager';
import { backgroundTasks } from '@services/backgroundTasks';
import { useDownloadIndex } from './useBackgroundTasks';

export const DOWNLOAD_QUEUE = 'DOWNLOAD';
export const CHAPTER_DOWNLOADING = 'CHAPTER_DOWNLOADING';

const isLocalNovel = (novel: NovelInfo): boolean =>
  Boolean(
    novel.isLocal ||
    novel.pluginId === LOCAL_PLUGIN_ID ||
    novel.pluginId === LOCAL_FOLDER_EPUB_PLUGIN_ID,
  );

export default function useDownload() {
  const { chapterIds: downloadingChapterIds, novelIds: downloadingNovelIds } =
    useDownloadIndex();

  const downloadChapter = (novel: NovelInfo, chapter: ChapterInfo) => {
    if (isLocalNovel(novel)) {
      return;
    }
    backgroundTasks.enqueue({
      name: 'DOWNLOAD_CHAPTER',
      data: {
        novelName: novel.name,
        novelId: novel.id,
        pluginId: novel.pluginId,
        chapters: [{ chapterId: chapter.id, chapterName: chapter.name }],
      },
    });
  };
  const downloadChapters = (
    novel: NovelInfo,
    chapters: Pick<ChapterInfo, 'id' | 'name'>[],
  ) => {
    if (isLocalNovel(novel)) {
      return;
    }
    backgroundTasks.enqueue({
      name: 'DOWNLOAD_CHAPTER',
      data: {
        novelName: novel.name,
        novelId: novel.id,
        pluginId: novel.pluginId,
        chapters: chapters.map(chapter => ({
          chapterId: chapter.id,
          chapterName: chapter.name,
        })),
      },
    });
  };
  const resumeDownload = () => backgroundTasks.resumeAll();

  const pauseDownload = () => backgroundTasks.pauseAll();

  const cancelDownload = () => backgroundTasks.cancelByType('DOWNLOAD_CHAPTER');

  return {
    downloadingChapterIds,
    downloadingNovelIds,
    resumeDownload,
    downloadChapter,
    downloadChapters,
    pauseDownload,
    cancelDownload,
    enqueueTasks: backgroundTasks.enqueue,
  };
}
