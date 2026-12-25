/** 整个应用的外壳（见 pages/_app.tsx、styles/globals.css 的 .app-shell）。
 *  弹层直接写在页面里，不要 createPortal 到 body：电脑上外壳是一个手机大小的面板，放到 body 上会盖满整个窗口 */
export const APP_SHELL_ID = 'app-shell';
