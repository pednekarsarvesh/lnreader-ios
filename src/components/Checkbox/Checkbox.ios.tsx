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
import { getString } from '@i18n/translations';

import { ThemeColors } from '../../theme/types';

interface CheckboxProps {
  label: string;
  status: boolean | 'indeterminate' | 'excluded';
  onPress?: () => void;
  disabled?: boolean;
  theme: ThemeColors;
  viewStyle?: StyleProp<ViewStyle>;
  labelStyle?: StyleProp<TextStyle>;
  description?: string;
  descriptionStyle?: StyleProp<TextStyle>;
}

export const Checkbox: React.FC<CheckboxProps> = ({
  label,
  status,
  theme,
  disabled,
  onPress,
  viewStyle,
  labelStyle,
  description,
  descriptionStyle,
}) => {
  const iconName =
    status === 'excluded'
      ? 'close-box'
      : status === 'indeterminate'
        ? 'minus-box'
        : status
          ? 'checkbox-marked'
          : 'checkbox-blank-outline';

  const iconColor = disabled
    ? theme.onSurfaceDisabled
    : status === false
      ? theme.onSurfaceVariant
      : theme.primary;

  return (
    <Pressable
      accessibilityHint={description}
      accessibilityLabel={
        status === 'excluded'
          ? getString('common.excludedItem', { name: label })
          : label
      }
      accessibilityRole="checkbox"
      accessibilityState={{
        checked: status === 'indeterminate' ? 'mixed' : status === true,
        disabled,
      }}
      style={({ pressed }) => [
        styles.pressable,
        pressed && !disabled && { backgroundColor: theme.rippleColor },
        viewStyle,
      ]}
      onPress={onPress}
      disabled={disabled}
    >
      <View pointerEvents="none" style={styles.checkboxContainer}>
        <MaterialCommunityIcons name={iconName} color={iconColor} size={24} />
      </View>
      <View style={styles.textContainer}>
        <Text
          style={[
            styles.defaultLabel,
            { color: disabled ? theme.onSurfaceDisabled : theme.onSurface },
            labelStyle,
          ]}
        >
          {label}
        </Text>
        {description ? (
          <Text
            style={[
              styles.description,
              {
                color: disabled
                  ? theme.onSurfaceDisabled
                  : theme.onSurfaceVariant,
              },
              descriptionStyle,
            ]}
          >
            {description}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
};

interface SortItemProps {
  label: string;
  status?: string;
  onPress: () => void;
  theme: ThemeColors;
}

export const SortItem = ({ label, status, onPress, theme }: SortItemProps) => (
  <Pressable
    style={({ pressed }) => [
      styles.pressable,
      styles.sortItem,
      pressed && { backgroundColor: theme.rippleColor },
    ]}
    onPress={onPress}
  >
    {status ? (
      <MaterialCommunityIcons
        name={status === 'asc' ? 'arrow-up' : 'arrow-down'}
        color={theme.primary}
        size={21}
        style={styles.icon}
      />
    ) : null}
    <Text style={{ color: theme.onSurface }}>{label}</Text>
  </Pressable>
);

const styles = StyleSheet.create({
  checkboxContainer: {
    alignItems: 'center',
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  defaultLabel: {
    flexShrink: 1,
  },
  description: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },
  icon: {
    alignSelf: 'center',
    position: 'absolute',
    start: 24,
  },
  pressable: {
    alignItems: 'center',
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  sortItem: { paddingStart: 64, paddingVertical: 16 },
  textContainer: {
    flex: 1,
    justifyContent: 'center',
    marginStart: 12,
  },
});
