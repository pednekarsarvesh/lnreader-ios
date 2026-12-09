import React from 'react';
import {
  Switch as RNSwitch,
  Pressable,
  StyleProp,
  StyleSheet,
  View,
  ViewStyle,
} from 'react-native';
import { useTheme } from '@hooks/persisted';
import { ThemeColors } from '@theme/types';

export const getSwitchColors = (theme: ThemeColors) => ({
  checkedThumbColor: theme.onPrimary,
  checkedTrackColor: theme.primary,
  checkedBorderColor: theme.primary,
  uncheckedThumbColor: theme.outline,
  uncheckedTrackColor: theme.surfaceVariant,
  uncheckedBorderColor: theme.outline,
});

interface SwitchProps {
  accessible?: boolean;
  accessibilityLabel?: string;
  containerStyle?: StyleProp<ViewStyle>;
  value: boolean;
  onValueChange?: () => void;
  style?: StyleProp<ViewStyle>;
}

const Switch = ({
  accessible = true,
  accessibilityLabel,
  containerStyle,
  value,
  onValueChange,
  style,
}: SwitchProps) => {
  const theme = useTheme();

  return (
    <Pressable
      accessible={accessible}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={accessible ? 'switch' : undefined}
      accessibilityState={accessible ? { checked: value } : undefined}
      style={containerStyle}
      onPress={onValueChange}
    >
      <View
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        style={[styles.track, style]}
      >
        <RNSwitch
          value={value}
          trackColor={{ false: theme.surfaceVariant, true: theme.primary }}
          thumbColor={value ? theme.onPrimary : theme.outline}
          ios_backgroundColor={theme.surfaceVariant}
        />
      </View>
    </Pressable>
  );
};

export default React.memo(Switch);

const styles = StyleSheet.create({
  track: {
    alignItems: 'center',
    height: 32,
    justifyContent: 'center',
    minWidth: 52,
  },
});
