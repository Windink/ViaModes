'use strict';

// ============================================================
// 选集：把「这一页有哪些集」认出来，做成能直接点的网格。
//
// 两类来源，行为完全不同，必须分开标注，否则用户点了不知道会发生什么：
//   page  —— 页面上真实的剧集链接（<a href> / data-href），点它会跳到那一集，
//            跳完靠 autoNextLast 让新页面自动接着播；
//   el    —— 站点用 JS 原地切集、没有可跳转地址的元素，点它等于替用户点一下，
//            再重新嗅探，看页面有没有吐出新的视频地址；
//   media —— 已经嗅探到的多条媒体直链本身就是分集（同模板不同数字），
//            点它不跳页，直接换源重开播放器，最快。
//
// 为什么不按「页面上有多少个带数字的链接」直接列出来：
// 影视页里带数字的链接一大堆（年份、播放量、相关推荐、广告位），
// 全列出来就是一屏垃圾。这里按「URL 数字模板」分组，只取成员最多、
// 且集数互不重复的那一组；当前页所在模板额外加权，保证选出的是本剧的选集，
// 而不是侧栏「相关推荐」的另一部剧。
// ============================================================

var VV_EP_MAX_LINKS = 3000;   // 一次最多遍历这么多 a[href]，防止超大页面卡顿
var VV_EP_MAX_ELS = 1200;     // 无 href 的候选元素上限
var VV_EP_MAX_CELLS = 200;    // 网格最多 200 集
var VV_EP_BAD_TEXT = /预告|花絮|评论|下载|演员|简介|详情|全集|更新至|更多|排行榜|会员|VIP|线路|播放地址|收藏|分享|广告/;
var VV_EP_DATA_KEYS = ['data-href', 'data-url', 'data-link', 'data-ep'];
var VV_EP_EL_RX = '[data-href],[data-url],[data-link],[data-ep],[data-num],[onclick]';

// 从可见文本里读集数。返回 null = 这不是一集（和第 0 集区分开）。
// 只认三种写法：「第12集 / 12话 / EP12」「12」「12」这类纯数字短文本；
// 带年份、播放量的长文本一概不认。
function vvEpNum(text) {
    var t = String(text === undefined || text === null ? '' : text)
        .replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!t || VV_EP_BAD_TEXT.test(t)) return null;
    var m = /(?:第\s*)?(\d{1,4})\s*(?:集|话|話|期|回|部)/.exec(t);
    if (!m) m = /(?:^|[^a-z])ep\.?\s*(\d{1,4})(?:$|[^a-z])/i.exec(t);
    if (!m) m = /^(\d{1,3})$/.exec(t);
    if (!m) return null;
    var n = parseInt(m[1], 10);
    return (n >= 0 && n <= 9999) ? n : null;
}

// URL 模板：把「会随集变化的数字」归一成 #，query 只保留键名（token / 时间戳的值每次都不同）。
// /play/1.html?t=111 与 /play/2.html?t=222 → 同一模板；
// /play/1.html 与 /detail/1.html → 不同模板，不会被混成一部剧。
//
// 不能对整条 path 直接 replace(/\d+/g,'#')：真实站点常用随机 ID 当播放页地址，
// 央视网就是 /2020/05/28/VIDE30h8zPNlq5WoButIy45J200528.shtml 这种，
// 每集 VID 里数字的位置和个数都不同，逐位替换会把同一部剧的 31 集拆成 31 个模板，
// 每组只剩 1 条、全被丢掉，选集列表直接空白。所以按路径段处理：
//   · 纯数字段（年份 / 集数 / 分页）→ #
//   · 短的字母数字段（ep1.mp4 / seg3.ts）→ 数字换 #，保留名字
//   · 长的字母数字混合段整体当成一条 ID → 「字母前缀 + #id + 扩展名」
//     前缀保留下来是为了让同一站点里不同剧的 ID 前缀仍有区分度。
function vvEpTemplate(u) {
    var s = String(u || '').split('#')[0];
    var q = s.indexOf('?');
    var segs = (q >= 0 ? s.slice(0, q) : s).split('/');
    for (var i = 0; i < segs.length; i++) {
        var seg = segs[i];
        if (!seg) continue;
        if (/^\d{1,4}$/.test(seg)) { segs[i] = '#'; continue; }
        if (!/\d/.test(seg) || !/[a-z]/i.test(seg)) continue;
        var ext = /\.[a-z0-9]{2,5}$/i.exec(seg);
        if (seg.length >= 8) {
            var lead = /^[a-z]{2,4}/i.exec(seg);
            segs[i] = (lead ? lead[0] : '') + '#id' + (ext ? ext[0] : '');
        } else {
            segs[i] = seg.replace(/\d+/g, '#');
        }
    }
    return vvEpJoinKeys(segs.join('/'), s, q);
}

// query 只留键名：token / 时间戳 / 签名这类值每次请求都不同，
// 留着会把同一集拆成两个模板。两套模板（ID 模板 / 数字模板）共用这一段。
function vvEpJoinKeys(path, s, q) {
    if (q < 0) return path;
    var keys = [];
    var parts = s.slice(q + 1).split('&');
    for (var i = 0; i < parts.length && i < 12; i++) {
        var k = parts[i].split('=')[0];
        if (k && keys.indexOf(k) < 0) keys.push(k);
    }
    return path + '?' + keys.sort().join('&');
}

// 数字模板：每个路径段里的数字一律换 #，不按长短区分。
// vvEpTemplate 把「长混合段」整体当一条 ID，是为了不把央视网那种随机 VID 拆成 31 个模板；
// 代价是 ep1.mp4 / ep10.mp4（seg1.ts / seg10.ts 同理）会被劈成两组：1-9 一组、10 集起另一组，
// 12 集剧于是只剩 1-9 集，第 9 集起「下一集」直接消失。
// 所以每个候选同时算两套模板，各自分组后取分高的那组：
// 随机 VID 靠 ID 模板聚拢，连续编号靠数字模板聚拢，两种站点都不吃亏。
function vvEpTemplateNum(u) {
    var s = String(u || '').split('#')[0];
    var q = s.indexOf('?');
    var segs = (q >= 0 ? s.slice(0, q) : s).split('/');
    for (var i = 0; i < segs.length; i++) {
        if (segs[i]) segs[i] = segs[i].replace(/\d+/g, '#');
    }
    return vvEpJoinKeys(segs.join('/'), s, q);
}

function vvEpSameHost(u) {
    try { return new URL(u, location.href).hostname === location.hostname; } catch (e) { return false; }
}

function vvEpAbs(raw) {
    if (!raw) return '';
    var r = String(raw).trim();
    if (!r || r === '#' || /^(?:javascript|mailto|tel|data):/i.test(r)) return '';
    try { return vvAbsUrl(r, location.href); } catch (e) { return ''; }
}

// 从一组候选里挑「最像选集」的一组：成员数最多，当前页所在模板加权。
// 同集数只保留第一条（站点常给同一集配多个线路/清晰度链接）。
// curTems 传 { template, tplNum }：两套模板各自分组、去重、算分，取分高的那一组，
// 得分相同（都是同一批成员）时先算的那套优先，顺序固定便于复现。
function vvEpPickGroup(cands, curTems) {
    var KEYS = ['template', 'tplNum'];
    var best = [], bestScore = 0;
    for (var m = 0; m < KEYS.length; m++) {
        var key = KEYS[m];
        var curT = curTems ? curTems[key] : '';
        var groups = {}, order = [];
        for (var i = 0; i < cands.length; i++) {
            var t = cands[i][key];
            if (!t) continue;
            if (!groups[t]) { groups[t] = []; order.push(t); }
            groups[t].push(cands[i]);
        }
        for (var j = 0; j < order.length; j++) {
            var t2 = order[j];
            var arr = groups[t2];
            if (arr.length < 2) continue;
            var seen = {}, list = [];
            for (var k = 0; k < arr.length; k++) {
                var num = arr[k].num;
                if (seen[num]) continue;
                seen[num] = 1;
                list.push(arr[k]);
            }
            // 去重后不足 2 集就不是选集（同一集的多条线路 / 清晰度链接会在这里被刷掉）
            if (list.length < 2) continue;
            var score = list.length * 2 + (t2 === curT ? 60 : 0);
            if (score > bestScore) { bestScore = score; best = list; }
        }
    }
    if (!best.length) return [];
    best.sort(function (a, b) { return a.num - b.num; });
    return best.slice(0, VV_EP_MAX_CELLS);
}

function vvEpCollectLinks() {
    var out = [];
    var list = [];
    try { list = document.querySelectorAll('a[href]'); } catch (e) { return out; }
    var n = Math.min(list.length, VV_EP_MAX_LINKS);
    for (var i = 0; i < n; i++) {
        var a = list[i];
        var txt = '';
        try { txt = a.textContent || a.getAttribute('title') || ''; } catch (e1) {}
        var num = vvEpNum(txt);
        if (num === null) continue;
        var raw = '';
        try { raw = a.getAttribute('href'); } catch (e2) {}
        var full = vvEpAbs(raw);
        if (!full || !vvEpSameHost(full)) continue;   // 外域推荐位不进选集
        out.push({
            kind: 'page', num: num, label: String(num), href: full,
            template: vvEpTemplate(full), tplNum: vvEpTemplateNum(full), el: a, title: txt.slice(0, 30)
        });
    }
    return out;
}

// 站点用 JS 原地切集：<li onclick="play(3)">第3集</li>。
// 这类元素没有 href，只能替用户点一下；同一父容器视为同一个选集组。
function vvEpCollectEls() {
    var out = [];
    var list = [];
    try { list = document.querySelectorAll(VV_EP_EL_RX); } catch (e) { return out; }
    var n = Math.min(list.length, VV_EP_MAX_ELS);
    var seq = 0;
    for (var i = 0; i < n; i++) {
        var el = list[i];
        // a[href] 已经在 links 组里处理过，别重复
        try { if (el.tagName === 'A' && el.getAttribute('href')) continue; } catch (e0) {}
        var txt = '';
        try { txt = el.textContent || el.getAttribute('title') || ''; } catch (e1) {}
        var num = vvEpNum(txt);
        if (num === null) {
            var dn = '';
            try { dn = el.getAttribute('data-num') || ''; } catch (e2) {}
            if (/^\d{1,4}$/.test(dn)) num = parseInt(dn, 10);
        }
        if (num === null) continue;
        var href = '';
        for (var d = 0; d < VV_EP_DATA_KEYS.length; d++) {
            var v = '';
            try { v = el.getAttribute(VV_EP_DATA_KEYS[d]) || ''; } catch (e3) {}
            var abs = vvEpAbs(v);
            if (abs && vvEpSameHost(abs)) { href = abs; break; }
        }
        var p = null;
        try { p = el.parentNode; } catch (e4) {}
        var group = '';
        if (p) {
            if (!p._vvEpGroup) { seq++; p._vvEpGroup = 'el' + Date.now().toString(36) + '_' + seq; }
            group = p._vvEpGroup;
        }
        out.push({
            kind: href ? 'page' : 'el', num: num, label: String(num),
            href: href || '', template: href ? vvEpTemplate(href) : group,
            tplNum: href ? vvEpTemplateNum(href) : group,
            el: el, title: txt.slice(0, 30)
        });
    }
    return out;
}

// 媒体直链的集号只从地址里「像集号的那个位置」取，不能用 vvNumInfo：
// 后者取的是 URL 里最后一个数字，对 ep1.mp4 / ep2.mp4 一律读成 4（扩展名 mp4），
// 三条不同集会被去重成一条，选集组直接消失。
//
// 解析优先级（三档，vvEpBumpUrl 必须走同一套规则，两处保持同步）：
//   ① 查询串里白名单键的纯数字值 —— search 与 hash 都看（?ep=3、#ep=3、#/play?ep=3）。
//      白名单分两档：先认明确叫「集」的键（ep/eps/episode/num/ji/e），
//      再退到 vid/id/play/p —— 大量站点把集号放在 ?vid=3 里，不认整组媒体选集就没了。
//      值允许 1~4 位（含前导零），?ep=0003 也要认。
//   ② 文件名主干里最后一段数字（ep10.mp4 → 10；扩展名里的 mp4 / m3u8 不算）。
//   ③ 最后一个纯数字路径段（/v/3/seg.ts → 3）。
// 三档都认不出就返回 null —— **绝不能按到达顺序编号**：嗅探是异步的，
// 到达顺序和集号毫无关系，编出来的「下一集」是随机的一条。
// 集号上限 999（vvEpNumInCands 依赖这个上限把年份 / 码率数字挡在外面）。
var VV_EP_QKEYS = [/^(?:ep|eps|episode|num|ji|e)$/i, /^(?:vid|id|play|p)$/i];

// 定位集号那串数字在原串里的位置：{ num, len, pos, base }。
// vvEpMediaNum 只读 num；vvEpBumpUrl 靠 pos/len 把同一处数字 +1 并保留零填充宽度。
function vvEpNumLocate(u) {
    var s = String(u || '');
    var hit = null;
    for (var t = 0; t < VV_EP_QKEYS.length && !hit; t++) hit = vvEpQueryNum(s, VV_EP_QKEYS[t]);
    if (!hit) hit = vvEpFileNum(s);
    if (!hit) hit = vvEpDirNum(s);
    if (!hit) return null;
    if (!(hit.num >= 0 && hit.num <= 999)) return null;
    return hit;
}

// ① 扫 search 与 hash 两段。站点常把查询串塞进 hash（#/play?ep=3），
// 所以 '?' 在 hash 段内同样是分隔符；只收纯数字值，pos 记的是值在原串里的偏移。
function vvEpQueryNum(s, keyRx) {
    var zones = [];
    var qi = s.indexOf('?'), hi = s.indexOf('#');
    if (qi >= 0) zones.push([qi + 1, hi > qi ? hi : s.length]);
    if (hi >= 0) zones.push([hi + 1, s.length]);
    for (var z = 0; z < zones.length; z++) {
        var from = zones[z][0], to = zones[z][1];
        var body = s.slice(from, to);
        var start = 0;
        for (var i = 0; i <= body.length; i++) {
            if (i !== body.length && body[i] !== '&' && body[i] !== '?') continue;
            var part = body.slice(start, i);
            var eq = part.indexOf('=');
            if (eq > 0 && keyRx.test(part.slice(0, eq))) {
                var v = part.slice(eq + 1);
                var dv = v;
                try { dv = decodeURIComponent(v); } catch (e) {}
                // 解码后长度变了就说明值被百分号编码过，pos/len 对不上，
                // 宁可不认也不能让 vvEpBumpUrl 改错位置
                if (/^\d{1,4}$/.test(dv) && dv.length === v.length) {
                    return { num: parseInt(dv, 10), len: dv.length, pos: from + start + eq + 1, base: s };
                }
            }
            start = i + 1;
        }
    }
    return null;
}

// ② 文件名主干里最后一段数字。扩展名（.mp4 / .m3u8 / .ts）里的数字必须排除，
// 否则 ep1.mp4 会读成 4、x.m3u8 会读成 8。
function vvEpFileNum(s) {
    var cut = s.length;
    var qi = s.indexOf('?'), hi = s.indexOf('#');
    if (qi >= 0) cut = qi;
    if (hi >= 0 && hi < cut) cut = hi;
    var path = s.slice(0, cut);
    var fileStart = path.lastIndexOf('/') + 1;
    var file = path.slice(fileStart);
    var ext = /\.[a-z0-9]{2,5}$/i.exec(file);
    var stemEnd = ext ? ext.index : file.length;
    var last = null, m, rx = /\d+/g;
    while ((m = rx.exec(file)) !== null) {
        if (m.index + m[0].length > stemEnd) break;
        last = { num: parseInt(m[0], 10), len: m[0].length, pos: fileStart + m.index, base: s };
    }
    return last;
}

// ③ 最后一个纯数字路径段：集号放在目录里的站点（/v/3/seg.ts）只能靠这一档。
function vvEpDirNum(s) {
    var cut = s.length;
    var qi = s.indexOf('?'), hi = s.indexOf('#');
    if (qi >= 0) cut = qi;
    if (hi >= 0 && hi < cut) cut = hi;
    var segs = s.slice(0, cut).split('/');
    var off = 0, hit = null;
    for (var i = 0; i < segs.length; i++) {
        if (/^\d{1,4}$/.test(segs[i])) hit = { num: parseInt(segs[i], 10), len: segs[i].length, pos: off, base: s };
        off += segs[i].length + 1;
    }
    return hit;
}

function vvEpMediaNum(u) {
    var hit = vvEpNumLocate(u);
    return hit ? hit.num : null;
}

// 嗅探到的多条直链若呈「同模板不同数字」，本身就是一套选集，点它不用跳页。
// 排除纯音频 / 音轨清单 / blob 死链，并把 720p、1080p 这类码率数字挡在外面。
// 分组与页面链接走同一个 vvEpPickGroup：两套模板（ID / 数字）各算一遍取分高的那组，
// 否则 ep1.mp4 与 ep10.mp4 会被劈成两组、只留下一半集号。
function vvEpCollectMedia() {
    var cands = [];
    for (var i = 0; i < VV.items.length; i++) {
        var it = VV.items[i];
        if (!it || !it.url || it.type === 'BLOB' || it.type === 'AUDIO') continue;
        if (it.type === 'HLS' && vvLooksLikeAudioHls(it.url)) continue;
        if (/\d{3,4}p(?:\.|_|\/|$)/i.test(it.url)) continue;
        var num = vvEpMediaNum(it.url);
        // 认不出集号就整条不收。以前这里退回「i + 1」（到达顺序），嗅探是异步的，
        // 排出来的集号和真实集号无关，「下一集」会指到随机一条上。
        if (num === null || num < 0 || num > 999) continue;
        cands.push({
            kind: 'media', num: num, label: String(num), item: it, href: it.url,
            template: vvEpTemplate(it.url), tplNum: vvEpTemplateNum(it.url)
        });
    }
    // 媒体组没有「当前页模板」可加权（当前页地址不是媒体地址），传 null 只按成员数取最大的一组
    return vvEpPickGroup(cands, null);
}

// 站点给「当前集」加的选中态：优先信 DOM，比从 URL 里猜数字可靠。
// 选中态可能挂在 <a> 自己，也可能挂在外层 <li>，两级都看。
function vvEpIsCurrentEl(el) {
    var RX = /(?:^|[\s_-])(?:on|cur|current|active|selected|now|playing)(?:$|[\s_-])/i;
    try {
        if (el.getAttribute && /^(?:page|true)$/i.test(el.getAttribute('aria-current') || '')) return true;
    } catch (e0) {}
    for (var k = 0, p = el; k < 2 && p; k++) {
        try {
            var c = p.className;
            if (c && typeof c === 'object' && c.baseVal !== undefined) c = c.baseVal;
            if (RX.test(String(c || ''))) return true;
        } catch (e1) {}
        try { p = p.parentNode; } catch (e2) { break; }
    }
    return false;
}

// 集号必须在这组候选里恰好出现一次才采信，避免把年份 / 播放量当集数。
function vvEpNumInCands(n, page) {
    if (n === null || n < 0 || n > 999) return -1;
    var hit = 0;
    for (var i = 0; i < page.length; i++) if (page[i].num === n) hit++;
    return hit === 1 ? n : -1;
}

// URL 里的数字只是最后兜底，而且必须长得像集号：/play/3.html、?ep=3、#ep=3。
// 不能再拿整条 URL 的「最后一个数字」当集号——路径里的 /e2e/、CDN 主机名、
// 重定向后随机 ID 里的数字都会命中，真机上表现为「高亮永远停在第 2 集」。
function vvEpNumFromUrl(page) {
    var s = location.href;
    var m = /(?:[?&#])(?:ep|p|num|play|episode)[=:_-]?(\d{1,3})(?=$|[&#])/i.exec(s);
    if (!m) {
        var last = s.split('#')[0].split('?')[0].split('/').pop() || '';
        m = /^(\d{1,3})(?:\.[a-z0-9]{2,5})?$/i.exec(last);
    }
    return m ? vvEpNumInCands(parseInt(m[1], 10), page) : -1;
}

function vvEpCurrent(page, media) {
    var hereFull = location.href;
    var here = hereFull.split('#')[0];
    var res = { page: -1, media: -1 };
    // 播放器内原地换集（「下一集」/选集直链）之后，地址和 DOM 选中态都还停在原来那一集，
    // 只有 VV._curEp 是准的：它由换集那一侧写、关播放器时清。
    // 注意仍要确认这一集在这组候选里，否则整组认错时会把高亮钉在不存在的格子上。
    var over = -1;
    if (VV._curEp && VV._curEp.num >= 0) over = vvEpNumInCands(VV._curEp.num, page);
    if (over >= 0) {
        res.page = over;
    } else {
        // 先比完整地址（带 #ep=3 的站内锚点式选集），再比去掉锚点的地址
        for (var h = 0; h < page.length; h++) {
            if (page[h].href && page[h].href === hereFull) { res.page = page[h].num; break; }
        }
        if (res.page < 0) {
            for (var i = 0; i < page.length; i++) {
                if (page[i].href && page[i].href.split('#')[0] === here) { res.page = page[i].num; break; }
            }
        }
        // 跨页面选集常见：每集一个随机 ID 地址，还会重定向，URL 里根本没有集号。
        // 这时站点 DOM 上的选中态、以及标题里的「第 N 集」才是唯一可靠信号。
        if (res.page < 0) {
            for (var a = 0; a < page.length; a++) {
                if (vvEpIsCurrentEl(page[a].el)) { res.page = page[a].num; break; }
            }
        }
        if (res.page < 0) {
            // 「第 7 集」和「第7集」都要认，标题里有没有空格全看站点
            var tm = /(?:第\s*|EP\.?\s*)(\d{1,4})\s*(?:集|话|話|期|回|部)/i.exec(document.title || '');
            if (tm) res.page = vvEpNumInCands(parseInt(tm[1], 10), page);
        }
        // URL 里的数字只是最后兜底，随机 ID / 重定向页面上它纯属噪声，
        // 所以排在 DOM 和标题之后，且只认明确像集号的那几个位置。
        if (res.page < 0) res.page = vvEpNumFromUrl(page);
    }
    try {
        var cur = VV.active && VV.active.item ? VV.active.item.url : '';
        for (var k = 0; k < media.length; k++) if (media[k].item.url === cur) { res.media = media[k].num; break; }
    } catch (e2) {}
    return res;
}

// 扫描结果缓存 800ms：菜单项要显示集数，紧跟着点开面板不该把 DOM 再遍历两遍。
function vvEpisodesScan(force) {
    if (!force && VV._epCache && VV._epCache.data && Date.now() - VV._epCache.ts < 800) return VV._epCache.data;
    var curTems = { template: vvEpTemplate(location.href), tplNum: vvEpTemplateNum(location.href) };
    var links = vvEpCollectLinks();
    var els = vvEpCollectEls();
    var page = vvEpPickGroup(links, curTems);
    // 链接组已经能认出选集时，不再混入 JS 元素组，避免同一集出现两格
    if (!page.length) page = vvEpPickGroup(els, curTems);
    var media = vvEpCollectMedia();
    var data = {
        page: page, media: media, current: vvEpCurrent(page, media),
        linkCands: links.length, elCands: els.length, curTemplate: curTems.template
    };
    VV._epCache = { ts: Date.now(), data: data };
    return data;
}

// 诊断：列表没出来时，先搞清是「页面没有剧集链接」还是「我们没认出来」。
function vvEpisodesDiag() {
    var links = vvEpCollectLinks();
    var els = vvEpCollectEls();
    var counts = {}, top = [];
    for (var i = 0; i < links.length; i++) counts[links[i].template] = (counts[links[i].template] || 0) + 1;
    for (var t in counts) top.push({ template: t, n: counts[t] });
    top.sort(function (a, b) { return b.n - a.n; });
    var d = vvEpisodesScan(true);
    return {
        aLinks: (function () { try { return document.querySelectorAll('a[href]').length; } catch (e) { return -1; } })(),
        linkCands: links.length,
        elCands: els.length,
        topGroups: top.slice(0, 3),
        curTemplate: d.curTemplate,
        sniffed: VV.items.length,
        page: d.page.length,
        media: d.media.length,
        current: d.current
    };
}

function vvEpisodesDiagnose() {
    var d = vvEpisodesDiag();
    var L = [];
    L.push('页面地址: ' + location.href.slice(0, 90));
    L.push('a[href] 总数: ' + d.aLinks + ' / 文本像集数的: ' + d.linkCands);
    L.push('JS 切集候选元素: ' + d.elCands);
    L.push('嗅探到的媒体: ' + d.sniffed + ' 条');
    L.push('当前 URL 模板: ' + d.curTemplate.slice(0, 90));
    for (var i = 0; i < d.topGroups.length; i++) {
        L.push('链接模板 ' + (i + 1) + ': ' + d.topGroups[i].n + ' 条 · ' + d.topGroups[i].template.slice(0, 80));
    }
    L.push('最终选集: 页面链接 ' + d.page + ' 集 / 媒体直链 ' + d.media + ' 集');
    L.push('当前集: 页面 ' + d.current.page + ' / 媒体 ' + d.current.media);
    alert('选集 诊断（复制反馈给开发者）\n\n' + L.join('\n') +
        '\n\n判读：\n· 「文本像集数」为 0 → 站点剧集不是数字文本，或还没渲染出来，先播一下视频再打开选集\n· 模板条数 ≥2 但「最终选集」为 0 → 集数重复/不在本站，把模板发我\n· 只有「媒体直链」有集 → 直接换源即可，不用跳页');
    return L.join('\n');
}

function vvEpisodesClose() {
    try {
        var w = document.getElementById('vv-ep-wrap');
        if (w) { w.classList.remove('open'); var g = w.querySelector('.vv-ep-grid'); if (g) g.innerHTML = ''; }
    } catch (e) {}
    VV._epOpen = false;
    // 关播放器 / 关面板都意味着「这一轮切集不要了」：不收掉扫描窗，
    // 定时器会在 3.6s 后自己把播放器弹回来
    try { vvEpGoAbort(); } catch (eA) {}
    try { if (ROOT) ROOT.classList.remove('ep-open'); } catch (e2) {}
    // 挑完集把控制栏重新点亮并重新计时，否则用户会觉得「点一下界面全没了」
    try { if (VV.playerActive) vvShowCS(); } catch (e3) {}
}

function vvEpEnsureWrap() {
    var w = document.getElementById('vv-ep-wrap');
    if (w) return w;
    w = vvEl('div', 'vv-ep-wrap');
    w.id = 'vv-ep-wrap';
    var box = vvEl('div', 'vv-ep');
    var head = vvEl('div', 'vv-ep-head');
    var title = vvEl('div', 'vv-ep-title', '选集');
    var btnRefresh = vvEl('button', 'vv-ep-btn', '刷新');
    var btnClose = vvEl('button', 'vv-ep-btn');
    btnClose.innerHTML = vvIcon('close', 14);
    btnClose.title = '关闭';
    btnClose.setAttribute('aria-label', '关闭');
    head.appendChild(title);
    head.appendChild(btnRefresh);
    head.appendChild(btnClose);
    var note = vvEl('div', 'vv-ep-note', '');
    var grid = vvEl('div', 'vv-ep-grid');
    var foot = vvEl('div', 'vv-ep-foot', '');
    box.appendChild(head);
    box.appendChild(note);
    box.appendChild(grid);
    box.appendChild(foot);
    w.appendChild(box);
    document.documentElement.appendChild(w);
    btnRefresh.addEventListener('click', function () {
        vvEpRender(vvEpisodesScan(true));
        vvToast('已重新扫描本页');
    });
    btnClose.addEventListener('click', vvEpisodesClose);
    w.addEventListener('click', function (e) { if (e.target === w) vvEpisodesClose(); });
    w.addEventListener('touchstart', function () { w._touching = true; }, { passive: true });
    w.addEventListener('touchend', function () { w._touching = false; }, { passive: true });
    return w;
}

function vvEpAddSection(frag, label, sub, list, curNum) {
    if (!list.length) return;
    var h = vvEl('div', 'vv-ep-sec', vvEscape(label) + (sub ? ' · ' + vvEscape(sub) : ''));
    frag.appendChild(h);
    var row = vvEl('div', 'vv-ep-cells');
    for (var i = 0; i < list.length; i++) {
        var ep = list[i];
        var cell = vvEl('div', 'vv-ep-cell' + (ep.num === curNum ? ' on' : ''), vvEscape(ep.label));
        cell.setAttribute('data-num', String(ep.num));
        cell.setAttribute('data-kind', ep.kind);
        cell.setAttribute('role', 'button');
        cell.setAttribute('aria-label', '第 ' + ep.num + ' 集');
        cell.title = '第 ' + ep.num + ' 集' + (ep.title ? ' · ' + ep.title : '');
        cell._ep = ep;
        cell.addEventListener('click', function () { vvEpGo(this._ep); });
        row.appendChild(cell);
    }
    frag.appendChild(row);
}

function vvEpRender(data) {
    var w = vvEpEnsureWrap();
    var title = w.querySelector('.vv-ep-title');
    var note = w.querySelector('.vv-ep-note');
    var grid = w.querySelector('.vv-ep-grid');
    var foot = w.querySelector('.vv-ep-foot');
    var total = data.page.length + data.media.length;
    if (title) title.innerHTML = '选集 · ' + total + ' 集';
    if (note) {
        note.innerHTML = data.page.length
            ? '点集数会打开该集页面' + (VV.cfg.epAutoPlay ? '并自动续播' : '') + '；蓝色为当前集'
            : '下面是已嗅探到的分集视频地址，点集数直接换源、不跳页';
    }
    if (foot) {
        foot.innerHTML = (data.media.length ? '视频直链换源无需跳页 · ' : '') +
            '找不到想要的集？先播放一下视频再点「刷新」';
    }
    if (grid) {
        var frag = document.createDocumentFragment();
        vvEpAddSection(frag, '本页剧集', data.page.length ? String(data.page.length) + ' 集' : '',
            data.page, data.current.page);
        vvEpAddSection(frag, '嗅探到的视频', data.media.length ? String(data.media.length) + ' 集' : '',
            data.media, data.current.media);
        grid.innerHTML = '';
        grid.appendChild(frag);
    }
}

function vvEpisodesOpen() {
    vvEnsureStyle();
    var data = vvEpisodesScan(true);
    if (!data.page.length && !data.media.length) {
        vvToast('没找到剧集列表。先播放一下视频，或用菜单「选集 诊断」看页面结构', true);
        return;
    }
    vvEpRender(data);
    var w = document.getElementById('vv-ep-wrap');
    if (!w) return;
    vvBringToFront(w);
    w.classList.add('open');
    VV._epOpen = true;
    // 挑集期间控制栏不许自动收起（和底部菜单同一套规则）
    try { if (ROOT && VV.playerActive) ROOT.classList.add('ep-open'); } catch (e) {}
    try { if (VV.playerActive) vvShowCS(); } catch (e2) {}
}

// 中止挂起的「原地切集」扫描窗：清定时器 + 关嗅探窗口 + 世代 +1。
// 定时器以前是 vvEpGoElement 的局部变量：窗口开着的时候用户关掉播放器，它照跑，
// 末尾无条件 openPlayer 把播放器自己弹回来；连点几个集时多个定时器叠加，
// 先结束的那个 vvSniffBoost(false) 还会把别人的嗅探窗口关掉。
// 句柄挂到 VV._epGoTimer，openPlayer / closePlayer / 关选集面板都会调它。
function vvEpGoAbort() {
    try { if (VV._epGoTimer) { clearInterval(VV._epGoTimer); VV._epGoTimer = null; } } catch (e) {}
    try { vvSniffBoost(false); } catch (e2) {}
    VV._epGoGen = (VV._epGoGen || 0) + 1;
}

// 原地切集：站点用 JS 切集（点一下元素），或只换 URL 锚点（hashchange）。
// 两者都不会整页刷新，只能靠重新嗅探拿到新一集的视频地址。
//
// 播放态下嗅探默认是挂起的（见 10-sniffer.js），这里必须开一个窗口并分几轮重扫：
// 站点换片有快有慢——有的 300ms 就换好，有的要等它自己的播放器重建完才发请求。
// 以前只等 1.5s 扫一次，且 MO / 资源计时在播放态全停，XHR 拉出来的 m3u8 根本扫不到，
// 真机表现就是「页面没吐出新的视频地址」。
function vvEpGoElement(ep, hashUrl) {
    // 连点多个集：先把上一轮挂着的窗口收掉，否则两轮定时器叠加，
    // 先结束的那轮会把后一轮的嗅探窗口关掉
    vvEpGoAbort();
    var gen = VV._epGoGen;
    // 进入时播放器是不是开着的。「只换锚点」的选集会先关播放器再交给站点切集，
    // 那种情况要等它切完再开；只有「进来时开着、现在没了」才是用户自己关掉了。
    var wasActive = !!VV.playerActive;
    if (VV.cfg.epAutoPlay) vvSet('autoNextLast', { ts: Date.now(), why: 'ep', num: ep.num });
    if (hashUrl) {
        try { location.href = hashUrl; } catch (e) {}
    } else {
        try { if (ep.el) ep.el.click(); } catch (e2) {}
    }
    vvToast('已切到第 ' + ep.num + ' 集，正在找新的视频地址…', true);
    try { vvSniffBoost(true); } catch (eB) {}
    var tries = 0;
    // 句柄同时留在局部：回调里只清自己这一把，绝不能 clearInterval(VV._epGoTimer)——
    // 万一旧窗口的回调晚到一步，那时 VV._epGoTimer 已经是新窗口的定时器了
    var timer = VV._epGoTimer = setInterval(function () {
        // 世代变了（又点了一集 / openPlayer / closePlayer 调过 vvEpGoAbort），
        // 或用户在窗口里把播放器关掉了：这一轮作废，绝不能再 openPlayer 把播放器弹回来
        if (gen !== VV._epGoGen || (wasActive && !VV.playerActive)) {
            try { clearInterval(timer); } catch (eT0) {}
            if (VV._epGoTimer === timer) VV._epGoTimer = null;
            return;
        }
        tries++;
        try { vvScanDOM(); vvScanPerf(); } catch (e1) {}
        // 候选判据不能是「URL 不在切集前的快照里」：站点预载了全部集地址、
        // 或 A→B→A 回看上一集时，页面根本吐不出「新」地址，恒报「没吐出新的视频地址」。
        // 真正的要求只有一条：不能是当前正在播的那条。
        var curUrl = (VV.active && VV.active.url) || '';
        var pick = null, loose = null;
        for (var j = 0; j < VV.items.length; j++) {
            var it = VV.items[j];
            if (!it || !it.url) continue;
            if (it.type === 'BLOB' || it.type === 'AUDIO') continue;
            if (it.type === 'HLS' && vvLooksLikeAudioHls(it.url)) continue;
            if (it.url === curUrl) continue;
            // 集号对得上就是这一集，站点换片再慢也可以立刻采用
            if (vvEpMediaNum(it.url) === ep.num) { pick = it; break; }
            if (!loose) loose = it;
        }
        // 认不出集号时不能抢第一条：第一轮扫到的往往是广告 / 预览 mp4（rank 0 优先于 HLS），
        // 至少跑满 2 轮等正片地址到齐再采用
        if (!pick && tries >= 2) pick = loose;
        if (!pick && tries < 4) return;      // 再等一轮（合计约 3.6s）
        try { clearInterval(timer); } catch (eT) {}
        if (VV._epGoTimer === timer) VV._epGoTimer = null;
        try { vvSniffBoost(false); } catch (eB2) {}
        // 没跳页的话，这条续播标记不能留着，否则下次刷新页面会莫名自动播
        try { vvDel('autoNextLast'); } catch (e2) {}
        if (!pick) { vvToast('页面没吐出新的视频地址，可点「刷新」再扫一次', true); return; }
        // 集号跟着 openPlayer 一起带过去：标题栏和选集高亮都靠它，
        // 这里再单独 vvSetTitle 会把 vvPageTitle 的转义再过一遍
        try { openPlayer(pick, { epNum: ep.num }); } catch (e3) {}
    }, 900);
}

function vvEpGo(ep) {
    if (!ep) return;
    vvEpisodesClose();
    if (ep.kind === 'media') {
        if (ep.item) {
            try { openPlayer(ep.item, { epNum: ep.num }); } catch (e) {}
            vvToast('已切到第 ' + ep.num + ' 集');
        }
        return;
    }
    if (ep.kind === 'el') { vvEpGoElement(ep, null); return; }
    var hereFull = location.href;
    var here = hereFull.split('#')[0];
    var go = ep.href || '';
    if (!go) { vvToast('第 ' + ep.num + ' 集没有可跳转的链接', true); return; }
    var goBase = go.split('#')[0];
    var sameHash = (go.split('#')[1] || '') === (hereFull.split('#')[1] || '');
    if (go === hereFull || (goBase === here && sameHash)) {
        vvToast('已经在第 ' + ep.num + ' 集');
        return;
    }
    // 只换锚点的 SPA 选集（#/play/5）不是整页跳转：交给站点 hashchange，
    // 再重新嗅探。若只按 path 比较，会被误判成「已经在当前集」而点了没反应。
    if (goBase === here) {
        try { if (VV.playerActive) closePlayer(); } catch (e4) {}
        vvEpGoElement(ep, go);
        return;
    }
    if (VV.cfg.epAutoPlay) vvSet('autoNextLast', { ts: Date.now(), why: 'ep', num: ep.num });
    else vvDel('autoNextLast');
    try { if (VV.playerActive) closePlayer(); } catch (e3) {}
    vvToast('正在打开第 ' + ep.num + ' 集' + (VV.cfg.epAutoPlay ? '，将自动续播' : ''), true);
    location.href = ep.href;
}
