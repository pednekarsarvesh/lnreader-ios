import { ComponentProps, ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import MaterialIcon from '@react-native-vector-icons/material-design-icons';

type MaterialDesignIconName = ComponentProps<typeof MaterialIcon>['name'];

export type ListSlotContent = string | ReactElement;

export const ListSlot = ({
  content,
  color,
}: {
  content: ListSlotContent;
  color: string;
}) => (
  <View style={styles.slot}>
    {typeof content === 'string' ? (
      <MaterialIcon
        color={color}
        name={content as MaterialDesignIconName}
        size={24}
      />
    ) : (
      content
    )}
  </View>
);

const styles = StyleSheet.create({
  slot: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 24,
    minWidth: 24,
  },
});
