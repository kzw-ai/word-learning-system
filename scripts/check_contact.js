#!/usr/bin/env node
// 正式构建前核对 src/lib/contact.ts 里的联系邮箱不是占位：隐私政策和删号说明页要写它，应用商店填的就是这两页。
// next.config.js 在 next build 时调用，npm start、npm run dev 不查。
// 自己电脑上和持续集成里只为测试构建的，设 PLACEHOLDER_CONTACT_OK=1 放行；服务器上不要设。
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'src/lib/contact.ts');
/** 寄不到的地址：不成邮箱的，或者用的是保留给举例、测试的域名（RFC 2606） */
const isPlaceholder = email => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  || /[@.](example|test|invalid|localhost)$/i.test(email) || /[@.]example\.(com|net|org)$/i.test(email);

const requireRealContact = (source = fs.readFileSync(FILE, 'utf8'), env = process.env) => {
  const email = /CONTACT_EMAIL = '([^']*)'/.exec(source)?.[1] ?? '';
  if (!isPlaceholder(email)) return;
  if (env.PLACEHOLDER_CONTACT_OK === '1') {
    console.warn(`联系邮箱还是占位（${email}），这次构建只能用来测试`);
    return;
  }
  throw new Error(`联系邮箱还是占位（${email || '没找到'}），不能构建正式的网页。
把 src/lib/contact.ts 里的 CONTACT_EMAIL 换成真的能收信的地址（App 仓库 mobile/src/lib/contact.ts 换成一样的），再构建。
只是在自己电脑上测试的话：PLACEHOLDER_CONTACT_OK=1 npm run build`);
};

module.exports = { isPlaceholder, requireRealContact };
