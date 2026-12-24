import { useSegments } from 'expo-router';
import { createContext, useState, type ReactNode } from 'react';

/** 在标签栏的页面里：Screen 据此让开标签栏 */
export const InTabs = createContext(false);

/**
 * 标签栏四个页面的外层。原生标签栏一打开就把四页都挂上，而这几页一挂上就取数据（进度页还会记一条推荐）、
 * 接安卓返回键、登记「没在学」：所以轮到哪页才挂哪页，换走就卸掉，和以前一页页 replace 时一样。
 * keep：挂上以后不再卸（首页，它自己按焦点重取，换回来不闪）。
 * 别的页面盖在上面（隐私政策）、或整个标签栏正在换走时不动，转场里不会突然变空
 */
export default function TabPage({ name, keep = false, children }: { name: string; keep?: boolean; children: ReactNode }) {
  const [group, tab = 'index'] = useSegments() as string[];
  const covered = group !== '(tabs)';
  const here = !covered && tab === name;
  const [mounted, setMounted] = useState(here);
  const next = covered || (keep && mounted) ? mounted : here;
  if (next !== mounted) setMounted(next);
  return <InTabs value>{next ? children : null}</InTabs>;
}
