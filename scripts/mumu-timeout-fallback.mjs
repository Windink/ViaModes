// 真机验证：GM 兜底在「清单请求超时」这条路上真的生效。
//
// 为什么需要它：v1.0.5 的 onTimeout 兜底是死代码 —— vendor 的 loadtimeout 是
// `r && (this.abortInternal(), r.onTimeout(...))`，先 abortInternal 再回调，而
// abortInternal 在 readyState !== 4 时会把 stats.aborted 置成 true；包装层先 _sync 再判
// `self.stats.aborted` → 必然短路 → _gmLoad 永不执行。上一轮的真机 A/B
// （.tmp/nocors-verify.mjs）用的是跨域无 CORS 头，走的是 onError 快速失败路径，
// 所以完全没覆盖到超时。
//
// 判别方式：服务端对**带 Sec-Fetch-Mode 的请求**（浏览器 XHR/fetch 一定会带，
// Via 的 GM_xmlhttpRequest 是原生 HTTP 客户端，不会带）**挂住不回**，
// 于是 hls.js 默认 XHR 必然超时 → onTimeout；GM 兜底则能正常拿到清单与分片。
//
// 判据：能出画 = 超时兜底生效；一直不出画 = 兜底没走（死代码）。
// 用法：node scripts/mumu-timeout-fallback.mjs
// 前置：dist 已构建并已按 mumu-deploy 换版到设备；版本不一致时报 failure。
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, createReadStream } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = process.cwd();
mkdirSync(join(ROOT, '.tmp'), { recursive: true });
const ADB = process.env.ADB || 'E:/android-tools/platform-tools/adb.exe';
const SERIAL = process.env.SERIAL || '127.0.0.1:16384';
const PORT = 8099;
const SLOW_PORT = 8500;
const RUN = 'tf' + Date.now().toString(36);
const REPORT = join(ROOT, '.tmp', 'report.log');

function sh(args) {
    try { return execFileSync(ADB, ['-s', SERIAL, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return String(e.stdout || '') + String(e.stderr || ''); }
}

const SEGS = ['seg0.ts', 'seg1.ts'];
const manifest = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:10',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXTINF:10.000,',
    `http://127.0.0.1:${SLOW_PORT}/seg0.ts`,
    '#EXTINF:10.000,',
    `http://127.0.0.1:${SLOW_PORT}/seg1.ts`,
    '#EXT-X-ENDLIST',
    ''
].join('\n');

const seen = [];
const slow = http.createServer((req, res) => {
    const p = (req.url || '').split('?')[0];
    const isXhr = !!req.headers['sec-fetch-mode'];
    seen.push({ p, isXhr, origin: req.headers.origin || '', sfm: req.headers['sec-fetch-mode'] || '', ref: (req.headers.referer || '').slice(0, 40) });
    console.log(`[slow] ${p} xhr=${isXhr} origin=${req.headers.origin || '-'} sfm=${req.headers['sec-fetch-mode'] || '-'} ref=${(req.headers.referer || '-').slice(0, 40)}`);
    if (isXhr) {
        // 浏览器 XHR：挂住不回，逼 hls.js 走 loadtimeout → onTimeout
        return;                       // 永不响应，socket 保持打开
    }
    if (p === '/playlist.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(manifest);
        return;
    }
    const name = p.replace(/^\//, '');
    if (SEGS.indexOf(name) < 0) { res.writeHead(404); res.end('nope'); return; }
    const f = join(ROOT, 'e2e', 'media', 'hls', name);
    if (!existsSync(f)) { res.writeHead(404); res.end('missing'); return; }
    res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': statSync(f).size });
    createReadStream(f).pipe(res);
});
await new Promise((r) => slow.listen(SLOW_PORT, '127.0.0.1', r));

const page = `<!doctype html><meta charset="utf-8"><title>timeout-fallback</title><body>
<script>
var RUN = ${JSON.stringify(RUN)};
function rep(tag, data) {
  try { fetch('/__report', { method: 'POST', body: JSON.stringify(Object.assign({ tag: tag, run: RUN }, data || {})) }); } catch (e) {}
}
function start() {
  var vv = window.__vv;
  if (!vv) { return setTimeout(start, 200); }
  rep('env', { ver: vv.VV && vv.VV.version });
  try { vv.open({ url: 'http://127.0.0.1:${SLOW_PORT}/playlist.m3u8', type: 'HLS', name: 'timeout' }); }
  catch (e) { rep('done', { ok: false, err: String(e) }); return; }
  var n = 0;
  var t = setInterval(function () {
    n++;
    var v = document.querySelector('video');
    var st = { t: v ? v.currentTime : 0, rs: v ? v.readyState : 0, h: v ? v.videoHeight : 0, n: n };
    if (st.rs >= 2 && st.t > 0.3) { clearInterval(t); rep('done', Object.assign({ ok: true }, st)); return; }
    if (n > 180) { clearInterval(t); rep('done', Object.assign({ ok: false }, st)); }
  }, 300);
}
start();
</script></body>`;
writeFileSync(join(ROOT, '.tmp', 'timeout-fallback-test.html'), page);

const server = spawn(process.execPath, ['scripts/serve.mjs'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(PORT) } });
server.stdout.on('data', () => {});
server.stderr.on('data', () => {});
await sleep(800);

execFileSync(ADB, ['connect', SERIAL], { stdio: 'ignore' });
console.log('boot:', sh(['shell', 'getprop', 'sys.boot_completed']).trim());
sh(['reverse', `tcp:${PORT}`, `tcp:${PORT}`]);
sh(['reverse', `tcp:${SLOW_PORT}`, `tcp:${SLOW_PORT}`]);

writeFileSync(REPORT, '');
sh(['shell', 'am force-stop mark.via']);
await sleep(1200);
const url = `http://127.0.0.1:${PORT}/.tmp/timeout-fallback-test.html?vvdebug=1&run=${RUN}`;
console.log('open:', url);
console.log(sh(['shell', `am start -n mark.via/.Shell -a android.intent.action.VIEW -d '${url}'`]).trim().split('\n')[0]);

const wantVer = (readFileSync(join(ROOT, 'dist', 'via-video-player.user.js'), 'utf8').match(/@version\s+(\S+)/) || [])[1] || '';
let got = null, envVer = '';
for (let i = 0; i < 90 && !got; i++) {
    await sleep(1000);
    let txt = '';
    try { txt = readFileSync(REPORT, 'utf8'); } catch (e) {}
    for (const line of txt.split('\n')) {
        if (!line.trim()) continue;
        let o; try { o = JSON.parse(line); } catch (e) { continue; }
        if (o.run !== RUN) continue;
        if (o.tag === 'env') { envVer = String(o.ver || ''); console.log('env:', JSON.stringify(o)); }
        if (o.tag === 'done') got = o;
    }
}

console.log('\n=== 服务端收到的请求 ===');
seen.forEach((s) => console.log(`  ${s.p}  xhr=${s.isXhr} origin=${s.origin || '-'} sfm=${s.sfm || '-'}`));
console.log('\n=== 播放结果（清单 XHR 被挂住 → 只能靠超时兜底） ===');
console.log(got ? JSON.stringify(got) : '没有收到 done 上报');
const versionOk = !!envVer && envVer === wantVer;
if (!versionOk) console.log(`✘ 版本不一致：页面 ${envVer || 'none'} / dist ${wantVer}`);
const ok = !!(got && got.ok && versionOk);
console.log(ok ? '✔ 超时兜底生效' : '✘ 超时兜底没生效（或页面没跑起来）');

server.kill();
slow.close();
process.exit(ok ? 0 : 1);
