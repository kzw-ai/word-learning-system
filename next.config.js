const path = require('path');
const { PHASE_PRODUCTION_BUILD } = require('next/constants');
const { requireRealContact } = require('./scripts/check_contact');

const config = {
  eslint: {
    // TODO: 修完存量 lint 错误后移除（npx next lint 查看）
    ignoreDuringBuilds: true,
  },
  webpack: (config) => {
    config.resolve.alias['@'] = path.resolve(__dirname, 'src');
    return config;
  },
  // 旧路由重定向：/phase2-demo 在 refactor 中更名
  async redirects() {
    return [
      { source: '/phase2-demo', destination: '/phase-demo', permanent: true },
    ];
  },
  // 字体、照片的文件名带内容指纹：换了内容就换名字，可以一直缓存
  async headers() {
    return [
      { source: '/fonts/:file*.woff2', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
      { source: '/word-photos/:file*.webp', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
    ];
  },
  // 浏览器端 API 走相对路径：生产由 Nginx 代理到后端，
  // 本地 dev / npm start 由这里的 rewrites 代理到 Flask (5004)
  async rewrites() {
    const target = (process.env.API_PROXY_TARGET || 'http://localhost:5004').replace(/\/$/, '');
    return [
      { source: '/api/:path*', destination: `${target}/api/:path*` },
      { source: '/word/:id', destination: `${target}/word/:id` },
      { source: '/words', destination: `${target}/words` },
      { source: '/exercise/:path*', destination: `${target}/exercise/:path*` },
    ];
  },
};

module.exports = phase => {
  // 联系邮箱还是占位时不让构建正式的网页（见 scripts/check_contact.js）
  if (phase === PHASE_PRODUCTION_BUILD) requireRealContact();
  return config;
};
