import React from 'react';
import { useRouter } from 'next/router';
import { ChevronDown } from 'lucide-react';
import NavBar, { NavIconButton } from '@/components/app/NavBar';
import { PageTitle } from '@/components/app/PageTitle';
import Screen from '@/components/app/Screen';
import { Panel, Section } from '@/components/app/Section';
import { canGoBackInApp } from '@/src/lib/inAppHistory';
import materials from '@/src/lib/licenses/materials.json';
import software from '@/src/lib/licenses/software.json';

interface Notice {
  name: string;
  license: string;
  about: string[];
  /** 许可原文，一字不改 */
  text?: string;
}

/** 一项：收着时是列表的一行（同 ListRow 的样子），点开看出处和许可原文。用 details：不用脚本也能展开，页内查找能找到里面的字 */
const Item = ({ name, license, about, text }: Notice) => (
  <details className="group first:rounded-t-[inherit] last:rounded-b-[inherit]">
    <summary className="list-none [&::-webkit-details-marker]:hidden cursor-pointer pl-4 hover:bg-ios-fill active:bg-ios-fill rounded-[inherit] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ios-tint">
      <span className="min-h-[64px] py-2.5 pr-4 flex items-center gap-3 border-t border-ios-separator group-first:border-t-0">
        <span className="flex-1 min-w-0">
          <span className="block text-body leading-snug text-ios-label [overflow-wrap:anywhere]">{name}</span>
          <span className="block text-note text-ios-secondary">{license}</span>
        </span>
        <ChevronDown size={18} strokeWidth={2.4} className="shrink-0 text-ios-tertiary transition-transform group-open:rotate-180" aria-hidden="true" />
      </span>
    </summary>
    <div className="px-4 pb-4 flex flex-col gap-3 text-note text-ios-label [overflow-wrap:anywhere]">
      {about.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
      {text && <p className="whitespace-pre-wrap text-ios-secondary">{text}</p>}
    </div>
  </details>
);

const List = ({ title, items }: { title: string; items: Notice[] }) => (
  <Section title={title} className="mt-7">
    <Panel>{items.map(item => <Item key={item.name} {...item} />)}</Panel>
  </Section>
);

/** 第三方素材和开源库的出处、许可原文（同 App 的 licenses 页）。内容由 scripts/build_licenses.js 生成 */
const Licenses = () => {
  const router = useRouter();
  return (
    <Screen nav={<NavBar left={<NavIconButton kind="back" label="Back" onClick={() => (canGoBackInApp() ? router.back() : router.push('/settings'))} />} />}>
      <main className="flex flex-col pb-[calc(var(--safe-b)+1rem)]">
        <PageTitle sub="Zici is built with these free materials and software. Thank you to everyone who made them.">Third-party licenses</PageTitle>
        <List title="Learning materials" items={materials} />
        <List title="Software" items={software} />
      </main>
    </Screen>
  );
};

export default Licenses;
