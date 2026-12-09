import { Platform } from 'react-native';
import { NitroModules } from 'react-native-nitro-modules';
import type { GroupedChapterListStore } from './specs/GroupedChapterListStore.nitro';
import type { ChapterListStore } from './specs/ChapterListStore.nitro';
// Re-exported under another name: RN's codegen Babel plugin reserves a
// `Commands` export for files that call codegenNativeCommands.
import ChapterListViewNativeComponent, {
  Commands as NativeCommands,
} from './fabric/ChapterListViewNativeComponent';
import {
  createJsChapterListStore,
  createJsGroupedChapterListStore,
  getJsChapterListStore,
  getJsGroupedChapterListStore,
} from './iosStores';

export const createChapterListStore = (): ChapterListStore =>
  Platform.OS === 'ios'
    ? createJsChapterListStore()
    : NitroModules.createHybridObject<ChapterListStore>('ChapterListStore');

export const ChapterListViewCommands = NativeCommands;
export { ChapterListViewNativeComponent };
export { getJsChapterListStore, getJsGroupedChapterListStore };
export type {
  ChapterIdEvent,
  ChapterListColors,
  ChapterRowFormat,
  ChapterListScrollEvent,
  HighlightedVisibilityChangeEvent,
  ChapterListStrings,
  NativeProps as ChapterListViewNativeProps,
  RequestRangeEvent,
} from './fabric/ChapterListViewNativeComponent';
export type {
  ChapterListStore,
  ChapterRow,
} from './specs/ChapterListStore.nitro';

export { default as GroupedChapterListViewNativeComponent } from './fabric/GroupedChapterListViewNativeComponent';
export type { GroupedRowEvent } from './fabric/GroupedChapterListViewNativeComponent';
export type { GroupedChapterRow } from './specs/GroupedChapterListStore.nitro';

export const createGroupedChapterListStore = (): GroupedChapterListStore =>
  Platform.OS === 'ios'
    ? createJsGroupedChapterListStore()
    : NitroModules.createHybridObject<GroupedChapterListStore>(
        'GroupedChapterListStore',
      );
