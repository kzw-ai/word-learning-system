import React, { useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { FormError } from '@/components/app/Form';
import NavBar, { NavIconButton } from '@/components/app/NavBar';
import { PageTitle } from '@/components/app/PageTitle';
import { PrimaryButton, SecondaryButton } from '@/components/app/PillButton';
import Screen from '@/components/app/Screen';
import TabTitle from '@/components/app/TabTitle';
import { useLearningContext } from '@/src/context/LearningContext';
import { useNotStudyingPage } from '@/src/context/LearningSessionContext';
import { useClickSettle } from '@/src/hooks/useClickSettle';
import { useDeletionFocus } from '@/src/hooks/useDeletionFocus';
import { deleteGuestData } from '@/src/lib/guestDeletion';
import { isGuestId } from '@/src/lib/guestIdentity';
import { canGoBackInApp } from '@/src/lib/inAppHistory';

const FAILED = {
  changed: 'Your sign-in changed in another tab, so nothing was deleted. Reload this page and try again.',
  // 没收到答复：服务器可能已经删了，也可能没有。再点一次两种情况都对（删过的再删也答成功）
  offline: 'Couldn’t reach the server, so we don’t know if your data was deleted. Check your connection and try again.',
  failed: 'Couldn’t delete your data. Nothing was changed. Please try again.',
};

/** 没注册的人删掉自己的学习数据（应用商店要求：自动生成的访客身份也要能删）。这一页就是确认框，从设置页、/delete-account 进来 */
const DeleteData = () => {
  const router = useRouter();
  const { userId, setUserId } = useLearningContext();
  useNotStudyingPage();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  // 同一帧里连按两次时 deleting 还没渲染出来，靠它挡住第二次
  const busyRef = useRef(false);
  const guest = isGuestId(userId);
  // 撤不回来的操作：刚出现的片刻里不收，设置页上连点两下不会直接删掉
  const settle = useClickSettle(guest && !deleted);
  const { doneRef, buttonRef } = useDeletionFocus({ deleted, failed: error !== null && !deleting });
  const goBack = () => (canGoBackInApp() ? router.back() : router.push('/settings'));

  const handleDelete = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setDeleting(true);
    setError(null);
    const result = await deleteGuestData(userId);
    busyRef.current = false;
    setDeleting(false);
    if (result.status === 'deleted') {
      setDeleted(true);
      setUserId(result.identity);
    } else {
      setError(FAILED[result.status]);
    }
  };

  if (deleted) {
    return (
      <Screen center nav={<NavBar />} footer={<PrimaryButton onClick={() => router.push('/')}>Back to home</PrimaryButton>}>
        <TabTitle>Learning data deleted</TabTitle>
        <main ref={doneRef} tabIndex={-1} className="outline-none">
          <PageTitle sub="Your learning records are gone. You can start again whenever you like.">Learning data deleted</PageTitle>
        </main>
      </Screen>
    );
  }

  return (
    <Screen nav={<NavBar left={<NavIconButton kind="back" label="Back" disabled={deleting} onClick={goBack} />} />}>
      {/* 还不知道是谁：先不显示，登录着的人不会看到访客的确认框闪一下 */}
      <main className={`flex-1 flex flex-col gap-5 pb-[var(--safe-b)] ${userId ? '' : 'invisible'}`}>
        {userId && !guest ? (
          <>
            <PageTitle sub="This page deletes data saved without an account. To delete your account and its learning records, use Delete account.">You’re signed in</PageTitle>
            <div className="flex flex-col gap-2.5">
              <SecondaryButton destructive onClick={() => router.push('/login#delete-account')}>Delete account</SecondaryButton>
              <SecondaryButton onClick={goBack}>Cancel</SecondaryButton>
            </div>
          </>
        ) : (
          <>
            <PageTitle sub="This deletes everything you’ve studied in this browser without an account: your words, answers, and review dates, on our server and here. This cannot be undone.">
              Delete your learning data permanently?
            </PageTitle>
            {error && <FormError>{error}</FormError>}
            <div className="flex flex-col gap-2.5">
              <SecondaryButton ref={buttonRef} destructive loading={deleting} {...settle(handleDelete)}>Delete permanently</SecondaryButton>
              <SecondaryButton disabled={deleting} onClick={goBack}>Cancel</SecondaryButton>
            </div>
          </>
        )}
      </main>
    </Screen>
  );
};

export default DeleteData;
