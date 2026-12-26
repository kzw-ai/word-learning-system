// 网页版 src/lib/exercise/quiet.ts 的移植，改动两边要一起改
// 「I can’t listen right now」：在练习页或混合复习里说过一次，这次打开期间都不再出听音题，取题时也告诉后端换别的题。
// 只记在内存里：下次打开 App 照常出
let quiet = false;

export const isQuiet = (): boolean => quiet;
export const goQuiet = (): void => {
  quiet = true;
};
