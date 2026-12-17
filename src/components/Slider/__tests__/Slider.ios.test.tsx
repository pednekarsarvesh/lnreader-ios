import { act, fireEvent, render, screen } from '@testing-library/react-native';

import Slider from '../Slider.ios';

jest.mock('@hooks/persisted', () => ({
  useTheme: () => ({
    primary: '#6750a4',
    onPrimary: '#ffffff',
    secondaryContainer: '#e8def8',
    onSecondaryContainer: '#1d192b',
    onSurface: '#1d1b20',
    surfaceVariant: '#e7e0ec',
  }),
}));

describe('Slider.ios', () => {
  it('commits the dragged value on responder termination and refuses termination requests', () => {
    const onValueChange = jest.fn();
    const onSlidingComplete = jest.fn();

    render(
      <Slider
        testID="ios-slider"
        value={10}
        min={0}
        max={100}
        step={5}
        onValueChange={onValueChange}
        onSlidingComplete={onSlidingComplete}
      />,
    );

    const slider = screen.getByTestId('ios-slider');

    expect(slider.props.onResponderTerminationRequest()).toBe(false);

    fireEvent(slider, 'layout', {
      nativeEvent: { layout: { width: 200, height: 40, x: 0, y: 0 } },
    });

    act(() => {
      slider.props.onResponderGrant({ nativeEvent: { locationX: 100 } });
      slider.props.onResponderMove({ nativeEvent: { locationX: 100 } });
      slider.props.onResponderTerminate({ nativeEvent: { locationX: 100 } });
    });

    expect(onValueChange).toHaveBeenCalledWith(50);
    expect(onSlidingComplete).toHaveBeenCalledWith(50);
  });

  it('supports VoiceOver increment and decrement accessibility actions', () => {
    const onValueChange = jest.fn();
    const onSlidingComplete = jest.fn();

    const { rerender } = render(
      <Slider
        testID="ios-slider"
        value={10}
        min={0}
        max={20}
        step={5}
        onValueChange={onValueChange}
        onSlidingComplete={onSlidingComplete}
      />,
    );

    const slider = screen.getByTestId('ios-slider');
    expect(slider.props.accessibilityRole).toBe('adjustable');
    expect(slider.props.accessibilityActions).toEqual([
      { name: 'increment' },
      { name: 'decrement' },
    ]);

    act(() => {
      slider.props.onAccessibilityAction({
        nativeEvent: { actionName: 'increment' },
      });
    });

    expect(onValueChange).toHaveBeenLastCalledWith(15);
    expect(onSlidingComplete).toHaveBeenLastCalledWith(15);

    rerender(
      <Slider
        testID="ios-slider"
        value={15}
        min={0}
        max={20}
        step={5}
        onValueChange={onValueChange}
        onSlidingComplete={onSlidingComplete}
      />,
    );

    act(() => {
      screen.getByTestId('ios-slider').props.onAccessibilityAction({
        nativeEvent: { actionName: 'decrement' },
      });
    });

    expect(onValueChange).toHaveBeenLastCalledWith(10);
    expect(onSlidingComplete).toHaveBeenLastCalledWith(10);

    rerender(
      <Slider
        testID="ios-slider"
        value={10}
        min={0}
        max={20}
        step={5}
        onValueChange={onValueChange}
        onSlidingComplete={onSlidingComplete}
      />,
    );

    act(() => {
      screen.getByTestId('ios-slider').props.onAccessibilityAction({
        nativeEvent: { actionName: 'decrement' },
      });
    });

    expect(onValueChange).toHaveBeenLastCalledWith(5);
    expect(onSlidingComplete).toHaveBeenLastCalledWith(5);
  });

  it('ignores accessibility actions when disabled', () => {
    const onValueChange = jest.fn();
    const onSlidingComplete = jest.fn();

    render(
      <Slider
        testID="ios-slider"
        disabled
        value={10}
        min={0}
        max={20}
        step={5}
        onValueChange={onValueChange}
        onSlidingComplete={onSlidingComplete}
      />,
    );

    const slider = screen.getByTestId('ios-slider');
    act(() => {
      slider.props.onAccessibilityAction({
        nativeEvent: { actionName: 'increment' },
      });
    });

    expect(onValueChange).not.toHaveBeenCalled();
    expect(onSlidingComplete).not.toHaveBeenCalled();
  });
});
