import React, { useEffect, useState } from 'react';
import { Wifi, WifiOff } from 'lucide-react';
import { checkOnlineStatus, onNetworkStatusChange } from '@/src/lib/serviceWorker';

// 断网多留一会儿；到点收起，不一直盖着顶栏（没存上的作答、取不到的内容，各页自己会说）
const ONLINE_MS = 3_000;
const OFFLINE_MS = 6_000;

/** 断网、恢复联网时顶上出现一条提示，几秒后收起 */
export default function NetworkStatus() {
  const [toast, setToast] = useState<'online' | 'offline' | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (next: 'online' | 'offline') => {
      clearTimeout(timer);
      setToast(next);
      timer = setTimeout(() => setToast(null), next === 'online' ? ONLINE_MS : OFFLINE_MS);
    };
    if (!checkOnlineStatus()) show('offline');
    const stop = onNetworkStatusChange(() => show('online'), () => show('offline'));
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, []);

  if (!toast) return null;
  const Icon = toast === 'online' ? Wifi : WifiOff;
  return (
    // 只是提示，不接点击：显示的几秒里也不挡顶栏按钮。小胶囊居中，宽度跟着字走：两边的按钮、步骤条的两头都露着；避开刘海。
    // 深色实底：盖着几个字时一眼看得出是浮在上面的一层，不像页面自己缺了一块
    <div className="fixed inset-x-0 top-[calc(var(--safe-t)+0.5rem)] z-50 px-16 pointer-events-none animate-in fade-in slide-in-from-top-4 duration-200 motion-reduce:animate-none" role="status">
      <p className="mx-auto w-fit min-h-9 px-4 flex items-center justify-center gap-2 rounded-full bg-ios-label text-note font-semibold text-white whitespace-nowrap">
        <Icon size={18} strokeWidth={2.4} aria-hidden="true" />
        {toast === 'online' ? 'Back online' : 'You’re offline'}
      </p>
    </div>
  );
}
