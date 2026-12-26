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

/**
 * 一条搭配按目标词拆开：「容易（三级） 发生」→「容易」「发生」，目标词以外挨着的并成一块。
 * 原文按空格分好了词，先按它认目标词：「用 信用卡」里只有前面那个「用」是；没有分词的（「生活方便了」）直接找。
 * 不含目标词的整条一块（同网页 components/CollocationText.tsx）
 */
export const splitCollocation = (text: string, target: string): { text: string; target: boolean }[] => {
  const words = text.replace(NOTE, '').split(/\s+/).filter(Boolean);
  if (target && words.includes(target)) {
    const parts: { text: string; target: boolean }[] = [];
    words.forEach(word => {
      const last = parts[parts.length - 1];
      if (word === target || !last || last.target) parts.push({ text: word, target: word === target });
      else last.text = cleanCollocation(`${last.text} ${word}`);
    });
    return parts;
  }
  const clean = cleanCollocation(text);
  if (!target || !clean.includes(target)) return [{ text: clean, target: false }];
  return clean.split(target).flatMap((part, i) => [
    ...(i > 0 ? [{ text: target, target: true }] : []),
    ...(part.trim() ? [{ text: part.trim(), target: false }] : []),
  ]);
};

/** 正在学的词：浅蓝底（同 PhraseTiles 的 TARGET，行内的字画不了圈） */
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

const styles = StyleSheet.create({
  target: { color: ios.label, backgroundColor: ios.tintBg },
});
