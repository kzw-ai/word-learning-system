/**
 * 没注册的人删掉自己的学习数据（设置页 → Delete my learning data，pages/delete-data.tsx）。
 *
 * 先让服务器删，服务器说删好了才动本机：断网、服务器出错时什么都没变，再点一次就行（服务器那边要么全删、要么一条没删，
 * 删过了再删也答成功）。删好以后换一个新的访客 ID，本机存着的轮次、没交上的作答、学习位置都清掉——没交上的作答也不再交。
 * 删的时候还在路上的请求由服务器挡住（app_phase.delete_guest_data）。
 * 等级、自动发音这些是这台设备的设置，留着。
 */
import { forgetAccountLocally, storedIdentity } from '@/src/context/LearningContext';
import { chosenLevel, rememberChosen } from '@/src/hooks/useHskLevel';
import { authenticatedFetch } from './authClient';
import { ensureGuestId, rotateGuestId, safeRemoveItem, storedGuestId } from './guestIdentity';
import { forgetReviewData } from './reviewRound';

/** deleted：删好了，identity 是现在的身份；changed：别的标签页登录了、换了访客，没删；offline：没连上或没收到答复；failed：服务器没删成 */
export type GuestDeletion = { status: 'deleted'; identity: string } | { status: 'changed' | 'offline' | 'failed' };

/** 忘掉这个访客在本机的一切，换一个新的访客 ID */
const startFresh = (guestId: string) => {
  // 先换 ID：这一刻起，别处还拿着旧 ID 的（在途的保存、补交）都不再往本机写、往服务器发（isIdentityCurrent）。
  // 别的标签页已经换过了就不再换
  const next = storedGuestId() === guestId ? rotateGuestId() : ensureGuestId();
  forgetReviewData(guestId);
  forgetAccountLocally(guestId);
  safeRemoveItem('currentWordId');
  safeRemoveItem('review-first-skipped');
  try {
    window.sessionStorage.removeItem('firstPractice');
  } catch {
    // 存储被禁用时本来就没存进去
  }
  // 选过的等级记在新的访客名下、算没存过：下次打开首页会替他存上（不然服务器上没选过的按四级算）
  const chosen = chosenLevel();
  if (chosen?.userId === guestId) rememberChosen({ userId: next, level: chosen.level, saved: false });
};

export const deleteGuestData = async (guestId: string): Promise<GuestDeletion> => {
  if (storedIdentity() !== guestId) return { status: 'changed' };
  let response: Response;
  let result: { success?: boolean } | null;
  try {
    response = await authenticatedFetch('/api/guest/delete', { method: 'POST', body: JSON.stringify({ confirm_user_id: guestId }) });
    result = await response.json().catch(() => null);
  } catch {
    return { status: 'offline' };
  }
  if (response.ok && result?.success === true) {
    startFresh(guestId);
    return { status: 'deleted', identity: storedIdentity() ?? ensureGuestId() };
  }
  // 请求带的已经是别人的凭证（发出前一刻别的标签页登录了），服务器没接
  return { status: response.status === 401 || response.status === 409 ? 'changed' : 'failed' };
};
