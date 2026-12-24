// 源文件：components/CollocationText.tsx（网页版）
import { Fragment } from 'react';
import { StyleSheet, type StyleProp, type TextStyle } from 'react-native';
import Text from '@/components/Text';
import { ios } from '@/theme';
import { glue, keepWords } from '@/lib/zhText';

/** 原文里的括号注释：绝大多数是「（三级）」这类等级，个别是「（量词）」「（没有 二级）」。App 里都不显示 */
const NOTE = /（[^）]*）/g;
/** 原文用空格分词（「改变 不（一级） 了」），去掉注释后中文之间的空格也去掉 */
const CJK_SPACE = /([㐀-鿿])\s+(?=[㐀-鿿])/g;

/** 搭配原文 → 显示和朗读用的文字：「改变 不（一级） 了」→「改变不了」 */
export function cleanCollocation(text: string) {
  return text.replace(NOTE, '').replace(CJK_SPACE, '$1').trim();
}

/** 目标词用淡灰底标出，像教材里划重点。不用颜色：蓝色留给能点的东西，绿和红只表示对错 */
const Target = ({ children }: { children: string }) => <Text style={styles.target}>{glue(children)}</Text>;

/** 一段中文，里面的目标词标出来；没有目标词就只显示原文。segmentedPinyin：例句的拼音素材，折行时不拆开词（见 zhText） */
export function TextWithTarget({ text, target, segmentedPinyin, style, maxScale }: {
  text: string;
  target?: string | null;
  segmentedPinyin?: string | null;
  style?: StyleProp<TextStyle>;
  /** 系统字号调大时最多放大几倍；不传不限 */
  maxScale?: number;
}) {
  const shown = keepWords(text, segmentedPinyin);
  // 分词把目标词拆在别的词里、或没给分词时，按原文的字找；粘过的词里字与字之间有零宽字符
  const mark = !target ? null : shown.includes(glue(target)) ? glue(target) : target;
  const chunks = mark && shown.includes(mark) ? shown.split(mark) : [shown];
  return (
    <Text style={style} maxFontSizeMultiplier={maxScale} accessibilityLanguage="zh-CN" accessibilityLabel={text}>
      {chunks.map((chunk, i) => (
        <Fragment key={i}>
          {i > 0 && target && <Target>{target}</Target>}
          {chunk}
        </Fragment>
      ))}
    </Text>
  );
}

/** 渲染一条搭配。少数搭配的原文里不含目标词，补在末尾 */
export default function CollocationText({ text, target, style, maxScale }: { text: string; target: string; style?: StyleProp<TextStyle>; maxScale?: number }) {
  const clean = cleanCollocation(text);
  return <TextWithTarget text={target && !clean.includes(target) ? clean + target : clean} target={target} style={style} maxScale={maxScale} />;
}

const styles = StyleSheet.create({
  target: { color: ios.label, backgroundColor: ios.fill },
});
