import React from 'react';
import type { ArticleSection } from '@/src/lib/privacyPolicy';

/** 邮箱的 @ 后面隔一个 <wbr>：线上的 Cloudflare 会把源码里完整的邮箱换成「[email protected]」，和页面自己画的对不上，
 *  React 整页重画，只读源码的（应用商店的审核）看不到地址 */
const withPlainEmail = (text: string) => text.split('@').map((part, i) => (i === 0 ? part : <React.Fragment key={i}>@<wbr />{part}</React.Fragment>));

/** 整页的说明文字（隐私政策、怎么删数据、第三方许可）：小标题下面几段正文（同 App 的 Article） */
export default function Article({ sections }: { sections: ArticleSection[] }) {
  return (
    <>
      {sections.map(section => (
        <section key={section.title} className="mt-8 short:mt-7">
          <h2 className="text-lead font-bold text-balance">{section.title}</h2>
          {section.paragraphs.map((paragraph, i) => {
            // 「Guest ID: …」「Server logs: …」：段首的名目加粗，翻的时候找得到（同 App）
            const [, lead, rest] = /^([A-Z][A-Za-z ]{1,24}:)( [\s\S]+)$/.exec(paragraph) ?? [];
            return (
              // 网址、邮箱比一行长时从中间断开，不撑出屏幕
              <p key={i} className={`${i === 0 ? 'mt-2' : 'mt-3.5'} text-body leading-[1.55] text-tidy [overflow-wrap:anywhere] text-ios-label`}>
                {lead && <strong className="font-semibold">{lead}</strong>}
                {withPlainEmail(rest ?? paragraph)}
              </p>
            );
          })}
        </section>
      ))}
    </>
  );
}
