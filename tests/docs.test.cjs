const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {existsSync, readFileSync} = require('node:fs');
const {join, posix} = require('node:path');
const root = join(__dirname, '..');

// Project docs use inline Markdown links and ATX headings, not a general Markdown parser.
function visibleMarkdown(source) {
  let fence = '';
  return source.split(/\r?\n/).map(line => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (marker && !fence) { fence = marker; return ''; }
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = '';
      return '';
    }
    return line;
  }).join('\n');
}

function anchors(source) {
  const ids = new Set();
  for (const [, heading] of visibleMarkdown(source).matchAll(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = heading.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replace(/ /g, '-');
    let id = base;
    for (let n = 1; ids.has(id); n++) id = base + '-' + n;
    ids.add(id);
  }
  return ids;
}

function linkErrors(file, source, hasPath, read) {
  const errors = [];
  const visible = visibleMarkdown(source).replace(/`[^`\n]*`/g, '');
  for (const [, href] of visible.matchAll(/\]\(([^\s)]+)\)/g)) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) continue;
    const [target, fragment] = href.split('#', 2);
    const path = target ? posix.normalize(posix.join(posix.dirname(file), decodeURIComponent(target.split('?')[0]))) : file;
    if (!hasPath(path)) errors.push(file + ': missing ' + href);
    else if (fragment && path.endsWith('.md') && !anchors(read(path)).has(decodeURIComponent(fragment))) {
      errors.push(file + ': missing heading ' + href);
    }
  }
  return errors;
}

function indexErrors(source, hasPath) {
  const errors = [];
  for (const [, path] of visibleMarkdown(source).matchAll(/`([^`\n]+)`/g)) {
    // Code spans in INDEX include identifiers, commands, and URLs as well as file paths.
    if (!/^(?:\.github\/|[a-zA-Z0-9_])[\w./-]*\.(?:[cm]?js|css|html|sql|md|json|py|yml|sh)$/.test(path)) continue;
    if (![path, 'tests/' + path, 'docs/' + path].some(hasPath)) errors.push('docs/INDEX.md: missing ' + path);
  }
  return errors;
}

test('current documentation links, headings and indexed file paths exist', () => {
  const files = new Set(execFileSync('git', ['ls-files', '-z'], {cwd: root, encoding: 'utf8'}).split('\0').filter(Boolean));
  const read = file => readFileSync(join(root, file), 'utf8');
  const hasPath = file => existsSync(join(root, file)) && (files.has(file) || [...files].some(name => name.startsWith(file.replace(/\/$/, '') + '/')));
  const docs = [...files].filter(file => file.endsWith('.md') && !/^docs\/AUDIT_/.test(file));
  const errors = docs.flatMap(file => linkErrors(file, read(file), hasPath, read));
  errors.push(...indexErrors(read('docs/INDEX.md'), hasPath));
  assert.deepEqual(errors, []);
});

test('documentation check rejects missing paths and headings but ignores external links and code examples', () => {
  const files = new Map([['docs/guide.md', '# Цель — тест\n## Повтор\n## Повтор\n'], ['demo.html', '']]);
  const has = path => files.has(path);
  const read = path => files.get(path);
  const sample = '[ok](guide.md#цель--тест) [repeat](guide.md#повтор-1) [demo](../demo.html?x=1) [external](https://example.com)\n' +
    '[bad](missing.md) [bad heading](guide.md#wrong)\n```md\n[example](no.md)\n```\n`[example](no.md)`';
  assert.deepEqual(linkErrors('docs/README.md', sample, has, read),
    ['docs/README.md: missing missing.md', 'docs/README.md: missing heading guide.md#wrong']);
  assert.deepEqual(indexErrors('`demo.html`, `missing.mjs`, `functionName`, `/api/v1`', has),
    ['docs/INDEX.md: missing missing.mjs']);
});
