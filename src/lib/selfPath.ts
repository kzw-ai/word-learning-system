/**
 * 访客编号不写进网址。它就是访客的凭证（谁拿到谁就能读写他的学习记录），而网址会留在沿途的访问日志里。
 * 各处照旧按身份拼地址（/api/users/<身份>/…），发出前由这里把访客编号换成 me：服务器按请求头里的凭证认人。
 * 换掉以后网址里看不出是谁，另带 X-User-Id 说明这一页是替谁发的：别的标签页刚登录了账号时，凭证已经是账号的，
 * 服务器据此拒绝，不会把账号的数据给了访客的页面。请求头不进访问日志。
 * 账号的编号不是凭证，照旧写在网址里。改动两边（网页、App）要一起改
 */
const GUEST_IN_PATH = /^([^?#]*\/)(guest_[A-Za-z0-9]{16,64})(?=[/?#]|$)/;

export const hideGuestId = (path: string): { path: string; headers: Record<string, string> } => {
  const found = GUEST_IN_PATH.exec(path);
  return found
    ? { path: `${found[1]}me${path.slice(found[0].length)}`, headers: { 'X-User-Id': found[2] } }
    : { path, headers: {} };
};
