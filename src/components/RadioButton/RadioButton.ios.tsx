import React from 'react';
import {
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  TextStyle,
  View,
  ViewStyle,
} from 'react-native';
import MaterialCommunityIcons from '@react-native-vector-icons/material-design-icons';
import { ThemeColors } from '../../theme/types';

interface Props {
  label: string;
  status: boolean;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  labelStyle?: StyleProp<TextStyle>;
  theme: ThemeColors;
}

export const RadioButton: React.FC<Props> = ({
  label,
  status,
  onPress,
  style,
  labelStyle,
  theme,
}) => (
  <Pressable
    accessibilityLabel={label}
    accessibilityRole="radio"
    accessibilityState={{ checked: status }}
    style={({ pressed }) => [
      styles.pressable,
      pressed && { backgroundColor: theme.rippleColor },
      style,
    ]}
    onPress={onPress}
  >
    <View
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={styles.radioContainer}
    >
      <MaterialCommunityIcons
        name={status ? 'radiobox-marked' : 'radiobox-blank'}
        size={24}
        color={status ? theme.primary : theme.onSurfaceVariant}
      />
    </View>
    <Text style={[styles.label, labelStyle, { color: theme.onSurface }]}>
      {label}
    </Text>
  </Pressable>
);

const styles = StyleSheet.create({
  label: {
    flexShrink: 1,
    marginStart: 12,
  },
  pressable: {
    alignItems: 'center',
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  radioContainer: {
    alignItems: 'center',
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
});
