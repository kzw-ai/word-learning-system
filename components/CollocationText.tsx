import React from 'react';
import ZhText, { Spoken, Unbroken, Words } from '@/components/ZhText';

/** 原文里的括号注释：绝大多数是「（三级）」这类等级，个别是「（量词）」「（没有 二级）」，都不显示（同 App） */
const NOTE = /（[^）]*）/g;
/** 原文用空格分词（「改变 不（一级） 了」），去掉注释后中文之间的空格也去掉 */
const CJK_SPACE = /([㐀-鿿])\s+(?=[㐀-鿿])/g;

/** 搭配原文变成显示和朗读用的文字：「改变 不（一级） 了」→「改变不了」 */
export const cleanCollocation = (text: string) => text.replace(NOTE, '').replace(CJK_SPACE, '$1').trim();

/** 目标词用淡灰底标出，像教材里划重点。不用颜色：蓝色留给能点的东西，绿和红只表示对错 */
const Target = ({ children }: { children: string }) => (
  <Unbroken><mark className="bg-ios-fill text-inherit rounded-[4px]">{children}</mark></Unbroken>
);

/** 一段中文，里面的目标词标出来；没有目标词就只显示原文。折行时不拆开词 */
export const TextWithTarget = ({ text, target }: { text: string; target?: string | null }) => {
  if (!target || !text.includes(target)) return <ZhText text={text} />;
  return (
    <Spoken text={text}>
      {text.split(target).map((chunk, i) => (
        <React.Fragment key={i}>
          {i > 0 && <Target>{target}</Target>}
          <Words text={chunk} />
        </React.Fragment>
      ))}
    </Spoken>
  );
};

/** 渲染一条搭配。少数搭配的原文里不含目标词，补在末尾 */
export default function CollocationText({ text, target }: { text: string; target: string }) {
  const clean = cleanCollocation(text);
  return (
    <>
      <TextWithTarget text={clean} target={target} />
      {target && !clean.includes(target) && <Target>{target}</Target>}
    </>
  );
}
