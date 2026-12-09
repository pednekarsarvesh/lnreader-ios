import { Platform, ToastAndroid } from 'react-native';
import { emitToast } from './toastBridge';

export const showToast = (...message: string[]) => {
  const text = message.join(' ');
  if (Platform.OS === 'android') {
    ToastAndroid.show(text, ToastAndroid.SHORT);
  } else {
    emitToast(text);
  }
  if (__DEV__) {
    // oxlint-disable-next-line no-console
    console.trace('Toast: ', message);
  }
};
