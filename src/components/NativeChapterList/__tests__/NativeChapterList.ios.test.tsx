import React from 'react';
import { FlatList } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import {
  createJsChapterListStore,
  getJsChapterListStore,
} from '../../../../modules/nitro-chapter-list/src/iosStores';
import type { ChapterInfo } from '@database/types';
import { getString } from '@i18n/translations';
import { buildChapterRowFormat } from '../chapterListSync';
import NativeChapterList from '../NativeChapterList.ios';
import {
  getChapterListStoreRevision,
  useChapterListStore,
} from '../useChapterListStore';

jest.mock('@modules/nitro-chapter-list', () => {
  const actual = jest.requireActual(
    '../../../../modules/nitro-chapter-list/src/iosStores',
  );
  return {
    ...actual,
    createChapterListStore: actual.createJsChapterListStore,
  };
});

jest.mock('react-native-reanimated', () => {
  const ReactModule = require('react');
  const { View: RNView } = require('react-native');
  return {
    __esModule: true,
    default: {
      createAnimatedComponent: (Component: React.ComponentType<any>) =>
        ReactModule.forwardRef((props: any, ref: any) =>
          ReactModule.createElement(
            Component,
            { ...props, ref },
            props.children,
          ),
        ),
      View: RNView,
    },
  };
});

const mockTheme = {
  primary: '#6750a4',
  onPrimary: '#ffffff',
  surface: '#ffffff',
  surface2: '#f3edf7',
  surfaceVariant: '#e7e0ec',
  onSurface: '#1d1b20',
  onSurfaceVariant: '#49454f',
  outline: '#79747e',
  secondary: '#625b71',
  onSecondary: '#ffffff',
} as any;

const rowFormat = buildChapterRowFormat({
  dateFormat: 'YYYY-MM-DD',
  relativeTimestamps: false,
  showChapterTitles: true,
});

const makeChapter = (id: number): ChapterInfo => ({
  id,
  novelId: 1,
  path: `/chapter/${id}`,
  name: `Chapter ${id}`,
  releaseTime: '',
  readTime: null,
  bookmark: false,
  unread: true,
  isDownloaded: false,
  updatedTime: null,
  chapterNumber: id,
  page: '1',
  progress: 0,
  timeSpent: 0,
});

const makeRow = (id: number) => ({
  id,
  name: `Chapter ${id}`,
  numberText: String(id),
  releaseText: '',
  scanlator: '',
  progress: 0,
  unread: true,
  bookmarked: false,
  downloaded: false,
});

const EMPTY_SET = new Set<number>();

describe('NativeChapterList.ios & useChapterListStore', () => {
  it('increments store revision on reset and clears it on unmount', () => {
    let capturedStoreId = '';

    const Harness = ({
      chapters,
      totalChapters,
      dataKey,
    }: {
      chapters: ChapterInfo[];
      totalChapters: number;
      dataKey: string;
    }) => {
      capturedStoreId = useChapterListStore({
        chapters,
        totalChapters,
        dataKey,
        selectedIds: EMPTY_SET,
        downloadingIds: EMPTY_SET,
      });
      return null;
    };

    const ch1 = makeChapter(1);
    const { rerender, unmount } = render(
      <Harness chapters={[ch1]} totalChapters={5} dataKey="novel-1-asc" />,
    );
    const storeId = capturedStoreId;
    expect(getChapterListStoreRevision(storeId)).toBe(1);

    // Appending a row should not trigger a reset
    rerender(
      <Harness
        chapters={[ch1, makeChapter(2)]}
        totalChapters={5}
        dataKey="novel-1-asc"
      />,
    );
    expect(getChapterListStoreRevision(storeId)).toBe(1);

    // Changing dataKey triggers reset and bumps revision
    rerender(
      <Harness chapters={[ch1]} totalChapters={5} dataKey="novel-1-desc" />,
    );
    expect(getChapterListStoreRevision(storeId)).toBe(2);

    unmount();
    expect(getChapterListStoreRevision(storeId)).toBe(0);
  });

  it('resets batch request tracking across store reset with the same totalCount and firstId', () => {
    const onRequestRange = jest.fn();
    let capturedStoreId = '';

    const Harness = ({
      chapters,
      dataKey,
    }: {
      chapters: ChapterInfo[];
      dataKey: string;
    }) => {
      const storeId = useChapterListStore({
        chapters,
        totalChapters: 3,
        dataKey,
        selectedIds: EMPTY_SET,
        downloadingIds: EMPTY_SET,
      });
      capturedStoreId = storeId;

      return (
        <NativeChapterList
          storeId={storeId}
          theme={mockTheme}
          rowFormat={rowFormat}
          contentPaddingBottom={0}
          fastScrollTopInset={0}
          fastScrollBottomInset={0}
          batchSize={1}
          onChapterPress={jest.fn()}
          onRequestRange={onRequestRange}
        />
      );
    };

    const ch1 = makeChapter(1);
    const { rerender } = render(
      <Harness chapters={[ch1]} dataKey="novel-1-filter-a" />,
    );

    const flatList = screen.UNSAFE_getByType(FlatList);
    act(() => {
      flatList.props.onViewableItemsChanged({
        viewableItems: [
          { item: makeRow(1), key: '1', index: 0, isViewable: true },
        ],
      });
    });

    expect(onRequestRange).toHaveBeenCalledTimes(1);
    expect(onRequestRange).toHaveBeenLastCalledWith(0, 1);

    // Reset with same totalCount (3) and same firstId (1) via new dataKey
    rerender(<Harness chapters={[ch1]} dataKey="novel-1-filter-b" />);
    expect(getChapterListStoreRevision(capturedStoreId)).toBe(2);

    act(() => {
      flatList.props.onViewableItemsChanged({
        viewableItems: [
          { item: makeRow(1), key: '1', index: 0, isViewable: true },
        ],
      });
    });

    expect(onRequestRange).toHaveBeenCalledTimes(2);
    expect(onRequestRange).toHaveBeenLastCalledWith(0, 1);
  });

  it('requests target batch and waits to perform initial scroll until row is populated', () => {
    const rafSpy = jest
      .spyOn(global, 'requestAnimationFrame')
      .mockImplementation(cb => {
        cb(0);
        return 1;
      });
    const cancelRafSpy = jest
      .spyOn(global, 'cancelAnimationFrame')
      .mockImplementation(() => {});
    const scrollToIndexSpy = jest
      .spyOn(FlatList.prototype, 'scrollToIndex')
      .mockImplementation(() => {});

    const store = createJsChapterListStore();
    const jsStore = getJsChapterListStore(store.id)!;
    jsStore.reset(20);
    jsStore.setRows(0, [makeRow(1), makeRow(2)]);

    const onRequestRange = jest.fn();

    try {
      render(
        <NativeChapterList
          storeId={store.id}
          theme={mockTheme}
          rowFormat={rowFormat}
          initialPosition={10}
          contentPaddingBottom={0}
          fastScrollTopInset={0}
          fastScrollBottomInset={0}
          batchSize={5}
          onChapterPress={jest.fn()}
          onRequestRange={onRequestRange}
        />,
      );

      expect(onRequestRange).toHaveBeenCalledWith(0, 15);
      expect(scrollToIndexSpy).not.toHaveBeenCalled();

      act(() => {
        jsStore.setRows(10, [makeRow(11)]);
      });

      expect(scrollToIndexSpy).toHaveBeenCalledWith({
        index: 10,
        animated: false,
        viewPosition: 0,
      });
    } finally {
      jsStore.release();
      scrollToIndexSpy.mockRestore();
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
    }
  });

  it('uses localized download and delete accessibility labels on chapter rows', () => {
    const store = createJsChapterListStore();
    const jsStore = getJsChapterListStore(store.id)!;
    jsStore.reset(2);
    jsStore.setRows(0, [makeRow(1), { ...makeRow(2), downloaded: true }]);

    const onDownloadPress = jest.fn();
    const onDeletePress = jest.fn();

    render(
      <NativeChapterList
        storeId={store.id}
        theme={mockTheme}
        rowFormat={rowFormat}
        contentPaddingBottom={0}
        fastScrollTopInset={0}
        fastScrollBottomInset={0}
        batchSize={10}
        onChapterPress={jest.fn()}
        onDownloadPress={onDownloadPress}
        onDeletePress={onDeletePress}
        onRequestRange={jest.fn()}
      />,
    );

    const downloadBtn = screen.getByLabelText(
      getString('novelScreen.chapterDownloadA11y'),
    );
    const deleteBtn = screen.getByLabelText(
      getString('novelScreen.chapterDeleteA11y'),
    );

    fireEvent.press(downloadBtn);
    fireEvent.press(deleteBtn);

    expect(onDownloadPress).toHaveBeenCalledWith(1, 0);
    expect(onDeletePress).toHaveBeenCalledWith(2, 1);

    jsStore.release();
  });
});
