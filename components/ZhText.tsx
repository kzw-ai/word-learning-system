import React from 'react';
import { splitWords } from '@/src/lib/zhText';

/** 折行时不拆开的一段 */
export const Unbroken = ({ children }: { children: React.ReactNode }) => <span className="whitespace-nowrap">{children}</span>;

/** 一段文字，里面的词折行时不拆开。只管样子：放在 Spoken 里用 */
export const Words = ({ text }: { text: string }) => (
  <>{splitWords(text).map((run, i) => (run.word ? <Unbroken key={i}>{run.text}</Unbroken> : <React.Fragment key={i}>{run.text}</React.Fragment>))}</>
);

/**
 * 看得见的那份按词分了好几段，iPhone 的读屏器会一段停一下、还把句子念断；另放一份完整的原文给读屏器。
 * 原文那份选不中，复制时不会多出一遍
 */
export const Spoken = ({ text, children }: { text: string; children: React.ReactNode }) => (
  <>
    <span aria-hidden="true">{children}</span>
    <span className="sr-only select-none">{text}</span>
  </>
);

const SHORT_PHRASE = 8;

/**
 * 英文讲解里夹着的中文（「They write 关于我来说 ✗」）：八个字以内的整条不拆到两行，长的按词折。
 * 拆成「关于 / 我来说 ✗」的话，叉号看着只标了后半截
 */
export const Phrases = ({ text }: { text: string }) => (
  <>
    {text.split(/([\u3400-\u9fff…]*[\u3400-\u9fff][\u3400-\u9fff…]*)/).map((piece, i) => (
      i % 2 === 0 ? <React.Fragment key={i}>{piece}</React.Fragment>
        : piece.length <= SHORT_PHRASE ? <Unbroken key={i}>{piece}</Unbroken>
          : <Words key={i} text={piece} />
    ))}
  </>
);

/** 一段中文（或夹着中文的英文）：折行时不拆开词 */
export default function ZhText({ text }: { text: string }) {
  if (!splitWords(text).some(run => run.word)) return <>{text}</>;
  return <Spoken text={text}><Words text={text} /></Spoken>;
}
