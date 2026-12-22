import React, { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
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
        className="pointer-events-auto w-full max-w-[398px] rounded-2xl border border-amber-200 bg-white p-4 shadow-xl"
      >
        <div className="flex items-start gap-3">
          <AlertTriangle size={20} className="mt-0.5 shrink-0 text-amber-600" aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <h2 id="storage-warning-title" className="text-sm font-bold text-slate-900">
              Your progress may not be kept
            </h2>
            <p className="text-sm text-slate-600">
              This browser isn’t letting this website save data, so what you study may be lost when you reload or
              close this page. To keep your progress, allow site data for this website before you start studying.
            </p>
          </div>
        </div>
        <div className="mt-3 flex justify-end">
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="h-9 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 text-sm font-bold text-white hover:from-indigo-500 hover:to-violet-500"
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
}
