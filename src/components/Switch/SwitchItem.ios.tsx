import React from 'react';
import {
  Switch as RNSwitch,
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  View,
  ViewStyle,
} from 'react-native';
import { ThemeColors } from '@theme/types';
import { ListSlot } from '../List/ListSlot';

interface SwitchItemProps {
  value: boolean;
  label: string;
  description?: string;
  icon?: string;
  descriptionNumberOfLines?: number;
  onPress: () => void;
  onLongPress?: () => void;
  theme: ThemeColors;
  style?: StyleProp<ViewStyle>;
}

const SwitchItem: React.FC<SwitchItemProps> = ({
  label,
  description,
  icon,
  descriptionNumberOfLines,
  onPress,
  onLongPress,
  theme,
  value,
  style,
}) => (
  <Pressable
    accessibilityLabel={label}
    accessibilityHint={description}
    accessibilityRole="switch"
    accessibilityState={{ checked: value }}
    style={({ pressed }) => [
      styles.row,
      description ? styles.twoLineItem : styles.oneLineItem,
      pressed && { backgroundColor: theme.rippleColor },
      style,
    ]}
    onPress={onPress}
    onLongPress={onLongPress}
  >
    {icon ? (
      <View style={styles.leading}>
        <ListSlot content={icon} color={theme.primary} />
      </View>
    ) : null}
    <View style={styles.body}>
      <Text style={[styles.title, { color: theme.onSurface }]}>{label}</Text>
      {description ? (
        <Text
          numberOfLines={descriptionNumberOfLines}
          style={[styles.description, { color: theme.onSurfaceVariant }]}
        >
          {description}
        </Text>
      ) : null}
    </View>
    <View
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={styles.trailing}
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

export default SwitchItem;

const styles = StyleSheet.create({
  body: {
    flex: 1,
    justifyContent: 'center',
  },
  description: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 2,
  },
  leading: {
    marginEnd: 16,
  },
  oneLineItem: {
    minHeight: 56,
  },
  row: {
    alignItems: 'center',
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  title: {
    fontSize: 16,
    lineHeight: 24,
  },
  trailing: {
    marginStart: 16,
  },
  twoLineItem: {
    minHeight: 72,
  },
});
