import React, { useEffect, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { PrimaryButton } from '@/components/app/PillButton';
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
    // 放在顶上：底部是各页的主按钮和首次访问的引导卡片，放在下面会把它们盖住
    <div className="fixed inset-x-0 top-0 z-50 flex justify-center px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pointer-events-none">
      <div
        role="alert"
        aria-labelledby="storage-warning-title"
        className="pointer-events-auto w-full max-w-[400px] p-5 flex flex-col gap-3 rounded-[22px] bg-ios-surface shadow-[0_8px_32px_rgba(0,0,0,0.16)]"
      >
        <h2 id="storage-warning-title" className="flex items-start gap-2 text-[17px] font-semibold leading-snug text-ios-label">
          <AlertCircle size={20} strokeWidth={2.4} className="mt-0.5 shrink-0 text-ios-red" aria-hidden="true" />
          Your progress may not be kept
        </h2>
        <p className="text-[15px] leading-snug text-ios-secondary">
          This browser isn’t letting this website save data, so what you study may be lost when you reload or
          close this page. To keep your progress, allow site data for this website before you start studying.
        </p>
        <PrimaryButton className="mt-1" onClick={() => setDismissed(true)}>OK</PrimaryButton>
      </div>
    </div>
  );
}
