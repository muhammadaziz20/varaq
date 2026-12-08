/* Varaq ko'rish serveri: Varaq dagi "Localhost" va "Ngrok" tugmalari uchun.
   Ishga tushirish:  node varaq-preview.js          (boshqa port: node varaq-preview.js 4000)
   Hech narsa o'rnatish shart emas (faqat Node.js). Ngrok uchun ngrok dasturi o'rnatilgan va `ngrok config add-authtoken ...` qilingan bo'lishi kerak.
   Xavfsizlik: server faqat 127.0.0.1 da ochiladi; kod yuborish (POST) faqat shu kompyuterdan qabul qilinadi.
   Ngrok orqali tashqaridan faqat tayyor sahifa (GET /preview.html) ko'rinadi. */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), cp = require('child_process');
const PORT = parseInt(process.argv[2] || process.env.PORT, 10) || 3000;
/* Electron: asar ichi faqat o'qish uchun, shuning uchun preview.html foydalanuvchi papkasiga yoziladi */
const PUB = process.env.VARAQ_DATA_DIR ? path.join(process.env.VARAQ_DATA_DIR, 'public') : path.join(__dirname, 'public'), FILE = path.join(PUB, 'preview.html');
let ngrokProc = null;

function page(b) {
  if (typeof b.full === 'string' && b.full.trim()) return b.full;
  return '<!DOCTYPE html>\n<html lang="uz">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Varaq</title>\n<style>\n' +
    String(b.css || '') + '\n</style>\n</head>\n<body>\n' + String(b.html || '') + '\n<script>\n' + String(b.js || '') + '\n<\/script>\n</body>\n</html>\n';
}
function save(b) { fs.mkdirSync(PUB, { recursive: true }); fs.writeFileSync(FILE, page(b), 'utf8'); }
function getJson(url) {
  return new Promise((ok, no) => {
    http.get(url, { timeout: 1500 }, (r) => { let s = ''; r.on('data', (c) => s += c); r.on('end', () => { try { ok(JSON.parse(s)); } catch (e) { no(e); } }); }).on('error', no).on('timeout', function () { this.destroy(new Error('timeout')); });
  });
}
async function tunnel() {
  try {
    const d = await getJson('http://127.0.0.1:4040/api/tunnels');
    const t = (d.tunnels || []).find((x) => /^https:/.test(x.public_url) && String(x.config && x.config.addr || '').endsWith(':' + PORT));
    return t ? t.public_url : '';
  } catch (e) { return ''; }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function ensureNgrok() {
  let u = await tunnel(); if (u) return u;
  if (!ngrokProc || ngrokProc.exitCode !== null) {
    let err = '';
    ngrokProc = cp.spawn('ngrok', ['http', String(PORT)], { shell: process.platform === 'win32', stdio: ['ignore', 'ignore', 'pipe'] });
    ngrokProc.stderr.on('data', (c) => { err += c; });
    ngrokProc.on('error', (e) => { err = e.code === 'ENOENT' ? 'NOEXE' : String(e.message); });
    ngrokProc.on('exit', () => { ngrokProc.__err = err; });
  }
  for (let i = 0; i < 40; i++) {            /* 0.4 s oraliqda, ko'pi bilan ~16 s so'rab turadi */
    await wait(400); u = await tunnel(); if (u) return u;
    if (ngrokProc.exitCode !== null) break;
  }
  const e = ngrokProc && ngrokProc.__err || '';
  if (/NOEXE|not recognized|not found|ENOENT/i.test(e) || !ngrokProc) throw new Error('ngrok topilmadi. Uni https://ngrok.com/download dan o\'rnating va PATH ga qo\'shing.');
  if (/authtoken|ERR_NGROK_4018|authentication/i.test(e)) throw new Error('ngrok authtoken kiritilmagan: ngrok config add-authtoken <TOKEN>');
  throw new Error('ngrok ishga tushmadi' + (e ? ': ' + e.trim().slice(0, 160) : '.'));
}
function local(req) {
  const h = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  return (h === 'localhost' || h === '127.0.0.1') && !req.headers['x-forwarded-for'];
}
function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const p = req.url.split('?')[0];
  if (req.method === 'GET' && (p === '/preview.html' || p === '/')) {
    fs.readFile(FILE, (e, d) => { if (e) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Hali kod yuborilmagan.'); } res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'ngrok-skip-browser-warning': '1' }); res.end(d); });
    return;
  }
  if (req.method === 'GET' && p === '/status') return send(res, 200, { ok: true, port: PORT });
  if (req.method === 'POST' && (p === '/run-local' || p === '/run-ngrok')) {
    if (!local(req)) return send(res, 403, { error: 'Faqat shu kompyuterdan.' });
    let s = '', n = 0;
    req.on('data', (c) => { n += c.length; if (n > 60e6) { req.destroy(); } else s += c; });
    req.on('end', async () => {
      let b; try { b = JSON.parse(s); } catch (e) { return send(res, 400, { error: 'JSON noto\'g\'ri.' }); }
      try { save(b); } catch (e) { return send(res, 500, { error: 'Faylga yozib bo\'lmadi: ' + e.message }); }
      const url = 'http://localhost:' + PORT + '/preview.html';
      if (p === '/run-local') return send(res, 200, { url });
      try { const t = await ensureNgrok(); send(res, 200, { url: t + '/preview.html', local: url }); }
      catch (e) { send(res, 502, { error: e.message, local: url }); }
    });
    return;
  }
  send(res, 404, { error: 'Topilmadi' });
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error('Varaq ko\'rish serveri: ' + PORT + '-port band (boshqa nusxa ishlayotgan bo\'lishi mumkin).');
  else console.error('Varaq ko\'rish serveri xatosi: ' + e.message);
});
server.listen(PORT, '127.0.0.1', () => console.log('Varaq ko\'rish serveri: http://localhost:' + PORT + '  (to\'xtatish: Ctrl+C)'));

process.on('exit', () => { try { if (ngrokProc && ngrokProc.exitCode === null) ngrokProc.kill(); } catch (e) {} });
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
