import React from 'react';
import { useRouter } from 'next/router';
import { PrimaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';

/** 地址不存在（打错、旧链接）：不写的话是 Next.js 自带的白底「404」，没有回去的入口 */
export default function NotFound() {
  const router = useRouter();
  return (
    <Screen center>
      <h1 className="text-[22px] desk:text-[26px] font-bold leading-tight">Page not found</h1>
      <p className="text-[17px] text-ios-secondary leading-relaxed text-balance">
        This address doesn’t exist or has moved.
      </p>
      <PrimaryButton className="mt-2 max-w-xs" onClick={() => router.push('/')}>Back to home</PrimaryButton>
    </Screen>
  );
}
