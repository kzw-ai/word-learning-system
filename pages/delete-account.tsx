import React from 'react';
import { useRouter } from 'next/router';
import { Trash2 } from 'lucide-react';
import Article from '@/components/app/Article';
import NavBar, { NavIconButton } from '@/components/app/NavBar';
import { PageTitle } from '@/components/app/PageTitle';
import Screen from '@/components/app/Screen';
import { ListRow, Panel } from '@/components/app/Section';
import { useLearningContext } from '@/src/context/LearningContext';
import { CONTACT_EMAIL } from '@/src/lib/contact';
import { isGuestId } from '@/src/lib/guestIdentity';
import { canGoBackInApp } from '@/src/lib/inAppHistory';
import type { ArticleSection } from '@/src/lib/privacyPolicy';

const SECTIONS: ArticleSection[] = [
  {
    title: 'If you have an account',
    paragraphs: [
      'Website: Sign in, open Settings, and choose Delete account. Then choose Delete permanently.',
      'App: Sign in, open Settings, then Your account, and choose Delete account. Then choose Delete permanently.',
    ],
  },
  {
    title: 'If you study without an account',
    paragraphs: [
      'Your records belong to the browser or phone you study on, so delete them there. Open Settings, choose Delete my learning data, and then choose Delete permanently.',
      'Do this before you uninstall the app or clear your browser. Afterwards we can’t tell which records were yours.',
    ],
  },
  {
    title: 'What is deleted',
    paragraphs: [
      'Your username, email address, and password hash, your sign-ins, and all your learning records: words, answers, ratings, study time, activity in lessons, and review dates. They are removed from our database right away. This can’t be undone.',
    ],
  },
  {
    title: 'What is kept for a while',
    paragraphs: [
      'Backups: We keep the latest 14 daily backups, so deleted data is gone from them after about 14 days. We also make a copy before some updates and may keep those copies longer. We use backups only to repair Zici if something goes wrong.',
      'Server logs: Our server’s record of requests (IP address, browser or app version, address requested, and time) is separate and is not removed.',
    ],
  },
  {
    title: 'Need help?',
    paragraphs: [`If you can’t sign in or the steps don’t work, email ${CONTACT_EMAIL} and tell us your username.`],
  },
];

/** 怎么删账号和数据。不用登录就能打开：Google Play 要填一个这样的网址，没装 App 的人也要能照着删 */
const DeleteAccount = () => {
  const router = useRouter();
  const { userId } = useLearningContext();
  const guest = !userId || isGuestId(userId);
  const go = (path: string) => () => void router.push(path).catch(() => false);
  return (
    <Screen nav={<NavBar left={<NavIconButton kind="back" label="Back" onClick={() => (canGoBackInApp() ? router.back() : router.push('/'))} />} />}>
      <main className="flex flex-col pb-[calc(var(--safe-b)+1rem)]">
        <PageTitle sub="This page is for the Zici website and the Zici app.">Delete your Zici account and data</PageTitle>
        <Panel className="mt-5">
          <ListRow icon={Trash2} label="Delete my account" destructive onClick={go(guest ? '/login' : '/login#delete-account')} />
          {guest && <ListRow icon={Trash2} label="Delete my learning data" destructive onClick={go('/delete-data')} />}
        </Panel>
        <Article sections={SECTIONS} />
      </main>
    </Screen>
  );
};

export default DeleteAccount;
