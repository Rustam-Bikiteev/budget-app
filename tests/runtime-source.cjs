const { readFileSync } = require('node:fs');
const { join } = require('node:path');
function plain(source) { return source.replace(/^import .*;\r?\n/gm, '').replace(/^export \{[^}]+\};?\r?\n/gm, '').replace(/\bexport (?=(?:async function|function|const|let))/g, ''); }
const domain = plain(readFileSync(join(__dirname, '../shared/domain.mjs'), 'utf8'));
const names = [...domain.matchAll(/^function (\w+)|^const (\w+)/gm)].map(match => match[1] || match[2]);
function runtimeSource(path) {
  const load = file => plain(readFileSync(join(__dirname, '..', file), 'utf8'));
  let source = load(path);
  if (path.endsWith('shared/core.js')) source = load('shared/period-state.mjs') + source;
  if (path === 'app.js') source = load('ui/entry-writes.mjs') + load('ui/amount-pad.mjs') + source;
  if (path.endsWith('shared/core.js')) source = 'const finance = (() => {\n' + domain + '\nreturn { ' + names.join(', ') + ' }; })();\n' + source;
  if (path === 'app.js') source = source.replace('import.meta.url', '"http://localhost/app.js"') + '\ninstallCloudView();';
  return source;
}
module.exports = { runtimeSource };
