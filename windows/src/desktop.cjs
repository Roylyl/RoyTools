const fs = require('node:fs');
const path = require('node:path');
const modules = ['app', 'music', 'proxy'];
const repository = 'https://github.com/Roylyl/RoyTools';

function createDesktop(userData) {
  const directory = path.join(userData, 'logs');
  fs.mkdirSync(directory, { recursive: true });
  function log(module, message) {
    if (!modules.includes(module)) return;
    const text = String(message).replace(/\b(?:https?|socks5?|ss|trojan|vmess|vless|hysteria2?):\/\/[^\s，。]+/gi, '[地址]')
      .replace(/(token|secret|authorization|password|passwd|uuid)(\s*[:=]\s*)\S+/gi, '$1$2[隐藏]').replace(/[\r\n]+/g, ' ').slice(0, 800);
    const file = path.join(directory, module + '.log');
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 512 * 1024) fs.renameSync(file, file + '.1');
      fs.appendFileSync(file, new Date().toISOString() + '  ' + text + '\n', 'utf8');
    } catch (error) { console.warn('诊断日志写入失败', error.code); }
  }
  function files(module) {
    if (!modules.includes(module)) throw Error('日志模块无效');
    const base = path.join(directory, module + '.log');
    return [base + '.1', base];
  }
  function read(module) {
    return files(module).map(file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').join('');
  }
  function snapshot(module, previous) {
    const revision = files(module).map(file => {
      const stat = fs.statSync(file, {throwIfNoEntry:false});
      return stat ? stat.mtimeMs+'-'+stat.size : '-';
    }).join('/');
    return revision === previous ? null : {revision, text:read(module)};
  }
  function clear() {
    for (const module of modules) for (const suffix of ['.log', '.log.1']) {
      fs.rmSync(path.join(directory, module + suffix), { force: true });
    }
  }
  return { log, read, snapshot, clear };
}
async function checkRelease(current, fetcher) {
  const request = await fetcher('https://api.github.com/repos/Roylyl/RoyTools/releases?per_page=50', {
    headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000)
  });
  if (!request.ok) throw Error('GitHub发行页返回HTTP ' + request.status);
  const releases = await request.json();
  const builds = releases.filter(r => !r.draft && !r.prerelease &&
    r.assets?.some(a => /(?:\.exe|\.msi|win(?:dows)?[^/]*\.zip)$/i.test(a.name)))
    .map(r => /^v?(\d+)\.(\d+)\.(\d+)$/i.exec(r.tag_name)).filter(Boolean);
  function compare(a,b) {return a.reduce((diff,n,i) => diff || Number(n)-Number(b[i]),0);}
  builds.sort((a,b) => compare(b.slice(1),a.slice(1)));
  if (!builds.length) return {hasBuild:false,available:false};
  const match = builds[0];
  const parts = current.split('.').map(Number);
  const available = compare(match.slice(1), parts) > 0;
  return { hasBuild:true, available, version: match.slice(1).join('.'), tag:match[0], url: repository + '/releases/tag/' + encodeURIComponent(match[0]) };
}
module.exports = { createDesktop, checkRelease, repository };
