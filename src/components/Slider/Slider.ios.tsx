import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityActionEvent,
  GestureResponderEvent,
  LayoutChangeEvent,
  StyleProp,
  StyleSheet,
  View,
  ViewStyle,
} from 'react-native';
import Color from 'color';

import { useTheme } from '@hooks/persisted';

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

const decimalPlaces = (value: number) => {
  const [, decimals = ''] = value.toString().split('.');
  return decimals.length;
};

export interface SliderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  showStops?: boolean;
  accessibilityLabel?: string;
  onValueChange?: (value: number) => void;
  onSlidingComplete?: (value: number) => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const THUMB_SIZE = 20;

const Slider: React.FC<SliderProps> = ({
  value,
  min = 0,
  max = 1,
  step,
  disabled = false,
  showStops = false,
  accessibilityLabel,
  onValueChange,
  onSlidingComplete,
  style,
  testID = 'slider',
}) => {
  const theme = useTheme();
  const safeMax = max > min ? max : min + 1;
  const boundedValue = clamp(value, min, safeMax);
  const [trackWidth, setTrackWidth] = useState(0);
  const lastValue = useRef(boundedValue);

  useEffect(() => {
    lastValue.current = boundedValue;
  }, [boundedValue]);

  const normalizeValue = useCallback(
    (nextValue: number) => {
      const steppedValue = step
        ? min + Math.round((nextValue - min) / step) * step
        : nextValue;
      const precision = step ? decimalPlaces(step) : 6;
      return Number(clamp(steppedValue, min, safeMax).toFixed(precision));
    },
    [min, safeMax, step],
  );

  const valueFromEvent = useCallback(
    (event: GestureResponderEvent) => {
      if (trackWidth <= 0) return lastValue.current;
      const ratio = clamp(event.nativeEvent.locationX / trackWidth, 0, 1);
      return normalizeValue(min + ratio * (safeMax - min));
    },
    [min, normalizeValue, safeMax, trackWidth],
  );

  const emitChange = useCallback(
    (nextValue: number) => {
      if (nextValue === lastValue.current) return;
      lastValue.current = nextValue;
      onValueChange?.(nextValue);
    },
    [onValueChange],
  );

  const handleAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent) => {
      if (disabled) return;
      const delta = step && step > 0 ? step : (safeMax - min) / 10;
      const next =
        event.nativeEvent.actionName === 'increment'
          ? normalizeValue(lastValue.current + delta)
          : event.nativeEvent.actionName === 'decrement'
            ? normalizeValue(lastValue.current - delta)
            : lastValue.current;
      if (next !== lastValue.current) {
        emitChange(next);
        onSlidingComplete?.(next);
      }
    },
    [
      disabled,
      emitChange,
      min,
      normalizeValue,
      onSlidingComplete,
      safeMax,
      step,
    ],
  );

  const handleLayout = (event: LayoutChangeEvent) => {
    setTrackWidth(event.nativeEvent.layout.width);
  };

  const ratio = (boundedValue - min) / (safeMax - min);
  const disabledActiveColor = Color(theme.onSurface).alpha(0.38).string();
  const disabledInactiveColor = Color(theme.onSurface).alpha(0.12).string();
  const activeColor = disabled ? disabledActiveColor : theme.primary;
  const inactiveColor = disabled
    ? disabledInactiveColor
    : theme.secondaryContainer;

  const stopCount =
    showStops && step && step > 0
      ? Math.min(Math.round((safeMax - min) / step), 40)
      : 0;

  return (
    <View
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="adjustable"
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={handleAccessibilityAction}
      accessibilityValue={{ min, max: safeMax, now: boundedValue }}
      onLayout={handleLayout}
      onStartShouldSetResponder={() => !disabled}
      onMoveShouldSetResponder={() => !disabled}
      onResponderTerminationRequest={() => false}
      onResponderGrant={e => {
        emitChange(valueFromEvent(e));
      }}
      onResponderMove={e => {
        emitChange(valueFromEvent(e));
      }}
      onResponderRelease={e => {
        const next = valueFromEvent(e);
        emitChange(next);
        onSlidingComplete?.(next);
      }}
      onResponderTerminate={() => {
        onSlidingComplete?.(lastValue.current);
      }}
      style={[styles.container, style]}
    >
      <View style={[styles.track, { backgroundColor: inactiveColor }]}>
        <View
          style={[
            styles.activeTrack,
            {
              backgroundColor: activeColor,
              width: `${ratio * 100}%`,
            },
          ]}
        />
        {stopCount > 1
          ? Array.from({ length: stopCount + 1 }, (_, idx) => {
              const stopRatio = idx / stopCount;
              const isActive = stopRatio <= ratio;
              return (
                <View
                  key={idx}
                  pointerEvents="none"
                  style={[
                    styles.stopDot,
                    {
                      left: `${stopRatio * 100}%`,
                      backgroundColor: isActive
                        ? theme.onPrimary
                        : theme.onSecondaryContainer,
                    },
                  ]}
                />
              );
            })
          : null}
      </View>
      {trackWidth > 0 ? (
        <View
          pointerEvents="none"
          style={[
            styles.thumb,
            {
              backgroundColor: activeColor,
              left: clamp(
                ratio * trackWidth - THUMB_SIZE / 2,
                0,
                Math.max(0, trackWidth - THUMB_SIZE),
              ),
            },
          ]}
        />
      ) : null}
    </View>
  );
};

export default React.memo(Slider);

const styles = StyleSheet.create({
  activeTrack: {
    borderRadius: 2,
    height: 4,
  },
  container: {
    height: 36,
    justifyContent: 'center',
    position: 'relative',
  },
  stopDot: {
    borderRadius: 1.5,
    height: 3,
    marginLeft: -1.5,
    position: 'absolute',
    top: 0.5,
    width: 3,
  },
  thumb: {
    borderRadius: THUMB_SIZE / 2,
    height: THUMB_SIZE,
    position: 'absolute',
    width: THUMB_SIZE,
  },
  track: {
    borderRadius: 2,
    height: 4,
    overflow: 'visible',
    width: '100%',
  },
});
