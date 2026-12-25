import React, { useEffect, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { SecondaryButton } from '@/components/app/PillButton';
import { useLearningContext } from '@/src/context/LearningContext';
import { isGuestId, isGuestIdPersisted } from '@/src/lib/guestIdentity';

/**
 * 访客身份存不进浏览器（站点数据被禁用）时的提示：这时每次刷新都会变成新的访客，学过的进度找不回来，
 * 以前不说一声（同 App 的「Your progress may not be kept」）。只是提示，不挡操作；点 OK 收起。
 * 存储不能用，收起这件事也记不住，只在这一页里不再显示
 */
export default function StorageWarning() {
  const { userId } = useLearningContext();
  const [dismissed, setDismissed] = useState(false);
  const [show, setShow] = useState(false);

  useEffect(() => {
    setShow(Boolean(userId) && isGuestId(userId) && !isGuestIdPersisted());
  }, [userId]);

  if (!show || dismissed) return null;

  return (
    // 放在顶上：底部是各页的主按钮和首次访问的引导卡片，放在下面会把它们盖住。
    // 没有阴影，外面一圈白边把它和页面上的画板分开；按钮用次要样式，蓝色留给页面自己的主按钮
    <div className="fixed inset-x-0 top-0 z-50 px-4 pt-[max(0.75rem,var(--safe-t))] pointer-events-none">
      <div
        role="alert"
        aria-labelledby="storage-warning-title"
        className="pointer-events-auto mx-auto w-full max-w-[400px] p-5 flex flex-col gap-2 rounded-panel bg-ios-fill ring-[6px] ring-ios-surface"
      >
        <h2 id="storage-warning-title" className="flex items-start gap-2 text-body font-semibold leading-snug text-ios-label">
          <AlertCircle size={20} strokeWidth={2.4} className="mt-0.5 shrink-0 text-ios-red" aria-hidden="true" />
          <span className="text-balance">Your progress may not be kept</span>
        </h2>
        <p className="text-note text-ios-secondary">
          This browser isn’t letting this website save data, so what you study may be lost when you reload or
          close this page. To keep your progress, allow site data for this website before you start studying.
        </p>
        <SecondaryButton onCard className="mt-2" onClick={() => setDismissed(true)}>OK</SecondaryButton>
      </div>
    </div>
  );
}
