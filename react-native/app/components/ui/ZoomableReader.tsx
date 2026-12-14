import React, { cloneElement, createContext, forwardRef, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { GestureResponderEvent, LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, Platform, StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView, type NativeGesture } from 'react-native-gesture-handler';
import Animated, { useSharedValue, useAnimatedStyle, useAnimatedReaction, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';

const MAX_SCALE = 4;
// How close to the end of the list counts as being at the bottom
const AT_BOTTOM_THRESHOLD = 20;
// Pinching below the rest scale rubber-bands down to this fraction of it, then snaps back on release
const MIN_RUBBER_BAND_SCALE = 0.8;
// Releasing this close to 1x counts as not zoomed in
const ZOOMED_THRESHOLD = 1.02;
const SETTLE_DURATION = 200;
// A finger that moves further than this is dragging, not tapping
const TAP_MAX_DISTANCE = 10;
// A bigger jump of the pinch's focal point between two frames is a finger lifting or landing
const MAX_FOCAL_STEP = 40;

const clamp = (value: number, min: number, max: number) => {
  'worklet';
  return Math.min(Math.max(value, min), max);
};

// The scale a reader with this columnWidth rests at on a screen this wide: 1x, or less on wide screens
const getRestScale = (width: number, columnWidth?: number) => {
  return columnWidth && width > 0 ? Math.min(1, columnWidth / width) : 1;
};

// The list is laid out wider than the screen by the inverse of its rest scale, so at rest it still
// covers the whole screen and the margins beside the column scroll and tap like the rest of the list.
// Rows centre their content with this much padding on each side (see useZoomableReader's columnPadding).
const getColumnPadding = (width: number, restScale: number) => {
  'worklet';
  return (width / restScale - width) / 2;
};

// Where the list sits below 1x so that its column is centred
const getCentredX = (width: number, scale: number, restScale: number) => {
  'worklet';
  return (width - (width / restScale) * scale) / 2;
};

interface ReaderScrollContextValue {
  // The list's native scroll gesture, so the pinch and pan can run alongside it instead of cancelling it
  nativeGesture: NativeGesture;
  // Android only: the gesture of the list's pull to refresh, which the scroll gesture waits for
  refreshGesture: NativeGesture | null;
  atTop: SharedValue<boolean>;
  atBottom: SharedValue<boolean>;
}
const ReaderScrollContext = createContext<ReaderScrollContextValue | null>(null);

const IsReaderZoomedContext = createContext(false);

// Whether the ZoomableReader around this component is zoomed in (false outside a reader). Rows with their
// own horizontal scroll turn it off while zoomed, so a sideways drag pans the page instead.
export function useIsReaderZoomed() {
  return useContext(IsReaderZoomedContext);
}

const IsReaderScaledContext = createContext(false);

// Whether the ZoomableReader around this component is drawn at any scale other than 1x: mid-pinch,
// zoomed in, or zoomed out (false outside a reader). Row edges only land on whole pixels at 1x, so
// rows that must meet without a seam overlap each other while this is true.
export function useIsReaderScaled() {
  return useContext(IsReaderScaledContext);
}

// Android only. React Native clones a scroll view's refresh control around the native scroll view, so
// this stands in for the refresh control to put a gesture on each of the two: the scroll gesture has to
// sit on the scroll view itself, and once it is active the pull to refresh only sees touches through
// a gesture of its own.
function ReaderRefreshControl({ control, style, children }: { control: React.ReactElement<any>; style?: StyleProp<ViewStyle>; children?: React.ReactElement }) {
  const reader = useContext(ReaderScrollContext);
  if (!reader || !reader.refreshGesture || !children) { return cloneElement(control, { style }, children); }
  return (
    <GestureDetector gesture={reader.refreshGesture}>
      {cloneElement(control, { style }, <GestureDetector gesture={reader.nativeGesture}>{children}</GestureDetector>)}
    </GestureDetector>
  );
}

// Android only: the scroll view KeyboardAwareScrollView renders. KeyboardAwareScrollView and the refresh
// control both wrap the native scroll view in views of their own there, and a scroll gesture attached
// to one of those wrappers cancels every drag as it starts. So the gesture goes on the scroll view here.
const ReaderScrollViewComponent = forwardRef<any, React.ComponentProps<typeof Animated.ScrollView>>((props, ref) => {
  const reader = useContext(ReaderScrollContext);
  const { refreshControl, ...rest } = props;
  if (!reader) { return <Animated.ScrollView ref={ref} {...props} />; }
  if (refreshControl) {
    return <Animated.ScrollView ref={ref} {...rest} refreshControl={<ReaderRefreshControl control={refreshControl as React.ReactElement<any>} />} />;
  }
  return (
    <GestureDetector gesture={reader.nativeGesture}>
      <Animated.ScrollView ref={ref} {...rest} />
    </GestureDetector>
  );
});

// Scroll component for the list inside a ZoomableReader (pass to the list's renderScrollComponent)
export const ZoomableReaderScrollView = forwardRef<any, React.ComponentProps<typeof KeyboardAwareScrollView>>((props, ref) => {
  const reader = useContext(ReaderScrollContext);
  const { onLayout, onContentSizeChange } = props;

  // A list that fits on screen never sends a scroll event, so it would never be reported as at its
  // bottom. Its top and bottom are both in view, so say so from its measurements.
  const viewportHeight = useRef(0);
  const contentHeight = useRef(0);
  const fitsOnScreen = useRef(false);
  const updateFitsOnScreen = useCallback(() => {
    if (!reader || viewportHeight.current <= 0 || contentHeight.current <= 0) { return; }
    const fits = contentHeight.current <= viewportHeight.current;
    if (fits === fitsOnScreen.current) { return; }
    fitsOnScreen.current = fits;
    reader.atBottom.value = fits;
    if (fits) { reader.atTop.value = true; }
  }, [reader]);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    onLayout?.(event);
    viewportHeight.current = event.nativeEvent.layout.height;
    updateFitsOnScreen();
  }, [onLayout, updateFitsOnScreen]);

  const handleContentSizeChange = useCallback((contentWidth: number, nextContentHeight: number) => {
    onContentSizeChange?.(contentWidth, nextContentHeight);
    contentHeight.current = nextContentHeight;
    updateFitsOnScreen();
  }, [onContentSizeChange, updateFitsOnScreen]);

  if (!reader) { return <KeyboardAwareScrollView ref={ref} {...props} />; }
  if (Platform.OS === 'android') {
    return (
      <KeyboardAwareScrollView
        ref={ref}
        {...props}
        ScrollViewComponent={ReaderScrollViewComponent as any}
        onLayout={handleLayout}
        onContentSizeChange={handleContentSizeChange}
      />
    );
  }
  return (
    <GestureDetector gesture={reader.nativeGesture}>
      <KeyboardAwareScrollView ref={ref} {...props} onLayout={handleLayout} onContentSizeChange={handleContentSizeChange} />
    </GestureDetector>
  );
});

interface UseZoomableReaderOptions {
  // Zooms back out when this changes (e.g. a different episode)
  resetKey?: string;
  // Rest zoomed out on screens wider than this (see ZoomableReaderProps.columnWidth)
  columnWidth?: number;
  // Height at the end of the list that doesn't count as content (e.g. a hidden spacer), so the list is
  // at its bottom once everything above it is in view
  bottomOffset?: number;
}

// The wiring between a screen's list and its ZoomableReader:
//   const zoom = useZoomableReader();
//   <ZoomableReader {...zoom.readerProps}>
//     <FlashList {...zoom.listProps} onScroll={zoom.trackScroll} />
//   </ZoomableReader>
// Use isZoomed to turn off whatever overscrolling the list does (pull to refresh, pull for the next episode).
// With a columnWidth, give each row paddingHorizontal: zoom.columnPadding.
export function useZoomableReader({ resetKey, columnWidth, bottomOffset = 0 }: UseZoomableReaderOptions = {}) {
  const [isZoomed, setIsZoomed] = useState(false);
  const { width: windowWidth } = useWindowDimensions();
  // Horizontal padding each row needs to keep its content in the centred column (0 unless the reader
  // rests zoomed out)
  const columnPadding = getColumnPadding(windowWidth, getRestScale(windowWidth, columnWidth));
  const atTop = useSharedValue(true);
  const atBottom = useSharedValue(false);
  // True when the current touch on the reader was a pinch or a drag rather than a tap
  const touchWasGestureRef = useRef(false);

  // Call from the list's onScroll
  const trackScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    atTop.value = contentOffset.y <= 0;
    atBottom.value = contentOffset.y + layoutMeasurement.height >= contentSize.height - bottomOffset - AT_BOTTOM_THRESHOLD;
  }, [bottomOffset]);

  const readerProps = useMemo(() => ({
    atTop,
    atBottom,
    onZoomChange: setIsZoomed,
    resetKey,
    columnWidth,
    touchWasGestureRef,
  }), [resetKey, columnWidth]);

  const listProps = useMemo(() => ({
    renderScrollComponent: ZoomableReaderScrollView as any,
    // No overscroll while zoomed, so the ends of the list move the zoomed page instead
    bounces: !isZoomed,
    scrollEventThrottle: 16,
  }), [isZoomed]);

  return { readerProps, listProps, trackScroll, isZoomed, touchWasGestureRef, columnPadding };
}

interface ZoomableReaderProps {
  children: React.ReactNode;
  // Whether the list is scrolled to its top / bottom. While zoomed, the scaled list is taller than the
  // screen, so dragging past these ends moves the list itself to bring its first and last rows into view.
  atTop: SharedValue<boolean>;
  atBottom: SharedValue<boolean>;
  onZoomChange?: (isZoomed: boolean) => void;
  // Zooms back out when this changes (e.g. a different episode)
  resetKey?: string;
  // On screens wider than this (tablets, phones in landscape) the reader rests zoomed out, as a centred
  // column of this width instead of filling the screen. Pinching in still reaches full width.
  // Without it the reader rests at 1x.
  columnWidth?: number;
  // Set to true while the current touch is a pinch or a drag (a second finger landed, or the finger moved),
  // and back to false when the next touch starts. Tap handlers inside the reader check it on press, so
  // zooming and panning never count as a tap.
  touchWasGestureRef?: React.MutableRefObject<boolean>;
}

// Pinch to zoom for a whole vertical list: the list is scaled as one piece and stays zoomed while it
// scrolls. Vertical drags remain the list's own scroll; horizontal drags pan the zoomed list.
// With a columnWidth, the list rests below 1x on wide screens, as a centred column whose margins are
// still part of the list.
export function ZoomableReader({ children, atTop, atBottom, onZoomChange, resetKey, columnWidth, touchWasGestureRef }: ZoomableReaderProps) {
  const [isZoomed, setIsZoomed] = useState(false);

  // The reader fills the window's width, so its first frame can already be at the rest scale. Waiting
  // for onLayout would show a frame at 1x first. (Shared values only read these on mount; onLayout
  // takes over from there.)
  const { width: windowWidth } = useWindowDimensions();
  const initialRestScale = getRestScale(windowWidth, columnWidth);

  const width = useSharedValue(windowWidth);
  const height = useSharedValue(0);
  const scale = useSharedValue(initialRestScale);
  // The scale the reader starts at and settles back to: 1x, or less on wide screens
  const restScale = useSharedValue(initialRestScale);
  const translateX = useSharedValue(getCentredX(windowWidth, initialRestScale, initialRestScale));
  const translateY = useSharedValue(0);
  const lastFocalX = useSharedValue(0);

  // Follows the scale itself, so it is also true during a pinch and while the reader settles
  const [isScaled, setIsScaled] = useState(initialRestScale !== 1);
  useAnimatedReaction(
    () => scale.value !== 1,
    (scaled, previous) => {
      if (scaled !== previous) { scheduleOnRN(setIsScaled, scaled); }
    },
  );

  const handleZoomChange = useCallback((zoomed: boolean) => {
    setIsZoomed(zoomed);
    onZoomChange?.(zoomed);
  }, [onZoomChange]);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width: nextWidth, height: nextHeight } = event.nativeEvent.layout;
    const widthChanged = nextWidth !== width.value;
    width.value = nextWidth;
    height.value = nextHeight;
    if (!widthChanged) { return; }

    // First layout or a rotation: go straight to the rest scale for this width
    const nextRestScale = getRestScale(nextWidth, columnWidth);
    restScale.value = nextRestScale;
    scale.value = nextRestScale;
    translateX.value = getCentredX(nextWidth, nextRestScale, nextRestScale);
    translateY.value = 0;
    handleZoomChange(false);
  }, [handleZoomChange, columnWidth]);

  // Plain touch events bubble up from every row, whichever component ends up handling the press
  const touchStart = useRef({ x: 0, y: 0 });
  const handleTouchStart = useCallback((event: GestureResponderEvent) => {
    if (!touchWasGestureRef) { return; }
    if (event.nativeEvent.touches.length > 1) {
      touchWasGestureRef.current = true;
      return;
    }
    touchWasGestureRef.current = false;
    touchStart.current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
  }, [touchWasGestureRef]);

  const handleTouchMove = useCallback((event: GestureResponderEvent) => {
    if (!touchWasGestureRef || touchWasGestureRef.current) { return; }
    const dx = event.nativeEvent.pageX - touchStart.current.x;
    const dy = event.nativeEvent.pageY - touchStart.current.y;
    if (event.nativeEvent.touches.length > 1 || Math.hypot(dx, dy) > TAP_MAX_DISTANCE) {
      touchWasGestureRef.current = true;
    }
  }, [touchWasGestureRef]);

  useEffect(() => {
    scale.value = withTiming(restScale.value, { duration: SETTLE_DURATION });
    translateX.value = withTiming(getCentredX(width.value, restScale.value, restScale.value), { duration: SETTLE_DURATION });
    translateY.value = withTiming(0, { duration: SETTLE_DURATION });
    handleZoomChange(false);
  }, [resetKey]);

  // On Android the two are set up the way gesture handler's own ScrollView and RefreshControl are
  const refreshGesture = useMemo(() => {
    return Platform.OS === 'android' ? Gesture.Native().disallowInterruption(true).shouldCancelWhenOutside(false) : null;
  }, []);
  const nativeGesture = useMemo(() => {
    if (!refreshGesture) { return Gesture.Native(); }
    return Gesture.Native().disallowInterruption(true).shouldCancelWhenOutside(false).requireExternalGestureToFail(refreshGesture);
  }, [refreshGesture]);
  const scrollContext = useMemo(() => ({ nativeGesture, refreshGesture, atTop, atBottom }), [nativeGesture, refreshGesture, atTop, atBottom]);

  const gesture = useMemo(() => {
    // The list scales from its top left corner. Above 1x, translations run from 0 down to (negative)
    // limits, shifted left by the scaled column padding so the column's edges, not the margins', stop
    // at the screen's. Below 1x the column is narrower than the screen, so it is held centred.
    const getTranslateBounds = (forScale: number) => {
      'worklet';
      if (forScale < 1) {
        const centredX = getCentredX(width.value, forScale, restScale.value);
        return { minX: centredX, maxX: centredX, minY: 0, maxY: 0 };
      }
      const scaledPadding = getColumnPadding(width.value, restScale.value) * forScale;
      return {
        minX: width.value - width.value * forScale - scaledPadding,
        maxX: -scaledPadding,
        minY: height.value - height.value * forScale,
        maxY: 0,
      };
    };

    const pinch = Gesture.Pinch()
      .simultaneousWithExternalGesture(nativeGesture)
      .onStart((e) => {
        lastFocalX.value = e.focalX;
      })
      .onChange((e) => {
        // The focal point jumps when a finger lifts or lands; that is not the fingers moving sideways.
        // (numberOfPointers can't tell us: iOS reports 0 for pinch events.)
        const focalDeltaX = Math.abs(e.focalX - lastFocalX.value) > MAX_FOCAL_STEP ? 0 : e.focalX - lastFocalX.value;

        const nextScale = clamp(scale.value * e.scaleChange, restScale.value * MIN_RUBBER_BAND_SCALE, MAX_SCALE);
        const factor = nextScale / scale.value;
        // Keep the point under the fingers in place, and follow the fingers sideways (the list's own
        // scroll follows them vertically)
        let nextX = e.focalX - (e.focalX - translateX.value) * factor + focalDeltaX;
        let nextY = e.focalY - (e.focalY - translateY.value) * factor;
        if (nextScale >= restScale.value) {
          const bounds = getTranslateBounds(nextScale);
          nextX = clamp(nextX, bounds.minX, bounds.maxX);
          nextY = clamp(nextY, bounds.minY, bounds.maxY);
        }
        translateX.value = nextX;
        translateY.value = nextY;
        scale.value = nextScale;
        lastFocalX.value = e.focalX;
      })
      .onEnd(() => {
        const zoomed = scale.value >= ZOOMED_THRESHOLD;
        // Past the rubber band snaps back to the rest scale, and a hair over 1x snaps to 1x.
        // Anywhere between the rest scale and 1x stays where it was released.
        let settleScale: number | null = null;
        if (scale.value < restScale.value) {
          settleScale = restScale.value;
        } else if (scale.value >= 1 && !zoomed) {
          settleScale = 1;
        }
        if (settleScale !== null) {
          scale.value = withTiming(settleScale, { duration: SETTLE_DURATION });
          translateX.value = withTiming(getCentredX(width.value, settleScale, restScale.value), { duration: SETTLE_DURATION });
          translateY.value = withTiming(0, { duration: SETTLE_DURATION });
        }
        scheduleOnRN(handleZoomChange, zoomed);
      });

    const pan = Gesture.Pan()
      .enabled(isZoomed)
      .maxPointers(1)
      .simultaneousWithExternalGesture(nativeGesture)
      .onChange((e) => {
        const bounds = getTranslateBounds(scale.value);
        translateX.value = clamp(translateX.value + e.changeX, bounds.minX, bounds.maxX);
        // Vertical drags scroll the list. Only at its ends, where there is nothing left to scroll, do
        // they move the zoomed list so its first and last rows can be reached.
        if ((atTop.value && e.changeY > 0) || (atBottom.value && e.changeY < 0)) {
          translateY.value = clamp(translateY.value + e.changeY, bounds.minY, bounds.maxY);
        }
      });

    return Gesture.Simultaneous(pinch, pan);
  }, [isZoomed, nativeGesture, handleZoomChange, atTop, atBottom]);

  const contentStyle = useAnimatedStyle(() => ({
    // Below 1x the list is laid out taller than the screen, so it still fills it once scaled down
    height: height.value > 0 ? height.value / Math.min(scale.value, 1) : `${100 / Math.min(scale.value, 1)}%`,
    // Wider than the screen when the rest scale is below 1x, so the margins are part of the list
    width: width.value / restScale.value,
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  return (
    <GestureHandlerRootView style={styles.container}>
      <ReaderScrollContext.Provider value={scrollContext}>
        <GestureDetector gesture={gesture}>
          <View
            style={styles.clip}
            collapsable={false}
            onLayout={handleLayout}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
          >
            <Animated.View style={[styles.content, contentStyle]}>
              <IsReaderZoomedContext.Provider value={isZoomed}>
                <IsReaderScaledContext.Provider value={isScaled}>
                  {children}
                </IsReaderScaledContext.Provider>
              </IsReaderZoomedContext.Provider>
            </Animated.View>
          </View>
        </GestureDetector>
      </ReaderScrollContext.Provider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  clip: {
    flex: 1,
    overflow: 'hidden',
  },
  content: {
    transformOrigin: 'top left',
  },
});
