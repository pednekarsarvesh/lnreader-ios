import React, {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import {
  FlatList,
  type ListRenderItemInfo,
  Pressable,
  RefreshControl,
  type StyleProp,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import Animated from 'react-native-reanimated';
import { ActivityIndicator, IconButton } from 'react-native-paper';
import MaterialCommunityIcons from '@react-native-vector-icons/material-design-icons';
import {
  type ChapterRow,
  type ChapterRowFormat,
  getJsChapterListStore,
  type HighlightedVisibilityChangeEvent,
} from '@modules/nitro-chapter-list';
import type { ThemeColors } from '@theme/types';

type ChapterListSnapshot = ReturnType<
  NonNullable<ReturnType<typeof getJsChapterListStore>>['getSnapshot']
>;

type ChapterViewToken = {
  item: ChapterRow | undefined;
  key: string;
  index?: number | null;
  isViewable: boolean;
};

export interface NativeChapterListRef {
  scrollToIndex: (params: {
    index: number;
    animated?: boolean;
    viewPosition?: number;
  }) => void;
  scrollToOffset: (params: { offset: number; animated?: boolean }) => void;
  scrollToEnd: (params?: { animated?: boolean }) => void;
}

export type HighlightedVisibility = HighlightedVisibilityChangeEvent['state'];

interface NativeChapterListProps {
  ref?: React.Ref<NativeChapterListRef>;
  storeId: string;
  theme: ThemeColors;
  rowFormat: ChapterRowFormat;
  variant?: 'novel' | 'drawer';
  header?: React.ReactNode;
  initialPosition?: number;
  isLocal?: boolean;
  refreshing?: boolean;
  refreshOffset?: number;
  contentPaddingTop?: number;
  contentPaddingBottom: number;
  fastScrollEnabled?: boolean;
  fastScrollTopInset: number;
  fastScrollBottomInset: number;
  batchSize: number;
  scrollEventMaxOffset?: number;
  scrollEventThresholds?: number[];
  onScroll?: unknown;
  onRefresh?: () => void;
  onChapterPress: (id: number, position: number) => void;
  onChapterLongPress?: (id: number, position: number) => void;
  onDownloadPress?: (id: number, position: number) => void;
  onDeletePress?: (id: number, position: number) => void;
  onRequestRange: (start: number, end: number) => void;
  onHighlightedVisibilityChange?: (state: HighlightedVisibility) => void;
  style?: StyleProp<ViewStyle>;
}

const EMPTY_SNAPSHOT: ChapterListSnapshot = {
  totalCount: 0,
  rows: [],
  rowIndexById: new Map(),
  selectedIds: new Set(),
  downloadingIds: new Set(),
  highlightedId: undefined,
};

const NOOP_UNSUBSCRIBE = () => () => {};
const AnimatedFlatList = Animated.createAnimatedComponent(
  FlatList<ChapterRow | undefined>,
);

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const pad2 = (value: number) => String(value).padStart(2, '0');

const formatDateValue = (epochMs: number, format: ChapterRowFormat): string => {
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) return '';

  if (format.relativeDates) {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const targetStart = new Date(date);
    targetStart.setHours(0, 0, 0, 0);
    const diffDays = Math.round(
      (targetStart.getTime() - todayStart.getTime()) / MS_PER_DAY,
    );
    if (diffDays === 0) return format.sameDay;
    if (diffDays === -1) return format.lastDay;
    if (diffDays === 1) return format.nextDay;
    if (diffDays < 0 && diffDays >= -6) {
      return format.lastWeek[date.getDay()] ?? '';
    }
    if (diffDays > 0 && diffDays <= 6) {
      return format.nextWeek[date.getDay()] ?? '';
    }
  }

  if (format.dateFormat === 'default') {
    try {
      return date.toLocaleDateString(format.locale || undefined);
    } catch {
      return date.toLocaleDateString();
    }
  }

  const year = String(date.getFullYear());
  const month = date.getMonth();
  return format.dateFormat
    .replace(/YYYY/g, year)
    .replace(/YY/g, year.slice(-2))
    .replace(/MMM/g, format.monthsShort[month] ?? pad2(month + 1))
    .replace(/MM/g, pad2(month + 1))
    .replace(/DD/g, pad2(date.getDate()));
};

const formatRowTitle = (row: ChapterRow, format: ChapterRowFormat) => {
  if (format.showChapterTitles && row.name) {
    return row.name;
  }
  if (row.numberText) {
    return format.chapterTitleTemplate.replace('%{num}', row.numberText);
  }
  return row.name;
};

const formatRowSubtitle = (
  row: ChapterRow,
  format: ChapterRowFormat,
  isDrawer: boolean,
) => {
  const parts: string[] = [];
  if (row.releaseTime !== undefined) {
    const formatted = formatDateValue(row.releaseTime, format);
    if (formatted) parts.push(formatted);
  } else if (row.releaseText) {
    parts.push(row.releaseText);
  }
  if (!isDrawer) {
    if (row.scanlator) {
      parts.push(row.scanlator);
    }
    if (row.unread && row.progress > 0) {
      parts.push(
        format.progressTemplate.replace(
          '%{progress}',
          String(Math.round(row.progress)),
        ),
      );
    }
  }
  return parts.join(' • ');
};

interface RowItemProps {
  row: ChapterRow | undefined;
  position: number;
  theme: ThemeColors;
  rowFormat: ChapterRowFormat;
  isDrawer: boolean;
  isLocal: boolean;
  isSelected: boolean;
  isDownloading: boolean;
  isHighlighted: boolean;
  downloadA11yLabel: string;
  deleteA11yLabel: string;
  onChapterPress: (id: number, position: number) => void;
  onChapterLongPress?: (id: number, position: number) => void;
  onDownloadPress?: (id: number, position: number) => void;
  onDeletePress?: (id: number, position: number) => void;
}

const ChapterListRow = memo(
  ({
    row,
    position,
    theme,
    rowFormat,
    isDrawer,
    isLocal,
    isSelected,
    isDownloading,
    isHighlighted,
    downloadA11yLabel,
    deleteA11yLabel,
    onChapterPress,
    onChapterLongPress,
    onDownloadPress,
    onDeletePress,
  }: RowItemProps) => {
    if (!row) {
      return <View style={styles.placeholderRow} />;
    }

    const title = formatRowTitle(row, rowFormat);
    const subtitle = formatRowSubtitle(row, rowFormat, isDrawer);
    const titleColor = isHighlighted
      ? theme.onSecondaryContainer
      : row.unread
        ? theme.onSurface
        : theme.outline;
    const subtitleColor = isHighlighted
      ? theme.onSecondaryContainer
      : row.unread
        ? theme.onSurfaceVariant
        : theme.outline;

    return (
      <Pressable
        onPress={() => onChapterPress(row.id, position)}
        onLongPress={
          onChapterLongPress
            ? () => onChapterLongPress(row.id, position)
            : undefined
        }
        style={({ pressed }) => [
          styles.row,
          isDrawer && styles.drawerRow,
          isSelected && {
            backgroundColor: theme.rippleColor ?? theme.outlineVariant,
          },
          isHighlighted && { backgroundColor: theme.secondaryContainer },
          pressed && {
            backgroundColor: theme.rippleColor ?? theme.outlineVariant,
          },
        ]}
      >
        <View style={styles.rowTextContainer}>
          <View style={styles.titleRow}>
            {!isDrawer && row.bookmarked ? (
              <MaterialCommunityIcons
                name="bookmark"
                size={16}
                color={theme.primary}
                style={styles.bookmarkIcon}
              />
            ) : null}
            <Text
              numberOfLines={1}
              style={[
                styles.title,
                isDrawer && styles.drawerTitle,
                { color: titleColor },
              ]}
            >
              {title}
            </Text>
          </View>
          {subtitle ? (
            <Text
              numberOfLines={1}
              style={[styles.subtitle, { color: subtitleColor }]}
            >
              {subtitle}
            </Text>
          ) : null}
        </View>
        {!isDrawer && !isLocal ? (
          isDownloading ? (
            <View style={styles.actionSlot}>
              <ActivityIndicator size={20} color={theme.primary} />
            </View>
          ) : row.downloaded ? (
            <IconButton
              accessibilityLabel={deleteA11yLabel}
              icon="check-circle"
              iconColor={theme.onSurfaceVariant}
              size={22}
              onPress={() => onDeletePress?.(row.id, position)}
            />
          ) : (
            <IconButton
              accessibilityLabel={downloadA11yLabel}
              icon="arrow-down-circle-outline"
              iconColor={theme.onSurfaceVariant}
              size={22}
              onPress={() => onDownloadPress?.(row.id, position)}
            />
          )
        ) : null}
      </Pressable>
    );
  },
);

const NativeChapterList = ({
  ref,
  storeId,
  theme,
  rowFormat,
  variant = 'novel',
  header,
  initialPosition,
  isLocal = false,
  refreshing = false,
  refreshOffset = 0,
  contentPaddingTop = 0,
  contentPaddingBottom,
  batchSize,
  onScroll,
  onRefresh,
  onChapterPress,
  onChapterLongPress,
  onDownloadPress,
  onDeletePress,
  onRequestRange,
  onHighlightedVisibilityChange,
  style,
}: NativeChapterListProps) => {
  const store = getJsChapterListStore(storeId);
  const snapshot = useSyncExternalStore(
    store ? store.subscribe : NOOP_UNSUBSCRIBE,
    store ? store.getSnapshot : () => EMPTY_SNAPSHOT,
  );

  const flatListRef = useRef<FlatList<ChapterRow | undefined>>(null);
  const didInitialScroll = useRef(false);
  const lastRequestedBatchEnd = useRef(0);
  const lastVisibilityRef = useRef<HighlightedVisibility | null>(null);
  const isDrawer = variant === 'drawer';

  useEffect(() => {
    lastRequestedBatchEnd.current = 0;
  }, [storeId]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToIndex: ({ index, animated = true, viewPosition = 0 }) => {
        if (snapshot.rows.length === 0) return;
        const clamped = Math.max(0, Math.min(index, snapshot.rows.length - 1));
        flatListRef.current?.scrollToIndex({
          index: clamped,
          animated,
          viewPosition,
        });
      },
      scrollToOffset: ({ offset, animated = true }) => {
        flatListRef.current?.scrollToOffset({ offset, animated });
      },
      scrollToEnd: ({ animated = true } = {}) => {
        flatListRef.current?.scrollToEnd({ animated });
      },
    }),
    [snapshot.rows.length],
  );

  useEffect(() => {
    if (
      !didInitialScroll.current &&
      initialPosition !== undefined &&
      initialPosition >= 0 &&
      snapshot.rows.length > initialPosition
    ) {
      didInitialScroll.current = true;
      requestAnimationFrame(() => {
        flatListRef.current?.scrollToIndex({
          index: initialPosition,
          animated: false,
          viewPosition: 0,
        });
      });
    }
  }, [initialPosition, snapshot.rows.length]);

  const highlightedIndex =
    snapshot.highlightedId !== undefined
      ? snapshot.rowIndexById.get(snapshot.highlightedId)
      : undefined;

  const handleViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ChapterViewToken[] }) => {
      if (!viewableItems.length) return;
      let maxVisible = 0;
      let minVisible = Number.MAX_SAFE_INTEGER;
      let hasUndefined = false;
      for (const token of viewableItems) {
        if (typeof token.index === 'number') {
          maxVisible = Math.max(maxVisible, token.index);
          minVisible = Math.min(minVisible, token.index);
          if (!token.item) {
            hasUndefined = true;
          }
        }
      }

      if (hasUndefined || maxVisible + 20 >= snapshot.rows.length) {
        const nextEnd = Math.min(
          snapshot.totalCount,
          Math.max(maxVisible + batchSize, batchSize),
        );
        if (nextEnd > lastRequestedBatchEnd.current) {
          lastRequestedBatchEnd.current = nextEnd;
          onRequestRange(Math.max(0, minVisible), nextEnd);
        }
      }

      if (
        isDrawer &&
        onHighlightedVisibilityChange &&
        highlightedIndex !== undefined &&
        minVisible <= maxVisible
      ) {
        const nextState: HighlightedVisibility =
          highlightedIndex < minVisible
            ? 'above'
            : highlightedIndex > maxVisible
              ? 'below'
              : 'visible';
        if (lastVisibilityRef.current !== nextState) {
          lastVisibilityRef.current = nextState;
          onHighlightedVisibilityChange(nextState);
        }
      }
    },
    [
      batchSize,
      highlightedIndex,
      isDrawer,
      onHighlightedVisibilityChange,
      onRequestRange,
      snapshot.rows.length,
      snapshot.totalCount,
    ],
  );

  const viewabilityConfig = useMemo(
    () => ({ itemVisiblePercentThreshold: 10 }),
    [],
  );

  const renderItem = useCallback(
    ({ item, index }: ListRenderItemInfo<ChapterRow | undefined>) => (
      <ChapterListRow
        row={item}
        position={index}
        theme={theme}
        rowFormat={rowFormat}
        isDrawer={isDrawer}
        isLocal={isLocal}
        isSelected={item ? snapshot.selectedIds.has(item.id) : false}
        isDownloading={item ? snapshot.downloadingIds.has(item.id) : false}
        isHighlighted={
          isDrawer &&
          item !== undefined &&
          snapshot.highlightedId !== undefined &&
          item.id === snapshot.highlightedId
        }
        downloadA11yLabel="Download chapter"
        deleteA11yLabel="Delete chapter"
        onChapterPress={onChapterPress}
        onChapterLongPress={onChapterLongPress}
        onDownloadPress={onDownloadPress}
        onDeletePress={onDeletePress}
      />
    ),
    [
      isDrawer,
      isLocal,
      onChapterLongPress,
      onChapterPress,
      onDeletePress,
      onDownloadPress,
      rowFormat,
      snapshot.downloadingIds,
      snapshot.highlightedId,
      snapshot.selectedIds,
      theme,
    ],
  );

  const contentContainerStyle = useMemo(
    () => ({
      paddingTop: contentPaddingTop,
      paddingBottom: contentPaddingBottom,
    }),
    [contentPaddingBottom, contentPaddingTop],
  );

  return (
    <AnimatedFlatList
      ref={flatListRef}
      style={[styles.list, style]}
      data={snapshot.rows}
      keyExtractor={(item, index) =>
        item ? String(item.id) : `empty-${index}`
      }
      renderItem={renderItem}
      ListHeaderComponent={header ? <>{header}</> : undefined}
      contentContainerStyle={contentContainerStyle}
      onScroll={onScroll as never}
      scrollEventThrottle={16}
      initialNumToRender={24}
      maxToRenderPerBatch={24}
      windowSize={11}
      onViewableItemsChanged={handleViewableItemsChanged}
      viewabilityConfig={viewabilityConfig}
      onScrollToIndexFailed={({ index }) => {
        flatListRef.current?.scrollToOffset({
          offset: Math.max(0, index * 64),
          animated: false,
        });
      }}
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            progressViewOffset={refreshOffset}
            tintColor={theme.primary}
            colors={[theme.primary]}
          />
        ) : undefined
      }
    />
  );
};

export default NativeChapterList;

const styles = StyleSheet.create({
  actionSlot: {
    alignItems: 'center',
    height: 40,
    justifyContent: 'center',
    width: 48,
  },
  bookmarkIcon: {
    marginEnd: 4,
  },
  drawerRow: {
    paddingVertical: 10,
  },
  drawerTitle: {
    fontSize: 14,
  },
  list: {
    flex: 1,
  },
  placeholderRow: {
    height: 60,
  },
  row: {
    alignItems: 'center',
    flexDirection: 'row',
    minHeight: 60,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  rowTextContainer: {
    flex: 1,
    justifyContent: 'center',
  },
  subtitle: {
    fontSize: 12,
    marginTop: 4,
  },
  title: {
    flexShrink: 1,
    fontSize: 15,
    lineHeight: 20,
  },
  titleRow: {
    alignItems: 'center',
    flexDirection: 'row',
  },
});
