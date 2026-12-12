import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useSyncExternalStore } from "react";
import { AccessibilityInfo, Animated, Easing, Platform } from "react-native";
import type { ThreadGroup } from "../shared/project";

// "Arcade" pixel art, 16-unit grid scaled 1.5x into a 24x24 viewBox. At 16 px each art pixel
// is one screen pixel. The fills are baked in: Icon draws { svg } with react-native-svg's
// SvgXml, which only uses `color` for `currentColor`, so these colors are kept as they are.
function pixelSvg(paths: string): string {
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" shape-rendering="crispEdges">' +
    `<g transform="scale(1.5)">${paths}</g></svg>`
  );
}

const ARCADE_SVG: Record<ThreadGroup, string> = {
  working: pixelSvg(
    '<path fill="#EE8042" d="M3 2H13V4H12V6H11V7H10V9H11V10H12V12H13V14H3V12H4V10H5V9H6V7H5V6H4V4H3Z"/>' +
      '<path fill="#984425" d="M5 4H11V6H10V7H9V9H10V10H11V12H5V10H6V9H7V7H6V6H5Z"/>' +
      '<path fill="#FFCB78" d="M5 5H11V6H10V7H9V8H7V7H6V6H5ZM7 9H9V10H10V11H11V12H5V11H6V10H7Z"/>' +
      '<path fill="#FFD492" d="M4 2H7V3H4ZM4 12H7V13H4Z"/>',
  ),
  waiting: pixelSvg(
    '<path fill="#C399F6" d="M5 1H11V2H12V3H13V7H12V8H11V9H10V10H9V11H6V9H7V8H8V7H9V6H10V4H6V5H5V6H3V3H4V2H5ZM6 12H9V15H6Z"/>' +
      '<path fill="#E4CCFF" d="M5 1H8V2H5ZM4 2H5V3H4ZM6 12H7V13H6Z"/>',
  ),
  idle: pixelSvg(
    '<path fill="#8D8D93" d="M3 3H13V6H12V7H11V8H10V9H9V10H8V11H13V13H3V10H4V9H5V8H6V7H7V6H8V5H3Z"/>' +
      '<path fill="#B1B1B5" d="M4 3H6V4H4ZM10 11H12V12H10Z"/>',
  ),
  resolved: pixelSvg(
    '<path fill="#7CE19A" d="M1 8H4V9H5V10H6V9H7V8H8V7H9V6H10V5H11V4H13V7H12V8H11V9H10V10H9V11H8V12H7V13H6V14H4V13H3V12H2V11H1Z"/>' +
      '<path fill="#C0FFD2" d="M1 8H3V9H1ZM11 4H12V5H11ZM13 1H14V2H13ZM12 2H13V3H12ZM14 2H15V3H14ZM13 3H14V4H13Z"/>',
  ),
};

const CYCLE_MS = 3200;

// Keyframes as one easing curve over the whole cycle. The native driver bakes a timing's easing
// into frames but drops an interpolation's easing, so per-segment easing has to live here.
function keyframes(stops: [at: number, value: number][], ease: (t: number) => number) {
  return (t: number) => {
    for (let i = 1; i < stops.length; i += 1) {
      const [t0, v0] = stops[i - 1];
      const [t1, v1] = stops[i];
      if (t <= t1) return t1 === t0 ? v1 : v0 + (v1 - v0) * ease((t - t0) / (t1 - t0));
    }
    return stops[stops.length - 1][1];
  };
}

// One looping driver per animated state, shared by every icon in that state so they move in step.
class SharedLoop {
  readonly value = new Animated.Value(0);
  private users = 0;
  private loop: Animated.CompositeAnimation | null = null;

  constructor(private readonly easing: (t: number) => number) {}

  acquire() {
    this.users += 1;
    if (this.loop) return;
    this.value.setValue(0);
    this.loop = Animated.loop(
      Animated.timing(this.value, {
        toValue: 1,
        duration: CYCLE_MS,
        easing: this.easing,
        useNativeDriver: Platform.OS !== "web",
      }),
    );
    this.loop.start();
  }

  release() {
    this.users -= 1;
    if (this.users > 0 || !this.loop) return;
    this.loop.stop();
    this.loop = null;
    this.value.setValue(0);
  }
}

// Hourglass: hold upright, flip to 180, hold, flip to 360, hold.
const flip = new SharedLoop(
  keyframes(
    [[0, 0], [0.17, 0], [0.43, 0.5], [0.67, 0.5], [0.93, 1], [1, 1]],
    Easing.bezier(0.58, 0, 0.42, 1),
  ),
);
const flipRotate = flip.value.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });

// Question mark: 0.66 -> 1 -> 0.66, then hold.
const pulse = new SharedLoop(
  keyframes([[0, 0], [0.44, 1], [0.88, 0], [1, 0]], Easing.bezier(0.42, 0, 0.58, 1)),
);
const pulseOpacity = pulse.value.interpolate({ inputRange: [0, 1], outputRange: [0.66, 1] });

const LOOPS: Partial<Record<ThreadGroup, SharedLoop>> = { working: flip, waiting: pulse };

// The system reduce-motion setting, read once and kept current while anything listens.
let reduceMotion = false;
const reduceMotionListeners = new Set<() => void>();
let reduceMotionSubscription: { remove(): void } | null = null;

function setReduceMotion(value: boolean) {
  if (value === reduceMotion) return;
  reduceMotion = value;
  reduceMotionListeners.forEach((listener) => listener());
}

function subscribeReduceMotion(listener: () => void) {
  reduceMotionListeners.add(listener);
  if (!reduceMotionSubscription) {
    try {
      reduceMotionSubscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
      AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion, () => {});
    } catch {
      reduceMotionSubscription = null;
    }
  }
  return () => {
    reduceMotionListeners.delete(listener);
    if (reduceMotionListeners.size === 0 && reduceMotionSubscription) {
      reduceMotionSubscription.remove();
      reduceMotionSubscription = null;
    }
  };
}

function useReduceMotion(): boolean {
  return useSyncExternalStore(subscribeReduceMotion, () => reduceMotion, () => reduceMotion);
}

export function ThreadStatusIcon(props: { group: ThreadGroup; size?: number }) {
  const { group, size = 16 } = props;
  const reduce = useReduceMotion();
  const loop = reduce ? undefined : LOOPS[group];

  useEffect(() => {
    if (!loop) return;
    loop.acquire();
    return () => loop.release();
  }, [loop]);

  return (
    <Animated.View
      style={{
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
        opacity: loop === pulse ? pulseOpacity : 1,
        transform: loop === flip ? [{ rotate: flipRotate }] : [],
      }}
    >
      <Icon icon={{ svg: ARCADE_SVG[group] }} size={size} />
    </Animated.View>
  );
}
