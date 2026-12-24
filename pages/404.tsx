import React from 'react';
import { useRouter } from 'next/router';
import { PageTitle } from '@/components/app/PageTitle';
import { PrimaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import { Panel } from '@/components/app/Section';
import WordTiles from '@/components/learning/WordTiles';

/** 地址不存在（打错、旧链接）：不写的话是 Next.js 自带的白底「404」，没有回去的入口。画板里放一个应景的四级词 */
export default function NotFound() {
  const router = useRouter();
  return (
    <Screen footer={<PrimaryButton onClick={() => router.push('/')}>Back to home</PrimaryButton>}>
      <main className="flex-1 flex flex-col">
        <PageTitle sub="This address doesn’t exist or has moved.">Page not found</PageTitle>
        <Panel tone="brand" className="mt-5 px-5 py-7 short:py-5 flex flex-col items-center text-center">
          <WordTiles word="迷路" max={118} />
          <p className="mt-4 text-[24px] leading-tight font-semibold tracking-normal">mílù</p>
          <p className="mt-1 text-body">to get lost</p>
        </Panel>
      </main>
    </Screen>
  );
}
