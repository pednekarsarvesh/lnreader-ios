import React, { useContext, useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { FullWindowOverlay } from 'react-native-screens';
import { useTheme } from '@hooks/persisted';
import { subscribeToasts } from '@utils/toastBridge';

const TOAST_DURATION_MS = 2600;

export const ToastHost: React.FC = () => {
  const theme = useTheme();
  const bottom = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const [message, setMessage] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (Platform.OS === 'android') {
      return undefined;
    }
    return subscribeToasts(nextMessage => {
      if (!nextMessage) return;
      setMessage(nextMessage);
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => {
        setMessage(null);
      }, TOAST_DURATION_MS);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  if (Platform.OS === 'android' || !message) {
    return null;
  }

  const content = (
    <View
      pointerEvents="none"
      style={[styles.container, { bottom: Math.max(bottom, 16) + 56 }]}
    >
      <View
        style={[
          styles.pill,
          { backgroundColor: theme.inverseSurface ?? '#323232' },
        ]}
      >
        <Text
          numberOfLines={3}
          style={[styles.text, { color: theme.inverseOnSurface ?? '#FFFFFF' }]}
        >
          {message}
        </Text>
      </View>
    </View>
  );

  if (Platform.OS === 'ios') {
    return <FullWindowOverlay>{content}</FullWindowOverlay>;
  }

  return content;
};

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    left: 16,
    position: 'absolute',
    right: 16,
    zIndex: 9999,
  },
  pill: {
    borderRadius: 12,
    elevation: 4,
    maxWidth: 420,
    paddingHorizontal: 16,
    paddingVertical: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
  },
  text: {
    fontSize: 14,
    textAlign: 'center',
  },
});
