/** 复习日：本机日期（年-月-日）。「今天复习过」、到期列表是哪天取的都按它比 */
export const todayReviewKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
