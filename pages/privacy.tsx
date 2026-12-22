import React from 'react';
import { useRouter } from 'next/router';
import NavBar, { NavButton } from '@/components/app/NavBar';
import Screen from '@/components/app/Screen';
import { Card } from '@/components/app/Section';
import { canGoBackInApp } from '@/src/lib/inAppHistory';

/** 正文和 App 的隐私政策（App 仓库 mobile/src/app/privacy.tsx）同一份，只把存储方式、权限、删号入口改成网页的实际情况。改了要两边一起改 */
const SECTIONS: { title: string; paragraphs: string[] }[] = [
  {
    title: 'Overview',
    paragraphs: [
      'Word Learning is a Chinese vocabulary learning website designed for HSK learners. We collect the information we need to save your study progress, schedule reviews, keep your account secure, and see how the learning features are used.',
    ],
  },
  {
    title: 'Information We Collect',
    paragraphs: [
      'Guest mode: When you study without signing in, the website generates a random guest identifier and keeps it in this browser (a cookie and local storage), so your progress can be saved and restored. Your study records are stored on our server under this identifier. If you clear this website’s data, this browser can no longer get back to them, but they are not deleted from the server.',
      'Optional account: If you choose to register, we store your username, a salted cryptographic hash of your password, your optional email address, and your native language preference (defaults to English and can be changed during sign-up).',
      'Learning records: The HSK level you choose, words studied, words we recommend and whether you follow them, self-check ratings, exercise answers with the time taken and how often you changed your choice, handwriting practice scores, review schedules, active study time, and study interaction events on the website (such as module navigation, switching to and from the page, and idle intervals), and whether you study on a phone or a computer.',
      'Server logs: Like most websites, our server records requests (IP address, browser type, page requested, and time) to keep the service running and secure.',
    ],
  },
  {
    title: 'How We Use Information',
    paragraphs: [
      'Your data is used to provide the learning features: syncing progress across sessions, merging guest history into your account upon sign-up, scheduling spaced-repetition reviews, and personalizing word recommendations.',
      'We also analyze learning records to understand how people learn with the website and to improve it, including for research on vocabulary learning.',
      'We do not sell your personal information, serve third-party advertisements, or track you across other websites or apps.',
    ],
  },
  {
    title: 'Permissions & Audio',
    paragraphs: [
      'Pronunciation audio is played from this website, with your browser’s speech synthesis as a fallback.',
      'Word Learning does not request access to your microphone, camera, contacts, or location.',
    ],
  },
  {
    title: 'Storage, Security & Account Deletion',
    paragraphs: [
      'When you sign in, a sign-in token is kept in this browser (local storage and a cookie). If you choose to stay signed in, it lasts for 7 days; otherwise it ends when you close the browser. Requests use HTTPS.',
      'You can permanently delete your account and all associated learning records at any time: open the account menu on the home page and choose Delete account.',
    ],
  },
  {
    title: 'Children’s Privacy',
    paragraphs: [
      'Word Learning is not directed to children under 13, and we do not knowingly collect personal information from children under 13.',
    ],
  },
  {
    title: 'Changes',
    paragraphs: ['We may update this policy as the website evolves; the latest version is always available here.'],
  },
];

/** 隐私政策。两个应用商店提交时都要填这个网址 */
const PrivacyPolicy = () => {
  const router = useRouter();
  return (
    <Screen
      nav={
        <NavBar
          title="Privacy"
          left={<NavButton direction="back" onClick={() => (canGoBackInApp() ? router.back() : router.push('/'))}>Back</NavButton>}
        />
      }
    >
      <main className="flex flex-col gap-3 desk:gap-4 pb-[env(safe-area-inset-bottom)] desk:pb-10">
        <div className="pb-1">
          <h2 className="text-[34px] leading-tight font-bold text-ios-label">Privacy Policy</h2>
          <p className="mt-1 text-[15px] desk:text-base text-ios-secondary">Effective December 2026</p>
        </div>
        {SECTIONS.map(section => (
          <Card key={section.title} className="p-4 desk:p-6 flex flex-col gap-2">
            <h3 className="text-[17px] desk:text-lg font-semibold text-ios-label">{section.title}</h3>
            {section.paragraphs.map((paragraph, i) => (
              <p key={i} className="text-[15px] desk:text-base leading-relaxed text-ios-secondary">{paragraph}</p>
            ))}
          </Card>
        ))}
      </main>
    </Screen>
  );
};

export default PrivacyPolicy;
