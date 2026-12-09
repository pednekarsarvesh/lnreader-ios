type ToastListener = (message: string) => void;

const listeners = new Set<ToastListener>();

export const subscribeToasts = (listener: ToastListener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const emitToast = (message: string) => {
  listeners.forEach(listener => listener(message));
};
