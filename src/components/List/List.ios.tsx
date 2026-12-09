import React, { ReactElement, ReactNode } from 'react';
import {
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  View,
  ViewStyle,
} from 'react-native';
import MaterialIcon from '@react-native-vector-icons/material-design-icons';

import { ThemeColors } from '@theme/types';
import { ListSlot, ListSlotContent } from './ListSlot';

const Section = ({ children }: { children: ReactNode }) => (
  <View style={styles.listSection}>{children}</View>
);

const SubHeader = ({
  children,
  theme,
}: {
  children: ReactNode;
  theme: ThemeColors;
}) => (
  <Text
    accessibilityRole="header"
    numberOfLines={1}
    style={[styles.subHeader, { color: theme.primary }]}
  >
    {children}
  </Text>
);

interface ItemProps {
  title: string;
  description?: string | null;
  icon?: string;
  left?: ReactElement;
  right?: ListSlotContent;
  onPress?: () => void;
  theme: ThemeColors;
  disabled?: boolean;
}

const Item: React.FC<ItemProps> = ({
  title,
  description,
  icon,
  left,
  right,
  onPress,
  theme,
  disabled,
}) => {
  const headlineColor = disabled ? theme.onSurfaceDisabled : theme.onSurface;
  const supportingColor = disabled
    ? theme.onSurfaceDisabled
    : theme.onSurfaceVariant;
  const iconColor = disabled ? theme.onSurfaceDisabled : theme.primary;
  const pressable = !!onPress && !disabled;
  const leading = left ?? icon;

  return (
    <Pressable
      accessibilityLabel={description ? `${title}, ${description}` : title}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityState={onPress ? { disabled: !!disabled } : undefined}
      disabled={!pressable}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        description ? styles.twoLineItem : styles.oneLineItem,
        pressed && pressable && { backgroundColor: theme.rippleColor },
      ]}
    >
      {leading ? (
        <View style={styles.leading}>
          <ListSlot content={leading} color={iconColor} />
        </View>
      ) : null}
      <View style={styles.body}>
        <Text style={[styles.title, { color: headlineColor }]}>{title}</Text>
        {description ? (
          <Text style={[styles.description, { color: supportingColor }]}>
            {description}
          </Text>
        ) : null}
      </View>
      {right ? (
        <View style={styles.trailing}>
          <ListSlot content={right} color={iconColor} />
        </View>
      ) : null}
    </Pressable>
  );
};

const Divider = ({ theme }: { theme: ThemeColors }) => (
  <View style={[styles.divider, { backgroundColor: theme.outlineVariant }]} />
);

const InfoItem = ({
  title,
  theme,
  style,
}: {
  title: string;
  theme: ThemeColors;
  style?: StyleProp<ViewStyle>;
}) => (
  <View style={[styles.infoCtn, style]}>
    <MaterialIcon
      size={20}
      color={theme.primary}
      name={'information-outline'}
    />
    <Text style={[styles.infoMsg, { color: theme.onSurfaceVariant }]}>
      {title}
    </Text>
  </View>
);

interface ColorItemProps {
  title: string;
  color: string;
  theme: ThemeColors;
  onPress: () => void;
}

const ColorItem = ({ title, color, theme, onPress }: ColorItemProps) => (
  <Item
    title={title}
    description={color.toUpperCase()}
    right={
      <View
        style={[
          styles.colorSwatch,
          { backgroundColor: color, borderColor: theme.outlineVariant },
        ]}
      />
    }
    onPress={onPress}
    theme={theme}
  />
);

export default {
  Section,
  SubHeader,
  Item,
  Divider,
  InfoItem,
  ColorItem,
};

const styles = StyleSheet.create({
  body: {
    flex: 1,
    justifyContent: 'center',
  },
  colorSwatch: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    height: 24,
    width: 24,
  },
  description: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 2,
  },
  divider: {
    height: 1,
  },
  infoCtn: {
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  infoMsg: {
    fontSize: 12,
    marginTop: 12,
  },
  leading: {
    marginEnd: 16,
  },
  listSection: {
    flex: 1,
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
  subHeader: {
    fontSize: 14,
    letterSpacing: 0.25,
    lineHeight: 20,
    paddingHorizontal: 16,
    paddingVertical: 13,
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
