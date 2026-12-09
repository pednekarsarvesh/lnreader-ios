import {
  createJsChapterListStore,
  createJsGroupedChapterListStore,
  getJsChapterListStore,
  getJsGroupedChapterListStore,
  type JsChapterListStore,
  type JsGroupedChapterListStore,
} from '../../../../modules/nitro-chapter-list/src/iosStores';

describe('nitro-chapter-list iOS pure-JS store fallbacks', () => {
  test('JsChapterListStore tracks rows, selection, download progress, and listeners', () => {
    const rawStore = createJsChapterListStore();
    const store = getJsChapterListStore(rawStore.id) as JsChapterListStore;
    expect(store).toBeDefined();

    const listener = jest.fn();
    const unsubscribe = store.subscribe(listener);

    store.reset(2);
    store.setRows(0, [
      {
        id: 101,
        name: 'Chapter 1',
        numberText: '1',
        releaseText: '',
        scanlator: '',
        progress: 0,
        unread: true,
        bookmarked: false,
        downloaded: false,
      },
      {
        id: 102,
        name: 'Chapter 2',
        numberText: '2',
        releaseText: '',
        scanlator: '',
        progress: 0,
        unread: true,
        bookmarked: false,
        downloaded: false,
      },
    ]);

    store.setSelected([101]);
    store.setDownloading([102]);
    store.setHighlighted(101);
    store.updateRows([
      {
        id: 101,
        name: 'Chapter 1',
        numberText: '1',
        releaseText: '',
        scanlator: '',
        progress: 75,
        unread: false,
        bookmarked: true,
        downloaded: true,
      },
    ]);

    const snapshot = store.getSnapshot();
    expect(snapshot.totalCount).toBe(2);
    expect(snapshot.rows[0]?.progress).toBe(75);
    expect(snapshot.rows[0]?.unread).toBe(false);
    expect(snapshot.rows[0]?.downloaded).toBe(true);
    expect(snapshot.selectedIds.has(101)).toBe(true);
    expect(snapshot.downloadingIds.has(102)).toBe(true);
    expect(snapshot.highlightedId).toBe(101);
    expect(listener).toHaveBeenCalled();

    unsubscribe();
    store.release();
    expect(getJsChapterListStore(rawStore.id)).toBeUndefined();
  });

  test('JsGroupedChapterListStore manages rows and subscribers cleanly', () => {
    const rawStore = createJsGroupedChapterListStore();
    const store = getJsGroupedChapterListStore(
      rawStore.id,
    ) as JsGroupedChapterListStore;
    expect(store).toBeDefined();

    const listener = jest.fn();
    const unsubscribe = store.subscribe(listener);

    store.setRows([
      {
        key: 'label-today',
        kind: 'label',
        title: 'Today',
      },
      {
        key: 'chapter-201',
        kind: 'chapter',
        title: 'Novel Ten — Chapter 1',
        unread: true,
        downloaded: false,
      },
    ]);

    const rows = store.getRows();
    expect(rows).toHaveLength(2);
    expect(rows[1]?.kind).toBe('chapter');
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.release();
    expect(getJsGroupedChapterListStore(rawStore.id)).toBeUndefined();
  });
});
