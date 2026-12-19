// 源文件：src/lib/wordForm.ts（网页版）。纯逻辑，改动需与网页版同步。
// 真的词形里有汉字。没有字表的词，取词时拿不到汉字，页面上显示的是占位的英文（如 Word），
// 这种占位不能写进学习位置，也不能拿来在自评页上问
const HAN = /[㐀-鿿豈-﫿]/;

export const isRealWordForm = (form: string | null | undefined): form is string =>
  typeof form === 'string' && HAN.test(form);
