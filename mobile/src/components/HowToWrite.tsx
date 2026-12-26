import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Dimensions, StyleSheet, View } from 'react-native';
import Panel from './Panel';
import StrokeOrderAnimation from './StrokeOrderAnimation';
import Text from './Text';
import WatchAgain from './WatchAgain';
import { loadCharacterData } from '@/lib/strokeData';
import { BUTTON_HEIGHT, ios, textStyle, tidyText, useScreenClass } from '@/theme';

/** 屏幕底部被主按钮挡住的高度，大约 */
const COVERED = BUTTON_HEIGHT + 24;

/**
 * 没有字页的单字词（三、四级的，和一、二级里这个字以前学过的）：在词页的释义下面写一遍给学习者看（同网页 WordBlocks 的 HowToWrite）。
 * 露出来了才开始写：矮屏上要往下滚，提前写完就看不到了。笔画取不到时整块不显示。换了词要重新来：用的地方给 key={word.id}
 */
export default function HowToWrite({ character }: { character: string }) {
  const { short } = useScreenClass();
  const panel = useRef<ComponentRef<typeof View>>(null);
  const [strokes, setStrokes] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [seen, setSeen] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadCharacterData(character).then(
      data => { if (!cancelled) setStrokes(data.strokes.length); },
      () => { if (!cancelled) setFailed(true); },
    );
    return () => { cancelled = true; };
  }, [character]);

  // 隔一会儿量一次露出来多少，露出七成就开始写、不再量
  useEffect(() => {
    if (seen || failed) return;
    const timer = setInterval(() => {
      panel.current?.measureInWindow((_x, y, _width, height) => {
        if (height > 0 && y + height * 0.7 < Dimensions.get('window').height - COVERED) setSeen(true);
      });
    }, 300);
    return () => clearInterval(timer);
  }, [seen, failed]);

  if (failed) return null;
  return (
    <View ref={panel} collapsable={false}>
      <Panel style={styles.panel}>
        <StrokeOrderAnimation character={character} size={short ? 128 : 150} bare autoPlay={seen} round={round} />
        <View style={styles.text}>
          <Text style={styles.title} accessibilityRole="header" {...tidyText}>How to write it</Text>
          {strokes !== null && <Text style={styles.count}>{strokes === 1 ? '1 stroke' : `${strokes} strokes`}</Text>}
          <WatchAgain style={styles.again} onPress={() => { setSeen(true); setRound(n => n + 1); }} />
        </View>
      </Panel>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 16, flexDirection: 'row', alignItems: 'center', gap: 16 },
  text: { flex: 1, minWidth: 0, alignItems: 'flex-start' },
  title: { ...textStyle.lead, lineHeight: 26, fontWeight: '600' },
  count: { ...textStyle.note, color: ios.secondary, marginTop: 2 },
  again: { marginTop: 6, marginLeft: -16 },
});
