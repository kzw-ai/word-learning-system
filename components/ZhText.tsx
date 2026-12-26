import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { splitWords } from '@/src/lib/zhText';

/** 折行时不拆开的一段 */
export const Unbroken = ({ children }: { children: React.ReactNode }) => <span className="whitespace-nowrap">{children}</span>;

/** 一段文字，里面的词折行时不拆开。只管样子：放在 Spoken 里用 */
export const Words = ({ text }: { text: string }) => (
  <>{splitWords(text).map((run, i) => (run.word ? <Unbroken key={i}>{run.text}</Unbroken> : <React.Fragment key={i}>{run.text}</React.Fragment>))}</>
);

/** 一小句后面的标点。顿号不算：「苹果、香蕉」是一口气读的 */
export const CLAUSE_END = /[，。！？；：…][”’》）]?$/;

/**
 * 一小句（两个标点之间）：一行放得下就整句换到下一行，不从中间断开；初学者靠断句理解意思。放不下的照常从词中间折。
 * 外面那层要用 useClauses：放不放得下要排出来才知道
 */
export const Clause = ({ children }: { children: React.ReactNode }) => <span className="inline-block max-w-full" data-clause="">{children}</span>;

/** 量这一块里的 Clause：一行放不下的改回普通文字，接着上一句往下排，不另起一行、不多占行数。直接改样式，每次画完就定下来 */
export const useClauses = (root: React.RefObject<HTMLElement>) => {
  const fit = () => {
    const el = root.current;
    const clauses = Array.from(el?.querySelectorAll<HTMLElement>('[data-clause]') ?? []);
    if (!el || clauses.length === 0) return;
    // 不许折行时有多宽。量的这一下会变矮：先按原来的高度撑住，不然页面滚到底时会自己往回退一截。
    // 不用 getBoundingClientRect：放大网页时整个面板缩着（zoom），它量到的是缩小以后的
    const { minHeight } = el.style;
    el.style.minHeight = getComputedStyle(el).height;
    clauses.forEach(({ style }) => Object.assign(style, { display: '', whiteSpace: 'nowrap', maxWidth: 'none' }));
    const width = el.getBoundingClientRect().width;
    const long = clauses.map(clause => clause.getBoundingClientRect().width > width);
    clauses.forEach(({ style }, i) => Object.assign(style, { display: long[i] ? 'inline' : '', whiteSpace: '', maxWidth: '' }));
    el.style.minHeight = minHeight;
  };
  const latest = useRef(fit);
  latest.current = fit;
  useLayoutEffect(() => latest.current());
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const observer = new ResizeObserver(() => latest.current());
    observer.observe(el);
    void document.fonts?.ready.then(() => latest.current());
    return () => observer.disconnect();
  }, [root]);
};

/** 一段中文，按小句断行（见 Clause），词也不拆开 */
export const Clauses = ({ text }: { text: string }) => {
  const box = useRef<HTMLSpanElement>(null);
  useClauses(box);
  const pieces = text.match(/[^，。！？；：…]*[，。！？；：…]*[”’》）]*/g)?.filter(Boolean) ?? [text];
  if (pieces.length < 2) return <ZhText text={text} />;
  return (
    <span ref={box} className="block">
      <Spoken text={text}>{pieces.map((piece, i) => <Clause key={i}>{splitWords(piece).map((run, n) => <span key={n} className={run.word ? 'whitespace-nowrap' : undefined}>{run.text}</span>)}</Clause>)}</Spoken>
    </span>
  );
};

/**
 * 看得见的那份按词分了好几段，iPhone 的读屏器会一段停一下、还把句子念断；另放一份完整的原文给读屏器。
 * 原文那份选不中，复制时不会多出一遍。英文里夹着中文的，text 里的中文要带 lang="zh-CN"，不然读屏器用英文语音念
 */
export const Spoken = ({ text, children }: { text: React.ReactNode; children: React.ReactNode }) => (
  <>
    <span aria-hidden="true">{children}</span>
    <span className="sr-only select-none">{text}</span>
  </>
);

const SHORT_PHRASE = 8;

/** 英文。斜杠后面可以换行：「interesting/fascinating/amusing」整条连着，窄屏上放不下。很短的括号不拆开：「(to / you)」 */
const English = ({ text }: { text: string }) => <>{text.replace(/\([^()]{1,10}\)/g, note => note.replace(/ /g, '\u00a0')).split('/').map((part, i) => <React.Fragment key={i}>{i > 0 && <>/<wbr /></>}{part}</React.Fragment>)}</>;

/**
 * 一段英文，里面可以夹着中文（「They write 关于我来说 ✗」）：八个字以内的整条不拆到两行，长的按词折。
 * 拆成「关于 / 我来说 ✗」的话，叉号看着只标了后半截。
 * special：要单独画的几条（正在讲的那两个词加粗），返回空的照常显示。
 * 同样是 400，黑体的汉字比旁边的英文细，所以默认用 500；英文本身是粗的地方传 weight=""，跟着一起粗
 */
export const Phrases = ({ text, special, weight = 'font-medium' }: { text: string; special?: (piece: string) => React.ReactNode; weight?: string }) => (
  <>
    {text.split(/([\u3400-\u9fff…]*[\u3400-\u9fff][\u3400-\u9fff…]*)/).map((piece, i) => {
      if (i % 2 === 0) return <English key={i} text={piece} />;
      const own = special?.(piece);
      if (own) return <React.Fragment key={i}>{own}</React.Fragment>;
      return <span key={i} lang="zh-CN" className={weight || undefined}>{piece.length <= SHORT_PHRASE ? <Unbroken>{piece}</Unbroken> : <Words text={piece} />}</span>;
    })}
  </>
);

/** 句子里要标出来的一段：第 start 个字到第 end 个字（不含） */
export interface Mark {
  start: number;
  end: number;
  className: string;
}

/**
 * 一段中文（或夹着中文的英文）：折行时不拆开词。marks：要标出来的词，按先后排好。
 * 先切出要标的词再给其余的字分词：整句一起分会和它错开（「不合｜适当｜老师」里的「合适」）
 */
export default function ZhText({ text, marks = [] }: { text: string; marks?: Mark[] }) {
  if (!marks.length && !splitWords(text).some(run => run.word)) return <>{text}</>;
  return (
    <Spoken text={text}>
      {marks.map(({ start, end, className }, i) => (
        <React.Fragment key={start}>
          <Words text={text.slice(i ? marks[i - 1].end : 0, start)} />
          <Unbroken><span className={className}>{text.slice(start, end)}</span></Unbroken>
        </React.Fragment>
      ))}
      <Words text={text.slice(marks.length ? marks[marks.length - 1].end : 0)} />
    </Spoken>
  );
}
