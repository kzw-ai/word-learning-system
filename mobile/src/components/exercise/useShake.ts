import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated } from 'react-native';

/** 选错时左右晃一下（同网页的 shake）。wrong 从假变真时晃，一出来就是真的不晃；开着「减弱动态效果」不晃 */
export const useShake = (wrong: boolean) => {
  const [x] = useState(() => new Animated.Value(0));
  const before = useRef(wrong);
  useEffect(() => {
    const now = wrong && !before.current;
    before.current = wrong;
    if (!now) return;
    let gone = false;
    let shaking: Animated.CompositeAnimation | null = null;
    void AccessibilityInfo.isReduceMotionEnabled().catch(() => false).then(still => {
      if (gone || still) return;
      shaking = Animated.sequence([-7, 7, -7, 7, 0].map(toValue => Animated.timing(x, { toValue, duration: 76, useNativeDriver: true })));
      shaking.start();
    });
    return () => {
      gone = true;
      shaking?.stop();
      x.setValue(0);
    };
  }, [wrong, x]);
  return { transform: [{ translateX: x }] };
};
