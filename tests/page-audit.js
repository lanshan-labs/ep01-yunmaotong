/* 从无头浏览器 dump 出来的 DOM 里取出审计报告并判定 */
const fs = require('fs');

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.log('缺少 dump 文件');
  process.exit(1);
}
const html = fs.readFileSync(file, 'utf8');

const m = html.match(/<div id="report"[^>]*>([\s\S]*?)<\/div>/);
if (!m) {
  console.log('未找到审计报告（页面可能没跑起来）');
  process.exit(1);
}
let raw = m[1]
  .replace(/&quot;/g, '"')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&#39;/g, "'");

let r;
try { r = JSON.parse(raw); } catch (e) {
  console.log('报告解析失败：' + e.message + ' / ' + raw.slice(0, 100));
  process.exit(1);
}

const routes = r.routes || [];
const bad = routes.filter((x) => x.textLen < 40 || (x.allowed && x.denied));
const errs = r.errors || [];

console.log(
  `role=${r.role} 导航=${(r.nav || []).length} 路由=${routes.length} `
  + `错误=${errs.length} 异常路由=${bad.length}`
);
if (errs.length) console.log('  错误：' + errs.slice(0, 3).join(' | '));
if (bad.length) console.log('  异常：' + bad.slice(0, 6).map((b) => b.route + '(len=' + b.textLen + ')').join(', '));
