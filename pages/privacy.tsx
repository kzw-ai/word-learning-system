import React from 'react';
import { useRouter } from 'next/router';
import Article from '@/components/app/Article';
import NavBar, { NavIconButton } from '@/components/app/NavBar';
import { PageTitle } from '@/components/app/PageTitle';
import Screen from '@/components/app/Screen';
import { canGoBackInApp } from '@/src/lib/inAppHistory';
import { EFFECTIVE, PRIVACY_POLICY } from '@/src/lib/privacyPolicy';

/** 隐私政策，网站和 App 合用一份。两个应用商店提交时都填这个网址 */
const PrivacyPolicy = () => {
  const router = useRouter();
  return (
    <Screen nav={<NavBar left={<NavIconButton kind="back" label="Back" onClick={() => (canGoBackInApp() ? router.back() : router.push('/'))} />} />}>
      <main className="flex flex-col pb-[calc(var(--safe-b)+1rem)]">
        <PageTitle sub={`Effective ${EFFECTIVE}`}>Privacy policy</PageTitle>
        <Article sections={PRIVACY_POLICY} />
      </main>
    </Screen>
  );
};

export default PrivacyPolicy;
