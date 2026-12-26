// 单元测试里直接跑 TypeScript 源码：用 typescript 转译，相对引用和 @/ 引用接着转译，别的照常 require
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '../..');

/** 返回一个加载函数：给仓库根起的路径（不带扩展名），返回它导出的东西。每个加载函数各有一份模块，互不共用模块里的状态 */
exports.loader = () => {
  const modules = new Map();
  const load = base => {
    const file = ['.ts', '.tsx', '/index.ts'].map(end => base + end).find(name => fs.existsSync(name));
    if (!file) throw new Error(`找不到 ${base}`);
    if (!modules.has(file)) {
      const lib = { exports: {} };
      modules.set(file, lib);
      const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
        fileName: file,
      });
      const from = name => {
        if (name.endsWith('.json')) return JSON.parse(fs.readFileSync(name.startsWith('@/') ? path.join(ROOT, name.slice(2)) : path.resolve(path.dirname(file), name), 'utf8'));
        if (name.startsWith('@/')) return load(path.join(ROOT, name.slice(2)));
        return name.startsWith('.') ? load(path.resolve(path.dirname(file), name)) : require(name);
      };
      new Function('module', 'exports', 'require', outputText)(lib, lib.exports, from);
    }
    return modules.get(file).exports;
  };
  return name => load(path.join(ROOT, name));
};
