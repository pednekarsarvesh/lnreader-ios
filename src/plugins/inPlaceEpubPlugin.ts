import { defaultCover } from './helpers/constants';
import { LOCAL_FOLDER_EPUB_PLUGIN_ID } from './constants';
import type { Plugin } from './types';
import {
  loadInPlaceEpubChapter,
  openAndParseInPlaceEpub,
} from '@services/epub/inPlaceReader';

export const inPlaceEpubPlugin: Plugin = {
  id: LOCAL_FOLDER_EPUB_PLUGIN_ID,
  name: 'Files Folders (EPUB)',
  site: '',
  lang: 'Local',
  version: '1.0.0',
  url: '',
  iconUrl: defaultCover,
  imageRequestInit: {
    headers: {},
  },
  popularNovels: async () => [],
  parseNovel: openAndParseInPlaceEpub,
  parseChapter: loadInPlaceEpubChapter,
  searchNovels: async () => [],
};
