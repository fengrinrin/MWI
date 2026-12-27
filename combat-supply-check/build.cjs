'use strict';
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname,'src',name+'.js'),'utf8').trim();
const output = path.join(__dirname,'..','combat-supply-check.user.js');
const license = fs.readFileSync(path.join(__dirname,'..','LICENSE'),'utf8').trim();
const header = [
  '// ==UserScript==',
  '// @name         银河奶牛 · 战备检查',
  '// @namespace    local.mwi.supply-check',
  '// @version      1.0.2',
  '// @author       fengrinrin',
  '// @license      MIT',
  '// @homepageURL  https://github.com/fengrinrin/MWI',
  '// @supportURL   https://github.com/fengrinrin/MWI/issues',
  '// @downloadURL  https://raw.githubusercontent.com/fengrinrin/MWI/main/combat-supply-check.user.js',
  '// @updateURL    https://raw.githubusercontent.com/fengrinrin/MWI/main/combat-supply-check.user.js',
  '// @description  每次上线按角色离线时长检查战斗吃喝并弹出报告，可切换为仅缺货提醒。Alt+Shift+B 复查。',
  '// @match        https://www.milkywayidlecn.com/*',
  '// @match        https://www.milkywayidle.com/*',
  '// @run-at       document-start',
  '// @grant        none',
  '// @sandbox      raw',
  '// @inject-into  page',
  '// @noframes',
  '// ==/UserScript==',
];
const code = header.concat(['', '/*', license, '*/', '', "(() => {", "'use strict';", '',
  ...['model','history','ui','runtime'].map(read), '})();','']).join('\n');
new vm.Script(code,{filename:output});
const guide = path.join(__dirname,'发布','安装与使用.html');
const template = fs.readFileSync(path.join(__dirname,'src','install.html'),'utf8');
const html = template.replace('__SCRIPT_TEXT__',()=>code.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'));
if (process.argv.includes('--check')) {
  if (fs.readFileSync(output,'utf8')!==code) throw new Error('发布文件与源码不一致');
  if (fs.readFileSync(guide,'utf8')!==html) throw new Error('安装页与源码不一致');
} else {
  fs.mkdirSync(path.dirname(guide),{recursive:true});
  fs.writeFileSync(output,code,'utf8');
  fs.writeFileSync(guide,html,'utf8');
}
console.log(output + '  ' + Buffer.byteLength(code) + ' bytes');
