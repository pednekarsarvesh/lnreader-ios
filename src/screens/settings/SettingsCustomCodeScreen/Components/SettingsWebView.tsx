import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  NativeEventEmitter,
  NativeModules,
  Platform,
  StatusBar,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import WebView from 'react-native-webview';
import color from 'color';
import { getString } from '@i18n/translations';
import { MMKVStorage } from '@utils/mmkv/mmkv';
import {
  CHAPTER_GENERAL_SETTINGS,
  CHAPTER_READER_SETTINGS,
  type ChapterReaderSettings,
  useChapterGeneralSettings,
  useChapterReaderSettings,
} from '@hooks/persisted/useSettings';

import { getBatteryLevel } from 'react-native-device-info';
import { useTtsSession } from '@screens/reader/hooks/useTtsSession';
import type { TtsSettings } from '@modules/nitro-tts';
import { dummyHTML } from './dummies';
import { useTheme } from '@hooks/persisted';
import {
  getReaderAssetsUriPrefix,
  getReaderCssTags,
  getReaderFontUrl,
  getReaderScriptTags,
  renderReaderFontFaceRule,
} from '@utils/readerAssets';

type WebViewPostEvent = {
  type: string;
  data?: unknown;
  msg?: unknown;
};

const parseWebViewMessage = (raw: string): WebViewPostEvent | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as WebViewPostEvent)
      : null;
  } catch {
    return null;
  }
};

const toNativeTtsSettings = (
  settings: ChapterReaderSettings['tts'],
): TtsSettings => ({
  engineName: settings?.engine?.name,
  voiceIdentifier: settings?.voice?.identifier,
  rate: settings?.rate ?? 1,
  pitch: settings?.pitch ?? 1,
});

const onLogMessage = (dataPayload: WebViewPostEvent) => {
  if (dataPayload.type === 'console') {
    /* oxlint-disable no-console */
    console.info(`[Console] ${JSON.stringify(dataPayload.msg, null, 2)}`);
  }
};

const { RNDeviceInfo } = NativeModules;
const deviceInfoEmitter = new NativeEventEmitter<{
  RNDeviceInfo_batteryLevelDidChange: [number];
}>(RNDeviceInfo);

const novel = {
  'artist': null,
  'author': 'LNReader-kun',
  'cover': '',
  'genres': 'Action,Hero',
  'id': 16,
  'inLibrary': 1,
  'isLocal': 0,
  'name': 'Preview Man (LN)',
  'path': 'novel/preview-man-16091321',
  'pluginId': 'lightnovelcave',
  'status': 'Ongoing',
  'summary':
    'To preview or not preview. A question that bothered humanity for a long time, until one day… Preview Man appeared.Show More',
  'totalPages': 8,
};
const chapter = {
  'bookmark': 0,
  'chapterNumber': 1,
  'id': 3722,
  'isDownloaded': 1,
  'name': 'Chapter 1 - The rise of Preview Man',
  'novelId': 16,
  'page': '2',
  'path': 'novel/preview-man/chapter-1',
  'position': 0,
  'progress': 3,
  'readTime': '2100-01-01 00:00:00',
  'releaseTime': 'January 1, 2100',
  'unread': 1,
  'updatedTime': null,
};

const SettingsWebView = () => {
  const webViewRef = useRef<WebView>(null) as any;
  const theme = useTheme();
  const topInset = useContext(SafeAreaInsetsContext)?.top ?? 0;
  const statusBarHeight =
    Platform.OS === 'ios' ? topInset : (StatusBar.currentHeight ?? 0);
  const assetsUriPrefix = useMemo(() => getReaderAssetsUriPrefix(), []);
  const settings = useChapterReaderSettings();
  const generalSettings = useChapterGeneralSettings();
  const [batteryLevel, setBatteryLevel] = useState(1);
  const {
    command: runTtsCommand,
    loadAndPlay,
    progress: ttsProgress,
    state: ttsState,
    updateSettings: updateTtsSettings,
  } = useTtsSession();

  useEffect(() => {
    let active = true;
    getBatteryLevel()
      .then(level => {
        if (active) {
          setBatteryLevel(level);
          webViewRef.current?.injectJavaScript(
            `if (window.reader?.batteryLevel) { window.reader.batteryLevel.val = ${level}; } true;`,
          );
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    updateTtsSettings(toNativeTtsSettings(settings.tts));
  }, [settings.tts, updateTtsSettings]);

  useEffect(() => {
    webViewRef.current?.injectJavaScript(`
      window.tts?.setPlaybackState?.(${JSON.stringify(ttsState)});
      true;
    `);
    if (ttsState === 'completed') {
      webViewRef.current?.injectJavaScript('window.tts?.complete?.(); true;');
    }
  }, [ttsState]);

  useEffect(() => {
    if (ttsProgress.total > 0) {
      webViewRef.current?.injectJavaScript(`
        window.tts?.setActiveIndex?.(${ttsProgress.index});
        true;
      `);
    }
  }, [ttsProgress]);

  useEffect(() => {
    const mmkvListener = MMKVStorage.addOnValueChangedListener(key => {
      switch (key) {
        case CHAPTER_READER_SETTINGS:
          webViewRef.current?.injectJavaScript(
            `reader.settings.val = ${MMKVStorage.getString(
              CHAPTER_READER_SETTINGS,
            )}`,
          );
          break;
        case CHAPTER_GENERAL_SETTINGS:
          webViewRef.current?.injectJavaScript(
            `reader.generalSettings.val = ${MMKVStorage.getString(
              CHAPTER_GENERAL_SETTINGS,
            )}`,
          );
          break;
      }
    });

    const subscription = deviceInfoEmitter.addListener(
      'RNDeviceInfo_batteryLevelDidChange',
      (level: number) => {
        webViewRef.current?.injectJavaScript(
          `reader.batteryLevel.val = ${level}`,
        );
      },
    );
    return () => {
      subscription.remove();
      mmkvListener.remove();
    };
  }, [webViewRef]);

  const customJS = useMemo(() => {
    return settings.codeSnippetsJS
      .map(snippet => {
        if (!snippet.active) return null;
        return `
      try {
        ${snippet.code}
      } catch (error) {
        alert('Error loading executing ${snippet.name}:\n' + error);
      }
      `;
      })
      .filter(Boolean)
      .join('\n');
  }, [settings.codeSnippetsJS]);

  const customCSS = useMemo(() => {
    return settings.codeSnippetsCSS
      .map(snippet => {
        if (!snippet.active) return null;
        return snippet.code;
      })
      .filter(Boolean)
      .join('\n');
  }, [settings.codeSnippetsCSS]);

  const preparedDummyHTML = useMemo(() => {
    let resultHtml = dummyHTML;
    settings.removeText.forEach(text => {
      resultHtml = resultHtml.replace(text, '');
    });
    Object.entries(settings.replaceText).forEach(([text, replacement]) => {
      resultHtml = resultHtml.replace(text, replacement);
    });
    return resultHtml;
  }, [settings.removeText, settings.replaceText]);

  const webViewCSS = useMemo(
    () => `
  <style>
    :root {
      --StatusBar-currentHeight: ${statusBarHeight}px;
      --readerSettings-theme: ${settings.theme};
      --readerSettings-padding: ${settings.padding}px;
      --readerSettings-textSize: ${settings.textSize}px;
      --readerSettings-textColor: ${settings.textColor};
      --readerSettings-textAlign: ${settings.textAlign};
      --readerSettings-lineHeight: ${settings.lineHeight};
      --readerSettings-fontFamily: ${settings.fontFamily};
      --theme-primary: ${theme.primary};
      --theme-onPrimary: ${theme.onPrimary};
      --theme-secondary: ${theme.secondary};
      --theme-tertiary: ${theme.tertiary};
      --theme-onTertiary: ${theme.onTertiary};
      --theme-onSecondary: ${theme.onSecondary};
      --theme-surface: ${theme.surface};
      --theme-surface-0-9: ${color(theme.surface).alpha(0.9).toString()};
      --theme-onSurface: ${theme.onSurface};
      --theme-surfaceVariant: ${theme.surfaceVariant};
      --theme-onSurfaceVariant: ${theme.onSurfaceVariant};
      --theme-outline: ${theme.outline};
      --theme-rippleColor: ${theme.rippleColor};
    }
    ${renderReaderFontFaceRule(settings.fontFamily, assetsUriPrefix)}
    </style>
    ${getReaderCssTags(assetsUriPrefix)}
    <style>
    ${customCSS}
  </style>
  `,
    [
      assetsUriPrefix,
      statusBarHeight,
      settings.theme,
      customCSS,
      settings.fontFamily,
      settings.lineHeight,
      settings.padding,
      settings.textAlign,
      settings.textColor,
      settings.textSize,
      theme.onPrimary,
      theme.onSecondary,
      theme.onSurface,
      theme.onSurfaceVariant,
      theme.onTertiary,
      theme.outline,
      theme.primary,
      theme.rippleColor,
      theme.secondary,
      theme.surface,
      theme.surfaceVariant,
      theme.tertiary,
    ],
  );

  const webViewSource = useMemo(
    () => ({
      html: `
            <html >
              <head>
                <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
                ${webViewCSS}
                <script async>
                  var initSettings = {
                    showScrollPercentage: ${
                      generalSettings.showScrollPercentage
                    },
                    swipeGestures: false,
                    showBatteryAndTime: ${generalSettings.showBatteryAndTime},
                    verticalSeekbar: ${generalSettings.verticalSeekbar},
                    bionicReading: ${generalSettings.bionicReading},
                  }
                  var batteryLevel = ${batteryLevel};
                  var autoSaveInterval = 2222;
                  var { NOVEL, CHAPTER } = ${JSON.stringify({
                    NOVEL: novel,
                    CHAPTER: chapter,
                  })}
                </script>
              </head>
              <body class="${generalSettings.pageReader ? 'page-reader' : ''}">
                            <div class="transition-chapter" style="transform: translateX(0%);
                            ${
                              generalSettings.pageReader ? '' : 'display: none'
                            }"
                            >${chapter.name}</div>
                            <div id="LNReader-chapter">
                              ${preparedDummyHTML}
                            </div>
                            <div id="reader-ui"></div>
                            </body>
                            <script>
                              var initialPageReaderConfig = ${JSON.stringify({
                                nextChapterScreenVisible: false,
                              })};


                              var initialReaderConfig = ${JSON.stringify({
                                readerSettings: settings,
                                chapterGeneralSettings: generalSettings,
                                novel,
                                chapter,
                                nextChapter: undefined,
                                prevChapter: undefined,
                                batteryLevel,
                                autoSaveInterval: 2222,
                                DEBUG: __DEV__,
                                assetsUriPrefix,
                                fontUrlMap: settings.fontFamily
                                  ? {
                                      [settings.fontFamily]: getReaderFontUrl(
                                        settings.fontFamily,
                                        assetsUriPrefix,
                                      ),
                                    }
                                  : undefined,
                                strings: {
                                  finished: `${getString(
                                    'readerScreen.finished',
                                  )}: ${chapter.name.trim()}`,
                                  nextChapter: getString(
                                    'readerScreen.nextChapter',
                                    {
                                      name: undefined,
                                    },
                                  ),
                                  noNextChapter: getString(
                                    'readerScreen.noNextChapter',
                                  ),
                                },
                              })}
                            </script>
                            ${getReaderScriptTags(assetsUriPrefix, [
                              'icons.js',
                              'van.js',
                              'text-vibe.js',
                              'core.js',
                              'index.js',
                            ])}
                            <script>
                              async function fn(){
                                  let novelName = "${novel.name}";
                                  let chapterName = "${chapter.name}";
                                  let sourceId = "${novel.pluginId}";
                                  let chapterId =${chapter.id};
                                  let novelId =${chapter.novelId};
                                  let html = document.getElementById("LNReader-chapter").innerHTML;
                                  ${customJS}
                                  document.getElementById("LNReader-chapter").innerHTML = html;
                                }
                                document.addEventListener("DOMContentLoaded", fn);
                            </script>
            </html>
            `,
    }),
    [
      assetsUriPrefix,
      webViewCSS,
      generalSettings,
      batteryLevel,
      preparedDummyHTML,
      settings,
      customJS,
    ],
  );

  return (
    <WebView
      ref={webViewRef}
      style={{ backgroundColor: settings.theme }}
      allowFileAccess={true}
      allowFileAccessFromFileURLs={Platform.OS === 'ios' ? true : undefined}
      originWhitelist={['*']}
      scalesPageToFit={true}
      showsVerticalScrollIndicator={false}
      javaScriptEnabled={true}
      onMessage={(ev: { nativeEvent: { data: string } }) => {
        const event = parseWebViewMessage(ev.nativeEvent.data);
        if (!event) {
          return;
        }
        __DEV__ && onLogMessage(event);
        switch (event.type) {
          case 'hide':
            break;
          case 'next':
            break;
          case 'prev':
            break;
          case 'save':
            break;
          case 'tts-queue': {
            const payload = event.data as
              | { queue?: unknown; startIndex?: unknown }
              | undefined;
            const queue = Array.isArray(payload?.queue)
              ? payload.queue.filter(
                  (item): item is string =>
                    typeof item === 'string' && item.trim().length > 0,
                )
              : [];
            const startIndex =
              typeof payload?.startIndex === 'number' ? payload.startIndex : 0;
            void loadAndPlay(
              queue,
              startIndex,
              {
                novelName: novel.name,
                chapterName: chapter.name,
              },
              toNativeTtsSettings(settings.tts),
            );
            break;
          }
          case 'speak':
            if (event.data && typeof event.data === 'string') {
              void loadAndPlay(
                [event.data],
                0,
                {
                  novelName: novel.name,
                  chapterName: chapter.name,
                },
                toNativeTtsSettings(settings.tts),
              );
            } else {
              webViewRef.current?.injectJavaScript('tts.next?.()');
            }
            break;
          case 'stop-speak':
            runTtsCommand('stop');
            break;
        }
      }}
      source={webViewSource}
    />
  );
};

export default memo(SettingsWebView);
