import type { ChapterListStore, ChapterRow } from './specs/ChapterListStore.nitro';
import type {
  GroupedChapterListStore,
  GroupedChapterRow,
} from './specs/GroupedChapterListStore.nitro';

export interface JsChapterListSnapshot {
  totalCount: number;
  rows: (ChapterRow | undefined)[];
  rowIndexById: Map<number, number>;
  selectedIds: ReadonlySet<number>;
  downloadingIds: ReadonlySet<number>;
  highlightedId?: number;
}

export class JsChapterListStore {
  readonly id: string;
  private listeners = new Set<() => void>();
  private snapshot: JsChapterListSnapshot = {
    totalCount: 0,
    rows: [],
    rowIndexById: new Map(),
    selectedIds: new Set(),
    downloadingIds: new Set(),
    highlightedId: undefined,
  };

  constructor(id: string) {
    this.id = id;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  private emit() {
    this.listeners.forEach(listener => listener());
  }

  reset(totalCount: number): void {
    const safeTotal = Math.max(0, totalCount);
    this.snapshot = {
      ...this.snapshot,
      totalCount: safeTotal,
      rows: new Array<ChapterRow | undefined>(safeTotal).fill(undefined),
      rowIndexById: new Map(),
    };
    this.emit();
  }

  setRows(start: number, rows: ChapterRow[]): void {
    if (!rows.length) return;
    const neededLength = Math.max(
      this.snapshot.rows.length,
      start + rows.length,
    );
    const nextRows =
      neededLength > this.snapshot.rows.length
        ? [
            ...this.snapshot.rows,
            ...new Array<ChapterRow | undefined>(
              neededLength - this.snapshot.rows.length,
            ).fill(undefined),
          ]
        : this.snapshot.rows.slice();
    const nextIndex = new Map(this.snapshot.rowIndexById);
    for (let i = 0; i < rows.length; i++) {
      const pos = start + i;
      const row = rows[i];
      nextRows[pos] = row;
      nextIndex.set(row.id, pos);
    }
    this.snapshot = {
      ...this.snapshot,
      totalCount: Math.max(this.snapshot.totalCount, nextRows.length),
      rows: nextRows,
      rowIndexById: nextIndex,
    };
    this.emit();
  }

  updateRows(rows: ChapterRow[]): void {
    if (!rows.length) return;
    const nextRows = this.snapshot.rows.slice();
    let changed = false;
    for (const row of rows) {
      const pos = this.snapshot.rowIndexById.get(row.id);
      if (pos !== undefined) {
        nextRows[pos] = row;
        changed = true;
      }
    }
    if (!changed) return;
    this.snapshot = {
      ...this.snapshot,
      rows: nextRows,
    };
    this.emit();
  }

  setSelected(ids: number[]): void {
    this.snapshot = {
      ...this.snapshot,
      selectedIds: new Set(ids),
    };
    this.emit();
  }

  setDownloading(ids: number[]): void {
    this.snapshot = {
      ...this.snapshot,
      downloadingIds: new Set(ids),
    };
    this.emit();
  }

  setHighlighted(id?: number): void {
    if (this.snapshot.highlightedId === id) return;
    this.snapshot = {
      ...this.snapshot,
      highlightedId: id,
    };
    this.emit();
  }

  release(): void {
    chapterStores.delete(this.id);
    this.listeners.clear();
  }
}

export class JsGroupedChapterListStore {
  readonly id: string;
  private listeners = new Set<() => void>();
  private rows: GroupedChapterRow[] = [];

  constructor(id: string) {
    this.id = id;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getRows = () => this.rows;

  setRows(rows: GroupedChapterRow[]): void {
    this.rows = rows;
    this.listeners.forEach(listener => listener());
  }

  release(): void {
    groupedStores.delete(this.id);
    this.listeners.clear();
  }
}

let nextStoreId = 0;
const chapterStores = new Map<string, JsChapterListStore>();
const groupedStores = new Map<string, JsGroupedChapterListStore>();

export const createJsChapterListStore = (): ChapterListStore => {
  nextStoreId += 1;
  const id = `ios-chapter-list-${nextStoreId}`;
  const store = new JsChapterListStore(id);
  chapterStores.set(id, store);
  return store as unknown as ChapterListStore;
};

export const getJsChapterListStore = (id: string) => chapterStores.get(id);

export const createJsGroupedChapterListStore = (): GroupedChapterListStore => {
  nextStoreId += 1;
  const id = `ios-grouped-chapter-list-${nextStoreId}`;
  const store = new JsGroupedChapterListStore(id);
  groupedStores.set(id, store);
  return store as unknown as GroupedChapterListStore;
};

export const getJsGroupedChapterListStore = (id: string) =>
  groupedStores.get(id);
