/**
 * 界面画得出哪几种新题，取题时告诉后端（`can=`）。后端只给说过认得的；没说的按旧版 App 给：练习只有论文的三种题，字形题不带补部件，
 * 混合复习的新题只有听音选词、看词选意思。
 *
 * 练习页、复习页都能出这几种题了，两处取题一起生效（网页直接写死在请求里，见它的 apiClient.ts、reviewRound/api.ts）。
 * 以后加新题型，先把两处的题目卡做好再加进来：说了认得却画不出来，就卡在那一题
 */
export const DRAWABLE: readonly ('listen' | 'part' | 'order')[] = ['listen', 'part', 'order'];
