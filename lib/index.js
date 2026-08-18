/**
 * ============================================================================
 * dsh-qqmusic-player 宿主半侧(host half)—— QQ 音乐播放器的"后端"部分
 * ============================================================================
 *
 * 【来源】动态插件 qqmu-2 (pkg-19) 的 host.js 移植为正式落盘插件。
 *   正式插件运行在真实 Node 环境: 可直接 import node:child_process / node:fs,
 *   不再依赖动态沙箱的 subprocess / fs / sandboxPolicy 服务门面。
 *
 * 【职责】
 *   - 扫码登录: xui.ptlogin2.qq.com 协议(xlogin → ptqrshow → ptqrlogin 轮询
 *     → OAuth authorize → musicu.fcg QQLogin 换 qm_keyst 登录态)
 *   - 歌单: fcg_user_created_diss(创建的歌单) + musicu.fcg CgiGetDiss(我喜欢, dirid=201)
 *   - 歌曲: fcg_ucc_getcdinfo_byids_cp 拉歌单内歌曲(每页 500, 上限 5000)
 *   - 播放: vkey.GetVkeyServer 取 CDN 直链后, 由 /qqp/stream 路由 curl 实时转发音频
 *   - 所有网络请求 spawn curl.exe 完成(cookie 罐存文件), 响应落盘再读回
 *
 * 【对浏览器半暴露的接口】(原动态插件的 8 个 RPC 改为 HTTP POST)
 *   POST /qqp/rpc/<method>   method ∈ session / login/init / login/check /
 *   login/finish / login/logout / playlists / playlist/songs / song/url
 *   GET  /qqp/stream?mid=…   音频流代理(顺序播放/循环均由前端 audio 元素驱动)
 *
 * 【数据目录】沿用动态插件时期的 DSH 主目录(AppData/Roaming/Deepseek Harness EAC),
 *   登录态 qqplayer-state.b64 与接口缓冲无缝继承, 升级后免重新扫码。
 * ============================================================================
 */
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** 插件行 id(与 cordis.patch.yml 一致) */
const name = 'qqmusic-player';
/** 需要注入的服务: webServer(Web 服务器路由注册表) */
const inject = ['webServer'];

/** QQ 侧固定参数与 UA */
const APPID = '716027609';
const DAID = '383';
const THIRD = '100497308';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36';
const REF_PTL = 'https://xui.ptlogin2.qq.com/';
const REF_YQQ = 'https://y.qq.com/';
const OAUTH = 'https://graph.qq.com/oauth2.0/login_jump';

const esc = (s) => encodeURIComponent(s);
const NL = String.fromCharCode(10);
const TAB = String.fromCharCode(9);

/** 手写字节级 base64: 保证字节语义正确(qr 内容为 PNG 原始字节) */
const B64CH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const toB64 = (bytes) => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : -1;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : -1;
    out += B64CH[b0 >> 2];
    out += B64CH[((b0 & 3) << 4) | (b1 >= 0 ? b1 >> 4 : 0)];
    out += b1 >= 0 ? B64CH[((b1 & 15) << 2) | (b2 >= 0 ? b2 >> 6 : 0)] : '=';
    out += b2 >= 0 ? B64CH[b2 & 63] : '=';
  }
  return out;
};

/** 登录态(内存镜像, 持久化到 qqplayer-state.b64) */
let state = { uin: '', musickey: '', loginType: '' };
/** vkey 直链缓存: mid → {cdn, ct, ts}, 5 分钟有效 */
const vkeyCache = new Map();
/** 扫码会话表: id → {jar} */
const sessions = new Map();

const cookieHeader = () => 'uin=' + state.uin + (state.musickey ? '; qm_keyst=' + state.musickey + '; qqmusic_key=' + state.musickey : '');
const musicuComm = () => {
  const lt = state.musickey.slice(0, 3) === 'W_X' ? '1' : '2';
  return { cv: '4747474', v: '4747474', ct: '11', tmeAppID: 'qqmusic', format: 'json', inCharset: 'utf-8', outCharset: 'utf-8', uid: state.uin, qq: state.uin, authst: state.musickey, tmeLoginType: lt };
};

/** 解析 Netscape cookie 罐(TSV 7 列)取指定 cookie 值 */
function jarGet(jarTxt, cookieName) {
  let v = '';
  for (const raw of jarTxt.split(NL)) {
    const line = raw.split(String.fromCharCode(13)).join('');
    if (!line || line.indexOf('#') === 0) continue;
    const p = line.split(TAB);
    if (p.length >= 7 && p[5] === cookieName) {
      let val = p[6];
      if (val.length >= 2 && val[0] === '"' && val[val.length - 1] === '"') val = val.slice(1, -1);
      v = val;
    }
  }
  return v;
}
/** ptqrtoken 计算(qrsig 的 hash33) */
function hash33(s) { let e = 0; for (let i = 0; i < s.length; i++) e += (e << 5) + s.charCodeAt(i); return 2147483647 & e }
/** g_tk 计算(p_skey 的 hash33 变体, 种子 5381) */
function gtk33(s) { let e = 5381; for (let i = 0; i < s.length; i++) e += (e << 5) + s.charCodeAt(i); return 2147483647 & e }
function uuidv4() {
  const h = '0123456789abcdef';
  let s = '';
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) s += '-';
    else if (i === 14) s += '4';
    else if (i === 19) s += (Math.floor(Math.random() * 4) + 8).toString(16);
    else s += h[Math.floor(Math.random() * 16)];
  }
  return s;
}
/** ptqrlogin 响应编码探测: 优先 UTF-8, 检出替换符时降级 GBK */
const gbDecode = (bytes) => {
  let u = '';
  try { u = new TextDecoder('utf-8').decode(bytes) } catch (e) {}
  if (u.indexOf('ptuiCB') >= 0 || u.indexOf('\uFFFD\uFFFD') < 0) return u;
  try { return new TextDecoder('gbk').decode(bytes) } catch (e) { return u }
};

/**
 * 宿主插件主体: 注册 /qqp/rpc 与 /qqp/stream 两个前缀路由。
 * @param ctx - 插件上下文; ctx.webServer 为 Web 服务器路由注册表
 */
function apply(ctx) {
  // 数据目录: 沿用动态插件时期的 DSH 主目录, 登录态与接口缓冲无缝继承
  const root = process.env.APPDATA ? join(process.env.APPDATA, 'Deepseek Harness EAC') : '.';
  const statePath = join(root, 'qqplayer-state.b64');

  const readTxt = async (p) => { try { return await readFile(join(root, p), 'utf8') } catch (e) { return '' } };
  const writeTxt = async (p, c) => { try { await writeFile(join(root, p), String(c)) } catch (e) {} };
  const readBin = async (p, max) => {
    try {
      const b = await readFile(join(root, p));
      return b.subarray(0, max || 400000);
    } catch (e) { return new Uint8Array(0) }
  };

  async function loadState() {
    const t = await readTxt('qqplayer-state.b64');
    if (!t) return;
    try { const j = JSON.parse(atob(t.trim())); if (j && j.uin) state = { uin: String(j.uin), musickey: j.musickey || '', loginType: j.loginType || '' } } catch (e) {}
  }
  async function saveState() { await writeTxt('qqplayer-state.b64', toB64(new TextEncoder().encode(JSON.stringify(state)))) }

  /**
   * spawn curl.exe 并收集 stdout/stderr(各限 100KB 防异常响应爆内存)。
   * 接口响应一律 -o 落盘, stdout 通常只有 -w %{url_effective} 之类的短文本。
   * @param {string[]} argv curl 参数
   * @param {number} timeoutMs 超时毫秒数, 超时强杀并返回已收集内容
   */
  function run(argv, timeoutMs) {
    return new Promise((resolveP) => {
      const child = spawn('curl.exe', argv, { cwd: root, windowsHide: true });
      const outChunks = [];
      const errChunks = [];
      let outLen = 0;
      let errLen = 0;
      let settled = false;
      const finish = (exitCode) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveP({
          exit: exitCode,
          out: Buffer.concat(outChunks).toString('utf8'),
          err: Buffer.concat(errChunks).toString('utf8'),
        });
      };
      const timer = setTimeout(() => { try { child.kill() } catch (e) {} }, timeoutMs || 45000);
      child.stdout.on('data', (d) => { if (outLen < 100000) { outChunks.push(d); outLen += d.length } });
      child.stderr.on('data', (d) => { if (errLen < 100000) { errChunks.push(d); errLen += d.length } });
      child.on('error', () => finish(-1));
      child.on('close', (code) => finish(code));
    });
  }

  async function qrInitSession() {
    const id = 's' + Date.now() + Math.floor(Math.random() * 900 + 100);
    const jar = 'qqp-' + id + '.jar';
    const png = 'qqp-' + id + '.png';
    const xl = 'https://xui.ptlogin2.qq.com/cgi-bin/xlogin?appid=' + APPID + '&daid=' + DAID + '&style=33&login_text=%E7%99%BB%E5%BD%95&hide_title_bar=1&hide_border=1&target=self&s_url=' + esc(OAUTH) + '&pt_3rd_aid=' + THIRD + '&pt_feedback_link=https%3A%2F%2Fsupport.qq.com%2Fproducts%2F77942%3FcustomInfo%3D.appid100497308&theme=2&verify_theme=';
    await run(['-sS', '-c', jar, '-o', 'qqp-' + id + '.html', '-A', UA, '-e', REF_PTL, xl]);
    const ts = (Date.now() / 1000).toFixed(6);
    const qr = 'https://xui.ptlogin2.qq.com/ssl/ptqrshow?appid=' + APPID + '&e=2&l=M&s=3&d=72&v=4&t=' + ts + '&daid=' + DAID + '&pt_3rd_aid=' + THIRD + '&u1=' + esc(OAUTH);
    await run(['-sS', '-b', jar, '-c', jar, '-o', png, '-A', UA, '-e', REF_PTL, qr]);
    let bytes = await readBin(png, 200000);
    if (bytes.length === 0) {
      // 二维码偶发拉取失败(风控/网络抖动), 原样重试一次
      await run(['-sS', '-b', jar, '-c', jar, '-o', png, '-A', UA, '-e', REF_PTL, qr]);
      bytes = await readBin(png, 200000);
    }
    const qrsig = jarGet(await readTxt(jar), 'qrsig');
    if (!bytes.length || !qrsig) return { error: '二维码生成失败(网络或风控),请重试' };
    sessions.set(id, { jar });
    return { id, qr: 'data:image/png;base64,' + toB64(bytes), qrsig };
  }

  async function qrCheck(id) {
    const s = sessions.get(id);
    if (!s) return { code: -1, error: '会话不存在' };
    const jarTxt = await readTxt(s.jar);
    const qrsig = jarGet(jarTxt, 'qrsig');
    const loginSig = jarGet(jarTxt, 'pt_login_sig');
    const pl = 'https://xui.ptlogin2.qq.com/ssl/ptqrlogin?u1=' + esc(OAUTH) + '&ptqrtoken=' + hash33(qrsig) + '&ptredirect=0&h=1&t=1&g=1&from_ui=1&ptlang=2052&action=0-0-' + Date.now() + '&js_ver=26071711&js_type=1&login_sig=' + esc(loginSig) + '&pt_uistyle=40&aid=' + APPID + '&daid=' + DAID + '&pt_3rd_aid=' + THIRD + '&pt_js_version=c1987b96';
    await run(['-sS', '-b', s.jar, '-c', s.jar, '-o', 'qqp-' + id + '-pl.txt', '-A', UA, '-e', REF_PTL, pl]);
    const text = gbDecode(await readBin('qqp-' + id + '-pl.txt', 20000));
    const i = text.indexOf('ptuiCB(');
    if (i < 0) return { code: -1, raw: text.slice(0, 90) };
    // 解析 ptuiCB('code','...','jump',...) 回调的字符串参数
    const args = [];
    let p = text.indexOf("'", i);
    while (args.length < 6 && p >= 0) {
      const e = text.indexOf("'", p + 1);
      if (e < 0) break;
      args.push(text.slice(p + 1, e));
      p = text.indexOf("'", e + 1);
    }
    const code = args.length >= 1 ? parseInt(args[0], 10) : -1;
    const jump = args.length >= 3 ? args[2].split('&amp;').join('&') : '';
    return { code, jump };
  }

  async function qrFinish(id, jump) {
    const s = sessions.get(id);
    if (!s || !jump) return { error: '缺少跳转地址' };
    const jar = s.jar;
    await run(['-sS', '-L', '-b', jar, '-c', jar, '-o', 'qqp-' + id + '-jump.txt', '-A', UA, '-e', REF_PTL, jump]);
    const pSkey = jarGet(await readTxt(jar), 'p_skey');
    const redirectUri = 'https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=' + esc('https://y.qq.com/');
    const form = 'response_type=code&client_id=' + THIRD + '&redirect_uri=' + esc(redirectUri) + '&scope=' + esc('get_user_info,get_app_friends') + '&state=state&switch=&from_ptlogin=1&src=1&update_auth=1&openapi=1010_1030&g_tk=' + gtk33(pSkey) + '&auth_time=' + Date.now() + '&ui=' + uuidv4();
    const rA = await run(['-sS', '-L', '-b', jar, '-c', jar, '-o', 'qqp-' + id + '-auth.txt', '-w', '%{url_effective}', '-e', 'https://graph.qq.com/oauth2.0/login_jump', '-H', 'Content-Type: application/x-www-form-urlencoded', '--data', form, 'https://graph.qq.com/oauth2.0/authorize'], 60000);
    const finalUrl = rA.out || '';
    const cm = finalUrl.indexOf('code=');
    if (cm < 0) return { error: '授权未返回 code', finalUrl: finalUrl.slice(0, 200), stderr: rA.err.slice(0, 200) };
    let code = finalUrl.slice(cm + 5);
    const amp = code.indexOf('&');
    if (amp >= 0) code = code.slice(0, amp);
    code = decodeURIComponent(code);
    const payload = JSON.stringify({ comm: { g_tk: 5381, platform: 'yqq', ct: 24, cv: 0 }, req: { module: 'QQConnectLogin.LoginServer', method: 'QQLogin', param: { code: code } } });
    const rL = await run(['-sS', '-b', jar, '-c', jar, '-o', 'qqp-' + id + '-qqlogin.txt', '-e', REF_YQQ, '-H', 'Content-Type: application/json', '--data-raw', payload, 'https://u.y.qq.com/cgi-bin/musicu.fcg'], 60000);
    const jarTxt = await readTxt(jar);
    let uin = jarGet(jarTxt, 'uin').replace(/\D/g, '');
    if (!uin) uin = jarGet(jarTxt, 'p_uin').replace(/\D/g, '');
    let musicKey = jarGet(jarTxt, 'qm_keyst');
    if (!musicKey) musicKey = jarGet(jarTxt, 'qqmusic_key');
    const loginType = jarGet(jarTxt, 'login_type');
    if (!uin || !musicKey) return { error: '登录态获取失败', jarTail: jarTxt.split(NL).slice(-10).join(NL), loginExit: rL.exit, qqBody: (await readTxt('qqp-' + id + '-qqlogin.txt')).slice(0, 200) };
    state = { uin: uin, musickey: musicKey, loginType: loginType };
    await saveState();
    return { ok: true, uin: uin };
  }

  async function getCdnUrl(mid) {
    const hit = vkeyCache.get(mid);
    if (hit && Date.now() - hit.ts < 5 * 60 * 1000) return hit;
    const guid = Math.floor(Math.random() * 9e9 + 1e8).toString();
    const payload = JSON.stringify({ req_0: { module: 'vkey.GetVkeyServer', method: 'CgiGetVkey', param: { guid: guid, songmid: [mid], songtype: [0], uin: state.uin || '0', loginflag: state.uin ? 1 : 0, platform: '20' } }, comm: { uin: 0, format: 'json', ct: 24, cv: 0 } });
    const args = ['-sS', '-o', 'qqp-vkey.json', '-e', REF_YQQ, '-H', 'Content-Type: application/json', '-H', 'User-Agent: ' + UA, '-H', 'Cookie: ' + (state.uin ? cookieHeader() : 'uin=0')];
    await run(args.concat(['--data-raw', payload, 'https://u.y.qq.com/cgi-bin/musicu.fcg']), 60000);
    try {
      const j = JSON.parse(await readTxt('qqp-vkey.json'));
      const d = j.req_0 && j.req_0.data;
      const info = d && d.midurlinfo && d.midurlinfo[0];
      const sip = d && d.sip && d.sip[0];
      if (info && info.vkey && info.filename && sip) {
        let base = sip.indexOf('http') === 0 ? sip : 'https://' + sip;
        base = base.indexOf('http://') === 0 ? 'https://' + base.slice(7) : base;
        const u = base + info.filename + '?vkey=' + info.vkey + '&guid=' + guid + '&uin=' + (state.uin || '0') + '&fromtag=8';
        const ct = info.filename.indexOf('.m4a') >= 0 ? 'audio/mp4' : 'audio/mpeg';
        const rec = { cdn: u, ct: ct, ts: Date.now() };
        vkeyCache.set(mid, rec);
        return rec;
      }
    } catch (e) {}
    return null;
  }

  async function fetchPlaylists() {
    if (!state.uin) return { error: '未登录' };
    const url = 'https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss?hostuin=' + state.uin + '&size=50&page=1&format=json';
    await run(['-sS', '-o', 'qqp-diss.json', '-A', UA, '-e', REF_YQQ, '-H', 'Cookie: ' + cookieHeader(), url], 60000);
    const playlists = [];
    let encryptUin = '';
    try {
      const j = JSON.parse(await readTxt('qqp-diss.json'));
      if (j.code === 0 && j.data) {
        encryptUin = j.data.encrypt_uin || '';
        for (const d of (j.data.disslist || [])) {
          if (d.tid > 0) playlists.push({ tid: String(d.tid), name: d.diss_name, cover: d.diss_cover, count: d.song_cnt || 0 });
        }
      } else return { error: '歌单列表获取失败(code=' + j.code + ')' };
    } catch (e) { return { error: '歌单列表解析失败' } }
    // "我喜欢"歌单(dirid=201)单拉一次, 插到列表最前
    const payload = JSON.stringify({ comm: musicuComm(), 'music.srfDissInfo.DissInfo': { method: 'CgiGetDiss', module: 'music.srfDissInfo.DissInfo', param: { disstid: 0, dirid: 201, tag: true, song_begin: 0, song_num: 0, userinfo: true, orderlist: true, enc_host_uin: encryptUin } } });
    await run(['-sS', '-o', 'qqp-fav.json', '-e', REF_YQQ, '-H', 'Content-Type: application/json', '-H', 'User-Agent: ' + UA, '-H', 'Cookie: ' + cookieHeader(), '--data-raw', payload, 'https://u.y.qq.com/cgi-bin/musicu.fcg'], 60000);
    try {
      const fj = JSON.parse(await readTxt('qqp-fav.json'));
      const blk = fj['music.srfDissInfo.DissInfo'];
      const info = blk && blk.data && blk.data.dirinfo;
      if (info && info.id > 0) playlists.unshift({ tid: String(info.id), name: info.title || '我喜欢', cover: info.picurl || 'https://y.gtimg.cn/mediastyle/y/img/cover_love_300.jpg', count: info.songnum || 0, fav: true });
    } catch (e) {}
    vkeyCache.clear();
    return { playlists: playlists };
  }

  // ============================================================================
  // 歌单歌曲本地缓存(v1.1.0)
  //   - 内存 Map + 落盘 qqp-cache-songs.json(DSH 重启后缓存仍在)
  //   - key=歌单 tid, value={songs, ts}; 有效期 24h, 上限 20 个歌单(LRU 淘汰)
  //   - 客户端传 force=true 时绕过缓存强制重新拉取(歌曲列表头部"↻"按钮)
  // ============================================================================
  const SONGS_TTL = 24 * 60 * 60 * 1000;
  const SONGS_CACHE_MAX = 20;
  /** Map 保持插入序, 最旧在头部; 命中时 touch 移到尾部即 LRU */
  const songCache = new Map();
  let songCacheLoaded = false;

  async function loadSongCache() {
    if (songCacheLoaded) return;
    songCacheLoaded = true;
    try {
      const j = JSON.parse(await readTxt('qqp-cache-songs.json'));
      if (j && typeof j === 'object') for (const k of Object.keys(j)) songCache.set(k, j[k]);
    } catch (e) {}
  }
  async function saveSongCache() {
    while (songCache.size > SONGS_CACHE_MAX) {
      const oldest = songCache.keys().next().value;
      songCache.delete(oldest);
    }
    await writeTxt('qqp-cache-songs.json', JSON.stringify(Object.fromEntries(songCache)));
  }
  function touchSongCache(tid) {
    const v = songCache.get(tid);
    if (v) { songCache.delete(tid); songCache.set(tid, v) }
  }

  async function fetchPlaylistSongs(tid, force) {
    // ---- 本地缓存(v1.1.0): 命中且未过期直接返回, 避免每次打开歌单都全量拉取 ----
    await loadSongCache();
    const hit = songCache.get(tid);
    if (!force && hit && Date.now() - hit.ts < SONGS_TTL) {
      touchSongCache(tid); // LRU: 命中即移到"最新"端
      return { songs: hit.songs, cached: true };
    }
    const all = [];
    for (let begin = 0; begin < 5000; begin += 500) {
      const url = 'https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=' + tid + '&song_begin=' + begin + '&song_num=500&format=json';
      await run(['-sS', '-o', 'qqp-songs.json', '-A', UA, '-e', REF_YQQ, '-H', 'Cookie: ' + cookieHeader(), url], 60000);
      let j;
      try { j = JSON.parse(await readTxt('qqp-songs.json')) } catch (e) { break }
      const cd = j.cdlist && j.cdlist[0];
      const list = (cd && cd.songlist) || [];
      for (const s of list) {
        if (!s.songmid) continue;
        all.push({ mid: s.songmid, name: s.songname, artist: ((s.singer || []).map((x) => x.name)).join(' / '), album: s.albumname, cover: s.albummid ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + s.albummid + '.jpg' : '' });
      }
      if (list.length < 500 || !cd || !cd.total_song_num || all.length >= cd.total_song_num) break;
    }
    // 写入缓存并落盘(覆盖旧条目, 超上限淘汰最旧)
    songCache.delete(tid);
    songCache.set(tid, { songs: all, ts: Date.now() });
    await saveSongCache();
    return { songs: all };
  }

  /** RPC 方法表: 与原动态插件 harness.handle 的 8 个方法一一对应 */
  const rpcHandlers = {
    'session': async () => ({ ok: !!state.uin, uin: state.uin }),
    'login/init': async () => { try { const r = await qrInitSession(); return { id: r.id, qr: r.qr } } catch (e) { return { error: String((e && e.message) || e) } } },
    'login/check': async (a) => { try { return await qrCheck(String((a && a.id) || '')) } catch (e) { return { code: -1, error: String((e && e.message) || e) } } },
    'login/finish': async (a) => { try { return await qrFinish(String((a && a.id) || ''), String((a && a.jump) || '')) } catch (e) { return { error: String((e && e.stack) || e) } } },
    'login/logout': async () => { state = { uin: '', musickey: '', loginType: '' }; await writeTxt('qqplayer-state.b64', ''); return { ok: true } },
    'playlists': async () => { try { return await fetchPlaylists() } catch (e) { return { error: String((e && e.message) || e) } } },
    'playlist/songs': async (a) => { try { return await fetchPlaylistSongs(String((a && a.tid) || ''), !!(a && a.force)) } catch (e) { return { error: String((e && e.message) || e) } } },
    'song/url': async (a) => ({ url: '/qqp/stream?mid=' + String((a && a.mid) || '') }),
  };

  // 路由一: RPC 入口 POST /qqp/rpc/<method>(method 可含斜杠, 如 login/init)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/qqp/rpc',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const method = url.pathname.replace(/^\/qqp\/rpc\/?/, '');
      const handler = rpcHandlers[method];
      const reply = (status, obj) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
        res.end(JSON.stringify(obj));
      };
      if (!handler) { reply(404, { error: 'unknown method: ' + method }); return }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      let args = {};
      try { args = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch (e) {}
      reply(200, await handler(args));
    },
  }), 'qqmusic-player: /qqp/rpc');

  // 路由二: 音频流代理 GET /qqp/stream?mid=…(vkey 取直链 → curl 拉流 → 实时转发)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/qqp/stream',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const mid = url.searchParams.get('mid') || '';
      if (!mid) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'missing mid' })); return }
      let rec = null;
      try { rec = await getCdnUrl(mid) } catch (e) {}
      if (!rec) { res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: '无法获取播放地址(可能无版权或需要会员)' })); return }
      const child = spawn('curl.exe', ['-s', '-L', '-A', UA, '-e', REF_YQQ, rec.cdn], { cwd: root, windowsHide: true });
      res.writeHead(200, { 'content-type': rec.ct || 'audio/mpeg', 'accept-ranges': 'none', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
      let ended = false;
      const finish = () => { if (!ended) { ended = true; try { res.end() } catch (e) {} } };
      child.stdout.on('data', (d) => { try { res.write(d) } catch (e) {} });
      child.on('error', finish);
      child.on('close', finish);
      // 客户端断开(切歌/暂停卸载)时立即终止 curl, 不浪费带宽
      req.on('close', () => { try { child.kill() } catch (e) {} });
    },
  }), 'qqmusic-player: /qqp/stream');

  loadState();
}

export { apply, inject, name };
