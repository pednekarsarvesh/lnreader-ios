import { type ReactNode, useCallback, useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ActivityIndicator, IconButton } from 'react-native-paper';
import MaterialCommunityIcons from '@react-native-vector-icons/material-design-icons';
import { type NavigationProp, useNavigation } from '@react-navigation/native';
import type { GroupedChapterRow } from '@modules/nitro-chapter-list';

import type { DownloadedChapter, NovelInfo } from '@database/types';
import useDownload from '@hooks/persisted/useDownload';
import { getString } from '@i18n/translations';
import type { RootStackParamList } from '@navigators/types';
import type { ThemeColors } from '@theme/types';
import { parseChapterNumber } from '@utils/parseChapterNumber';
import NovelCoverImage, {
  isMissingNovelCover,
} from '@components/NovelCoverImage';

export interface ChapterGroup {
  key: string;
  novel: NovelInfo;
  count: number;
  chapters?: readonly DownloadedChapter[];
}

export interface ChapterGroupSection {
  key: string;
  title?: string;
  groups: ChapterGroup[];
}

export const toggleChapterGroup = (
  expanded: ReadonlySet<string>,
  key: string,
): ReadonlySet<string> => {
  const next = new Set(expanded);
  if (!next.delete(key)) {
    next.add(key);
  }
  return next;
};

interface Props {
  sections: ChapterGroupSection[];
  expanded: ReadonlySet<string>;
  onToggleGroup: (key: string) => void;
  onDeleteChapter: (chapter: DownloadedChapter) => void;
  onRefresh?: () => void;
  theme: ThemeColors;
  countLabel: string;
  header?: ReactNode;
  empty?: ReactNode;
}

type RowAction =
  | { novel: NovelInfo; chapter: DownloadedChapter }
  | { novel: NovelInfo; groupKey: string };

const chapterKey = (id: number) => `chapter-${id}`;

const GroupedChapterList = ({
  sections,
  expanded,
  onToggleGroup,
  onDeleteChapter,
  onRefresh,
  theme,
  countLabel,
  header,
  empty,
}: Props) => {
  const { navigate } = useNavigation<NavigationProp<RootStackParamList>>();
  const { downloadChapter, downloadingChapterIds } = useDownload();
  const [refreshing, setRefreshing] = useState(false);

  const { rows, actions } = useMemo(() => {
    const listRows: GroupedChapterRow[] = [];
    const rowActions = new Map<string, RowAction>();
    for (const section of sections) {
      if (section.title) {
        listRows.push({
          key: `date-${section.key}`,
          kind: 'label',
          title: section.title,
        });
      }
      for (const group of section.groups) {
        const { novel } = group;
        const cover = isMissingNovelCover(novel.cover)
          ? undefined
          : novel.cover?.trim();
        if (group.count > 1) {
          const key = `group-${group.key}`;
          const open = expanded.has(group.key);
          listRows.push({
            key,
            kind: 'group',
            title: novel.name,
            subtitle: `${group.count} ${countLabel}`,
            cover,
            expanded: open,
          });
          rowActions.set(key, { novel, groupKey: group.key });
          if (!open) {
            continue;
          }
        }
        if (!group.chapters) {
          listRows.push({
            key: `loading-${group.key}`,
            kind: 'loading',
            title: '',
          });
          continue;
        }
        for (const chapter of group.chapters) {
          const key = chapterKey(chapter.id);
          const chapterNumber =
            chapter.chapterNumber ||
            parseChapterNumber(novel.name, chapter.name);
          listRows.push({
            key,
            kind: 'chapter',
            title: novel.name,
            subtitle: String(chapterNumber),
            cover,
            unread: !!chapter.unread,
            bookmarked: !!chapter.bookmark,
            downloaded: !!chapter.isDownloaded,
          });
          rowActions.set(key, {
            novel,
            chapter:
              chapter.chapterNumber === chapterNumber
                ? chapter
                : { ...chapter, chapterNumber },
          });
        }
      }
    }
    return { rows: listRows, actions: rowActions };
  }, [countLabel, expanded, sections]);

  const downloadingIds = useMemo(
    () => new Set(Array.from(downloadingChapterIds, chapterKey)),
    [downloadingChapterIds],
  );

  const chapterTitleTemplate = useMemo(
    () =>
      getString('novelScreen.chapterChapnum', {
        num: '%{num}',
      }),
    [],
  );

  const openNovel = useCallback(
    (novel: NovelInfo) => {
      navigate('ReaderStack', {
        screen: 'Novel',
        params: {
          pluginId: novel.pluginId,
          path: novel.path,
          cover: novel.cover,
          name: novel.name,
          inLibrary: novel.inLibrary,
        },
      });
    },
    [navigate],
  );

  const handleRowPress = useCallback(
    (key: string) => {
      const action = actions.get(key);
      if (!action) return;
      if ('groupKey' in action) {
        onToggleGroup(action.groupKey);
      } else {
        navigate('ReaderStack', {
          screen: 'Chapter',
          params: { novel: action.novel, chapter: action.chapter },
        });
      }
    },
    [actions, navigate, onToggleGroup],
  );

  const handleRefresh = useCallback(() => {
    if (!onRefresh) return;
    setRefreshing(true);
    Promise.resolve(onRefresh()).finally(() => setRefreshing(false));
  }, [onRefresh]);

  const renderItem = useCallback(
    ({ item }: { item: GroupedChapterRow }) => {
      if (item.kind === 'label') {
        return (
          <Text style={[styles.sectionLabel, { color: theme.onSurface }]}>
            {item.title}
          </Text>
        );
      }
      if (item.kind === 'loading') {
        return (
          <View style={styles.loadingRow}>
            <ActivityIndicator size="small" color={theme.primary} />
          </View>
        );
      }

      const action = actions.get(item.key);
      const isGroup = item.kind === 'group';
      const isDownloading = downloadingIds.has(item.key);

      return (
        <Pressable
          onPress={() => handleRowPress(item.key)}
          style={({ pressed }) => [
            styles.row,
            pressed && {
              backgroundColor: theme.rippleColor ?? theme.outlineVariant,
            },
          ]}
        >
          <Pressable
            onPress={() => action && openNovel(action.novel)}
            style={styles.coverPressable}
          >
            <NovelCoverImage
              uri={item.cover}
              theme={theme}
              iconSize={18}
              style={styles.cover}
            />
          </Pressable>
          <View style={styles.rowBody}>
            <Text
              numberOfLines={1}
              style={[
                styles.title,
                {
                  color:
                    isGroup || item.unread ? theme.onSurface : theme.outline,
                },
              ]}
            >
              {item.title}
            </Text>
            <View style={styles.subtitleRow}>
              {!isGroup && item.bookmarked ? (
                <MaterialCommunityIcons
                  name="bookmark"
                  size={14}
                  color={theme.primary}
                  style={styles.bookmarkIcon}
                />
              ) : null}
              <Text
                numberOfLines={1}
                style={[
                  styles.subtitle,
                  {
                    color:
                      isGroup || item.unread
                        ? theme.onSurfaceVariant
                        : theme.outline,
                  },
                ]}
              >
                {isGroup
                  ? item.subtitle
                  : chapterTitleTemplate.replace('%{num}', item.subtitle ?? '')}
              </Text>
            </View>
          </View>
          {isGroup ? (
            <MaterialCommunityIcons
              name={item.expanded ? 'chevron-up' : 'chevron-down'}
              size={22}
              color={theme.onSurfaceVariant}
            />
          ) : isDownloading ? (
            <View style={styles.actionSlot}>
              <ActivityIndicator size={20} color={theme.primary} />
            </View>
          ) : item.downloaded ? (
            <IconButton
              accessibilityLabel={getString('novelScreen.chapterDeleteA11y')}
              icon="check-circle"
              iconColor={theme.onSurfaceVariant}
              size={22}
              onPress={() => {
                if (action && 'chapter' in action) {
                  onDeleteChapter(action.chapter);
                }
              }}
            />
          ) : (
            <IconButton
              accessibilityLabel={getString('novelScreen.chapterDownloadA11y')}
              icon="arrow-down-circle-outline"
              iconColor={theme.onSurfaceVariant}
              size={22}
              onPress={() => {
                if (action && 'chapter' in action) {
                  downloadChapter(action.novel, action.chapter);
                }
              }}
            />
          )}
        </Pressable>
      );
    },
    [
      actions,
      chapterTitleTemplate,
      downloadChapter,
      downloadingIds,
      handleRowPress,
      onDeleteChapter,
      openNovel,
      theme,
    ],
  );

  return (
    <View style={styles.list}>
      <FlatList
        data={rows}
        keyExtractor={item => item.key}
        renderItem={renderItem}
        ListHeaderComponent={header ? <>{header}</> : undefined}
        ListEmptyComponent={empty ? <>{empty}</> : undefined}
        contentContainerStyle={
          rows.length === 0 ? styles.emptyContainer : undefined
        }
        refreshControl={
          onRefresh ? (
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={theme.primary}
              colors={[theme.primary]}
            />
          ) : undefined
        }
      />
    </View>
  );
};

export default GroupedChapterList;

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
  cover: {
    borderRadius: 4,
    height: 48,
    width: 34,
  },
  coverPressable: {
    marginEnd: 12,
  },
  emptyContainer: {
    flexGrow: 1,
  },
  list: {
    flex: 1,
  },
  loadingRow: {
    alignItems: 'center',
    paddingVertical: 16,
  },
  row: {
    alignItems: 'center',
    flexDirection: 'row',
    minHeight: 64,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  rowBody: {
    flex: 1,
    justifyContent: 'center',
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '600',
    paddingBottom: 4,
    paddingHorizontal: 16,
    paddingTop: 14,
  },
  subtitle: {
    fontSize: 13,
  },
  subtitleRow: {
    alignItems: 'center',
    flexDirection: 'row',
    marginTop: 2,
  },
  title: {
    fontSize: 15,
  },
});
