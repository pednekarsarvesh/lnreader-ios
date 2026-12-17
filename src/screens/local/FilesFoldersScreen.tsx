import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import {
  FlatList,
  Image,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Appbar as PaperAppbar } from 'react-native-paper';
import MaterialCommunityIcons from '@react-native-vector-icons/material-design-icons';

import { Appbar, Button, EmptyView, SafeAreaView } from '@components';
import { Banner } from '@screens/library/components/Banner';
import { useTheme } from '@hooks/persisted';
import { getString } from '@i18n/translations';
import { FilesFoldersScreenProps } from '@navigators/types';
import { LOCAL_FOLDER_EPUB_PLUGIN_ID } from '@plugins/constants';
import {
  addLinkedEpubFiles,
  addLinkedEpubFolder,
  BUILTIN_IOS_FILES_FOLDER_ID,
  canonicalizeEpubUriForDedup,
  clearLinkedEpubFiles,
  ensureDefaultIosFilesFolder,
  type FolderEpubEntry,
  getLinkedEpubFiles,
  getLinkedEpubFolders,
  LINKED_FILES_GROUP_ID,
  type LinkedEpubFile,
  type LinkedEpubFolder,
  listFolderEpubEntries,
  listLinkedFileEpubEntries,
  removeLinkedEpubFolder,
} from '@services/epub/inPlaceReader';
import { showToast } from '@utils/showToast';

const formatFileSize = (bytes: number): string => {
  if (!bytes || bytes <= 0) {
    return '';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const FilesFoldersScreen = ({ navigation }: FilesFoldersScreenProps) => {
  const theme = useTheme();
  const [builtinFolder, setBuiltinFolder] = useState<LinkedEpubFolder | null>(
    null,
  );
  const [folders, setFolders] = useState<LinkedEpubFolder[]>(() =>
    getLinkedEpubFolders(),
  );
  const [linkedFiles, setLinkedFiles] = useState<LinkedEpubFile[]>(() =>
    getLinkedEpubFiles(),
  );
  const [entries, setEntries] = useState<FolderEpubEntry[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [searchText, setSearchText] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const scanRequestIdRef = useRef(0);

  const allFolders = useMemo(
    () => (builtinFolder ? [builtinFolder, ...folders] : folders),
    [builtinFolder, folders],
  );

  useEffect(() => {
    let active = true;
    void ensureDefaultIosFilesFolder(
      getString('filesFolders.iosAppFilesChip'),
    ).then(folder => {
      if (active) {
        setBuiltinFolder(folder);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const loadAllEntries = useCallback(
    async (
      targetFolders: readonly LinkedEpubFolder[],
      targetFiles: readonly LinkedEpubFile[],
    ): Promise<FolderEpubEntry[]> => {
      const [folderEntries, fileEntries] = await Promise.all([
        listFolderEpubEntries(targetFolders),
        listLinkedFileEpubEntries(
          targetFiles,
          getString('filesFolders.linkedFilesChip'),
        ),
      ]);
      const seenUris = new Set(
        folderEntries.map(item => canonicalizeEpubUriForDedup(item.uri)),
      );
      const uniqueFiles = fileEntries.filter(
        item => !seenUris.has(canonicalizeEpubUriForDedup(item.uri)),
      );
      return [...uniqueFiles, ...folderEntries];
    },
    [],
  );

  const scanFolders = useCallback(
    async (
      targetFolders: readonly LinkedEpubFolder[],
      targetFiles: readonly LinkedEpubFile[],
    ) => {
      const requestId = ++scanRequestIdRef.current;
      setRefreshing(true);
      try {
        const scanned = await loadAllEntries(targetFolders, targetFiles);
        if (requestId === scanRequestIdRef.current) {
          setEntries(scanned);
        }
      } catch (error) {
        if (requestId === scanRequestIdRef.current) {
          showToast(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (requestId === scanRequestIdRef.current) {
          setRefreshing(false);
        }
      }
    },
    [loadAllEntries],
  );

  useFocusEffect(
    useCallback(() => {
      let active = true;
      const requestId = ++scanRequestIdRef.current;
      void loadAllEntries(allFolders, linkedFiles)
        .then(scanned => {
          if (active && requestId === scanRequestIdRef.current) {
            setEntries(scanned);
          }
        })
        .catch(error => {
          if (active && requestId === scanRequestIdRef.current) {
            showToast(error instanceof Error ? error.message : String(error));
          }
        });
      return () => {
        active = false;
      };
    }, [allFolders, linkedFiles, loadAllEntries]),
  );

  const handleAddFolder = useCallback(async () => {
    try {
      const added = await addLinkedEpubFolder();
      if (added) {
        const nextFolders = getLinkedEpubFolders();
        setFolders(nextFolders);
        setSelectedFolderId(added.id);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const handleAddFiles = useCallback(async () => {
    try {
      const added = await addLinkedEpubFiles();
      if (added.length > 0) {
        setLinkedFiles(getLinkedEpubFiles());
        setSelectedFolderId(LINKED_FILES_GROUP_ID);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const handleRemoveFolder = useCallback(
    (folderId: string) => {
      const remaining = removeLinkedEpubFolder(folderId);
      setFolders(remaining);
      if (selectedFolderId === folderId) {
        setSelectedFolderId(null);
      }
    },
    [selectedFolderId],
  );

  const handleClearLinkedFiles = useCallback(() => {
    setLinkedFiles(clearLinkedEpubFiles());
    if (selectedFolderId === LINKED_FILES_GROUP_ID) {
      setSelectedFolderId(null);
    }
  }, [selectedFolderId]);

  const openEpubInPlace = useCallback(
    (entry: FolderEpubEntry) => {
      navigation.navigate('ReaderStack', {
        screen: 'Novel',
        params: {
          name: entry.name,
          path: entry.uri || entry.path,
          pluginId: LOCAL_FOLDER_EPUB_PLUGIN_ID,
          cover: entry.cover ?? null,
          isLocal: true,
        },
      });
    },
    [navigation],
  );

  const filteredEntries = useMemo(() => {
    const query = searchText.trim().toLocaleLowerCase();
    return entries.filter(entry => {
      if (selectedFolderId && entry.folderId !== selectedFolderId) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        entry.name.toLocaleLowerCase().includes(query) ||
        entry.relativePath.toLocaleLowerCase().includes(query) ||
        entry.folderName.toLocaleLowerCase().includes(query)
      );
    });
  }, [entries, searchText, selectedFolderId]);

  const renderEpubItem = useCallback(
    ({ item }: { item: FolderEpubEntry }) => {
      const sizeText = formatFileSize(item.size);
      const subtitleParts = [item.folderName];
      if (item.relativePath && item.relativePath !== item.fileName) {
        subtitleParts.push(item.relativePath);
      }
      if (sizeText) {
        subtitleParts.push(sizeText);
      }

      return (
        <Pressable
          android_ripple={{ color: theme.rippleColor }}
          onPress={() => openEpubInPlace(item)}
          style={({ pressed }) => [
            styles.bookRow,
            {
              backgroundColor: pressed
                ? theme.surfaceVariant
                : theme.background,
            },
          ]}
        >
          {item.cover ? (
            <Image
              source={{ uri: item.cover }}
              style={[styles.cover, { backgroundColor: theme.surfaceVariant }]}
            />
          ) : (
            <View
              style={[
                styles.cover,
                styles.coverFallback,
                { backgroundColor: theme.surfaceVariant },
              ]}
            >
              <MaterialCommunityIcons
                name="book-open-page-variant-outline"
                size={22}
                color={theme.primary}
              />
            </View>
          )}
          <View style={styles.bookInfo}>
            <Text
              numberOfLines={2}
              style={[styles.bookTitle, { color: theme.onSurface }]}
            >
              {item.name}
            </Text>
            <Text
              numberOfLines={1}
              style={[styles.bookSubtitle, { color: theme.onSurfaceVariant }]}
            >
              {subtitleParts.join(' • ')}
            </Text>
          </View>
          <MaterialCommunityIcons
            name="chevron-right"
            size={22}
            color={theme.onSurfaceVariant}
          />
        </Pressable>
      );
    },
    [
      openEpubInPlace,
      theme.background,
      theme.onSurface,
      theme.onSurfaceVariant,
      theme.primary,
      theme.rippleColor,
      theme.surfaceVariant,
    ],
  );

  return (
    <SafeAreaView excludeTop>
      <Appbar
        title={getString('filesFolders.title')}
        handleGoBack={navigation.goBack}
        theme={theme}
        mode="small"
      >
        <PaperAppbar.Action
          icon="folder-plus-outline"
          iconColor={theme.onSurface}
          onPress={() => void handleAddFolder()}
        />
        <PaperAppbar.Action
          icon="file-plus-outline"
          iconColor={theme.onSurface}
          onPress={() => void handleAddFiles()}
        />
        <PaperAppbar.Action
          icon="refresh"
          iconColor={theme.onSurface}
          onPress={() => void scanFolders(allFolders, linkedFiles)}
        />
      </Appbar>

      <Banner
        icon="folder-lock-open-outline"
        label={getString('filesFolders.inPlaceBanner')}
        theme={theme}
        backgroundColor={theme.surfaceVariant}
        textColor={theme.onSurfaceVariant}
      />

      {allFolders.length > 0 || linkedFiles.length > 0 ? (
        <View style={styles.controls}>
          <View
            style={[
              styles.searchBox,
              {
                backgroundColor: theme.surface2,
                borderColor: theme.outlineVariant,
              },
            ]}
          >
            <MaterialCommunityIcons
              name="magnify"
              size={20}
              color={theme.onSurfaceVariant}
            />
            <TextInput
              value={searchText}
              onChangeText={setSearchText}
              placeholder={getString('filesFolders.searchPlaceholder')}
              placeholderTextColor={theme.onSurfaceVariant}
              style={[styles.searchInput, { color: theme.onSurface }]}
              clearButtonMode="while-editing"
            />
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipsRow}
          >
            <Pressable
              onPress={() => setSelectedFolderId(null)}
              style={[
                styles.chip,
                {
                  backgroundColor:
                    selectedFolderId === null
                      ? theme.secondaryContainer
                      : theme.surfaceVariant,
                },
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  {
                    color:
                      selectedFolderId === null
                        ? theme.onSecondaryContainer
                        : theme.onSurfaceVariant,
                  },
                ]}
              >
                {getString('common.all')} ({entries.length})
              </Text>
            </Pressable>
            {allFolders.map(folder => {
              const selected = selectedFolderId === folder.id;
              const isBuiltin = folder.id === BUILTIN_IOS_FILES_FOLDER_ID;
              return (
                <View
                  key={folder.id}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: selected
                        ? theme.secondaryContainer
                        : theme.surfaceVariant,
                    },
                  ]}
                >
                  <Pressable
                    onPress={() =>
                      setSelectedFolderId(selected ? null : folder.id)
                    }
                    style={styles.chipLabelButton}
                  >
                    <MaterialCommunityIcons
                      name="folder-outline"
                      size={16}
                      color={
                        selected
                          ? theme.onSecondaryContainer
                          : theme.onSurfaceVariant
                      }
                    />
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.chipText,
                        {
                          color: selected
                            ? theme.onSecondaryContainer
                            : theme.onSurfaceVariant,
                        },
                      ]}
                    >
                      {folder.name}
                    </Text>
                  </Pressable>
                  {isBuiltin ? null : (
                    <Pressable
                      hitSlop={8}
                      onPress={() => handleRemoveFolder(folder.id)}
                    >
                      <MaterialCommunityIcons
                        name="close-circle"
                        size={16}
                        color={
                          selected
                            ? theme.onSecondaryContainer
                            : theme.onSurfaceVariant
                        }
                      />
                    </Pressable>
                  )}
                </View>
              );
            })}
            {linkedFiles.length > 0 ? (
              <View
                style={[
                  styles.chip,
                  {
                    backgroundColor:
                      selectedFolderId === LINKED_FILES_GROUP_ID
                        ? theme.secondaryContainer
                        : theme.surfaceVariant,
                  },
                ]}
              >
                <Pressable
                  onPress={() =>
                    setSelectedFolderId(
                      selectedFolderId === LINKED_FILES_GROUP_ID
                        ? null
                        : LINKED_FILES_GROUP_ID,
                    )
                  }
                  style={styles.chipLabelButton}
                >
                  <MaterialCommunityIcons
                    name="book-multiple-outline"
                    size={16}
                    color={
                      selectedFolderId === LINKED_FILES_GROUP_ID
                        ? theme.onSecondaryContainer
                        : theme.onSurfaceVariant
                    }
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.chipText,
                      {
                        color:
                          selectedFolderId === LINKED_FILES_GROUP_ID
                            ? theme.onSecondaryContainer
                            : theme.onSurfaceVariant,
                      },
                    ]}
                  >
                    {getString('filesFolders.linkedFilesChip')} (
                    {linkedFiles.length})
                  </Text>
                </Pressable>
                <Pressable hitSlop={8} onPress={handleClearLinkedFiles}>
                  <MaterialCommunityIcons
                    name="close-circle"
                    size={16}
                    color={
                      selectedFolderId === LINKED_FILES_GROUP_ID
                        ? theme.onSecondaryContainer
                        : theme.onSurfaceVariant
                    }
                  />
                </Pressable>
              </View>
            ) : null}
          </ScrollView>
        </View>
      ) : null}

      <FlatList
        data={filteredEntries}
        keyExtractor={item => item.id}
        renderItem={renderEpubItem}
        contentContainerStyle={
          filteredEntries.length === 0
            ? styles.emptyContainer
            : styles.listContent
        }
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void scanFolders(allFolders, linkedFiles)}
            colors={[theme.onPrimary]}
            progressBackgroundColor={theme.primary}
          />
        }
        ListEmptyComponent={
          <EmptyView
            icon={
              folders.length === 0 && linkedFiles.length === 0
                ? '📁'
                : '(・_・;)'
            }
            description={
              folders.length === 0 && linkedFiles.length === 0
                ? getString(
                    Platform.OS === 'ios'
                      ? 'filesFolders.emptyIosGuide'
                      : 'filesFolders.emptyNoFolder',
                  )
                : getString('filesFolders.emptyNoEpubs')
            }
            theme={theme}
            actions={[
              {
                iconName: 'folder-plus-outline',
                title: getString('filesFolders.addFolder'),
                onPress: () => void handleAddFolder(),
              },
              {
                iconName: 'file-plus-outline',
                title: getString('filesFolders.addFiles'),
                onPress: () => void handleAddFiles(),
              },
            ]}
          />
        }
      />

      {folders.length > 0 || linkedFiles.length > 0 || entries.length > 0 ? (
        <View style={styles.footerBar}>
          <View style={styles.footerActions}>
            <View style={styles.footerButton}>
              <Button
                mode="contained"
                icon="folder-plus-outline"
                title={getString('filesFolders.addFolder')}
                onPress={() => void handleAddFolder()}
              />
            </View>
            <View style={styles.footerButton}>
              <Button
                mode="outlined"
                icon="file-plus-outline"
                title={getString('filesFolders.addFiles')}
                onPress={() => void handleAddFiles()}
              />
            </View>
          </View>
        </View>
      ) : null}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  bookInfo: {
    flex: 1,
    gap: 4,
  },
  bookRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  bookSubtitle: {
    fontSize: 12,
  },
  bookTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  chip: {
    alignItems: 'center',
    borderRadius: 16,
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  chipLabelButton: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 6,
    maxWidth: 180,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '500',
  },
  chipsRow: {
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  controls: {
    paddingTop: 10,
  },
  cover: {
    borderRadius: 6,
    height: 60,
    width: 44,
  },
  coverFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyContainer: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  footerActions: {
    flexDirection: 'row',
    gap: 10,
  },
  footerBar: {
    padding: 12,
  },
  footerButton: {
    flex: 1,
  },
  listContent: {
    paddingBottom: 24,
  },
  searchBox: {
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    gap: 8,
    marginHorizontal: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 4,
  },
});

export default FilesFoldersScreen;
