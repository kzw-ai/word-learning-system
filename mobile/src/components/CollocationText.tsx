// 源文件：components/CollocationText.tsx（网页版）
import { Fragment, type ReactNode } from 'react';
import { StyleSheet, Text, type TextStyle } from 'react-native';
import { ios } from '@/theme';

/** 原文里的括号注释：绝大多数是「（三级）」这类等级，个别是「（量词）」「（没有 二级）」。App 里都不显示 */
const NOTE = /（[^）]*）/g;
/** 原文用空格分词（「改变 不（一级） 了」），去掉注释后中文之间的空格也去掉 */
const CJK_SPACE = /([㐀-鿿])\s+(?=[㐀-鿿])/g;

/** 搭配原文 → 显示和朗读用的文字：「改变 不（一级） 了」→「改变不了」 */
export function cleanCollocation(text: string) {
  return text.replace(NOTE, '').replace(CJK_SPACE, '$1').trim();
}

/** 渲染一条搭配：目标词就地用淡灰底色标出 */
export default function CollocationText({ text, target, style }: { text: string; target: string; style?: TextStyle }) {
  const clean = cleanCollocation(text);
  const hasTarget = Boolean(target) && clean.includes(target);
  const nodes: ReactNode[] = [];

  const chunks = hasTarget ? clean.split(target) : [clean];
  chunks.forEach((chunk, j) => {
    if (j > 0) {
      nodes.push(
        <Text key={`target-${j}`} style={styles.target}>
          {target}
        </Text>
      );
    }
    if (chunk) nodes.push(<Fragment key={`text-${j}`}>{chunk}</Fragment>);
  });

  // 少数搭配的原文里不含目标词，沿用网页版的做法补在末尾
  if (!hasTarget && target) {
    nodes.push(
      <Text key="target-tail" style={styles.target}>
        {target}
      </Text>
    );
  }

  return <Text style={style}>{nodes}</Text>;
}

const styles = StyleSheet.create({
  // 搭配用楷体，楷体只有一种粗细，目标词改用淡灰底色标出（像教材里划重点）；
  // 不用颜色：靛蓝留给能点的东西，绿红只表示对错
  target: { color: ios.label, backgroundColor: ios.fill },
});
