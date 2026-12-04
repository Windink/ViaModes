function openPlayer(item, opts) {
    if (!item || !item.url) { vvToast('无效视频'); return; }
    // 换源 / 原地换集 / 失败重试都会重入 openPlayer：上一轮「下一集」的异步结果必须作废。
    // 探测（最长 9s）与取页（最长 15s）晚回来时不能写进新的 VV.active——vvFindNext 自己
    // 会 bump，但 openPlayer 到它那 1.4s 之间的窗口它管不到。
    try { VV._nextRun = (VV._nextRun || 0) + 1; } catch (eNR) {}
    // 原地换集的「重扫窗口」也必须收掉：否则定时器会在新播放器打开后继续扫，
    // 扫到候选又调一次 openPlayer，把用户刚选的源顶掉。
    try { if (typeof vvEpGoAbort === 'function') vvEpGoAbort(); } catch (eGA) {}
    // opts.epNum / opts.epTitle：由「下一集」和选集原地换集传进来的集号与集名。
    // 原地换集时 location 和页面 DOM 都还停在原来那一集，没有任何东西会自己更新，
    // 标题栏与选集面板的当前集高亮只能靠这两个值。不传 = 普通打开，清掉旧集号。
    var epNum = (opts && opts.epNum >= 0) ? opts.epNum : 0;
    var epTitle = (opts && opts.epTitle) || '';
    vvEnsureStyle();
    // 释放自检用的计数：真机上反复开关时，靠这对数字判断有没有越开越多
    VV._openCount = (VV._openCount || 0) + 1;
    var root = vvEnsurePlayerRoot();
    vvBringToFront(root);
    VV.playerActive = true;
    // 内置播放器自己铺满视口：若开着「网页铺满」先挂起网页那层，避免两层 fixed 打架
    try { vvPageFsSync(); } catch (ePF) {}
    vvKeepPlayerTop();
    vvToggleBadge(false);
    vvSetPageFreeze(true);
    vvPausePageMedia();
    // 暂停只停解码，preload 还会继续拉流；这里把页面媒体的预载一起按住，
    // 否则弱网下它在后台跟我们的首片抢带宽（真机上表现为"插件比网页慢/卡"）
    vvStopPagePreload();
    vvStartPreloadGuard();
    // 先把话放出去：别的页签收到就交还解码器。Android 的硬件解码器是设备级的，
    // 不打招呼的话，多开几个视频页就会轮到"分片能下、就是不出画"。
    try { vvRequestPeerRelease(); } catch (ePR) {}
    // 旧 VV.active 的 hls 实例必须**在换掉引用之前**销毁。vvLoadMedia 开头的 vvKillMedia
    // 读的是新的 VV.active（hls 还是 null），旧实例会被漏掉：继续后台拉分片、Worker 不释放，
    // 两个实例还会同时监听同一个 <video>（ended / seeking 都被旧实例处理）。
    // 连续原地换集就是「越播越慢」，最后弹「解码器不够用」。
    if (VV.active && (VV.active.hls || VV.active._inst)) {
        try { vvKillMedia(); } catch (eKM) {}
        try { vvKillAllHls(); } catch (eKA) {}
    }
    VV.active = {
        item: item,
        url: item.url,
        key: vvVideoKey(item.url),
        epNum: epNum,
        epTitle: epTitle,
        hls: null,
        speed: parseFloat(VV.cfg.speed) || 1,
        // 老数据里可能是 0（旧版手势滑到底直接存 0），当成正常的 1 处理
        vol: (function () { var v = vvGet('vol', 1); return (typeof v === 'number' && v > 0) ? v : 1; })(),
        bright: vvGet('bright', 1),
        locked: false,
        levels: [],
        audioTracks: [],
        audioIndex: 0,
        qAutoHeight: 0,
        nextItem: null,
        nextPage: null,
        // 下一集的完整描述（kind / num / href / el）：点「下一集」时先看它，
        // 只有 kind='page' 才需要去取那一页的片源，num 用来同步标题和选集高亮
        nextEp: null,
        resumeInfo: null,
        skipS: 0,
        skipE: 0,
        lastSave: 0,
        _lastGoodT: 0,
        _fragLoadingSince: 0,
        _buffering: false,
        _loaded: 0,
        _total: 0,
        _spd: 0,
        _spdT: 0,
        _spdB: 0
    };
    var p = vvProgGet(vvGetProgressMap(), VV.active.url || '');
    if (p) {
        VV.active.skipS = p.s || 0;
        VV.active.skipE = p.e || 0;
        VV.active.resumeInfo = p;
    }
    vvApplyBrightness(VV.active.bright);
    // 音量/静音分开存：
    //   vol  只存"非零音量"（用户最后一次听到的音量）
    //   mute 单独记"是不是静音"
    // 老版本只存 vol，一次手势滑到底（vol=0）之后就永久静音，界面上还没有任何
    // 按钮能看出来，用户感知就是"视频播着但没声音"。这里顺手把这种情况修好：
    // 读到的 vol 是 0 就当作 1，静音状态只看 mute。
    var _sv = VV.active.vol;
    var _sm = vvGet('mute', 0);
    try {
        VID.volume = (typeof _sv === 'number' && _sv > 0) ? _sv : 1;
        VID.muted = (_sm === 1 || _sm === true);
        // 记住"这是用户自己的选择"：巡检里的声音自愈不能把它当成我们压下去的静音
        VV._userMuted = !!VID.muted;
    } catch (e) {}
    try { VID.playbackRate = VV.active.speed; } catch (eS) {}
    // 抢占播放权：同一时间只允许一个页面拉流，避免多个 m3u8 页面把解码器吃光
    vvLeaseStart();
    // 原地换集的"当前集"只在这里落账：URL / 页面 DOM 都不会跟着变
    VV._curEp = epNum ? { num: epNum, title: epTitle } : null;
    vvSetTitle(epNum ? vvEpTitleText(epNum, epTitle) : vvShortName(item, 0));
    try { vvUpdateSpeedChip(); } catch (eChip) {}
    vvHideSheet();
    VV._endHandled = false;
    // 「下一集」按钮必须先收起来：它是全局单例，上一集留下的显示状态不会自己消失。
    // vvFindNext 要 1.4s 后才算完，这期间按钮若还挂着，用户点下去只会拿到上一集的地址。
    try { vvShowNext(false); } catch (eSN) {}
    vvShowLoading(item.type === 'HLS' ? 'm3u8 加载中…' : '加载视频…');
    vvLoadMedia(item);
    vvArmFrameWatch();
    vvStartWatchdog();
    setTimeout(function () { vvFindNext(); }, 1400);
    vvShowCS();
}

// 播放器打开后广告仍可能继续插入 <html>；只在被遮挡时原子重排，避免影响播放
function vvKeepPlayerTop() {
    vvStopPlayerTop();
    VV._playerTopTimer = setInterval(function () {
        try {
            if (!VV.playerActive || !ROOT || !ROOT.parentNode) { vvStopPlayerTop(); return; }
            if (ROOT.style.display === 'none' || VV._mini) return; // 系统画中画 / 页内小窗
            // 分享 / 选集浮层是挂在 <html> 上的同级层，播放器被它们盖住是**故意的**。
            // 这里和面板巡检一样必须避让：否则 2.5 秒后播放器被挪回末尾，
            // 浮层整块消失，真机上看着就是「界面自己关了」。
            if (vvHasPriorityOverlay()) return;
            // 手指在播放器上时不要重排 DOM，否则可能触发 touchcancel，导致进度条拖了不跳
            if (VV._touchDown || (typeof vvG !== 'undefined' && vvG.progDrag)) return;
            if (vvIsOccluded(ROOT)) vvBringPlayerToFront();
        } catch (e) {
            vvStopPlayerTop();
        }
    }, 2500);
}

// 某些旧 WebView 在 appendChild 移动节点后会重置播放位置/暂停状态，这里做兜底恢复
function vvBringPlayerToFront() {
    var t = 0, paused = true, rate = 1, seeking = false;
    try {
        if (VID) {
            t = VID.currentTime;
            paused = VID.paused;
            rate = VID.playbackRate;
            seeking = VID.seeking;
        }
    } catch (e) {}
    vvBringToFront(ROOT);
    try {
        if (VID && !seeking && t > 0.2 && Math.abs(VID.currentTime - t) > 0.8) VID.currentTime = t;
        if (VID && rate && VID.playbackRate !== rate) VID.playbackRate = rate;
        if (VID && !paused && VID.paused) VID.play().catch(function () {});
    } catch (e2) {}
}

function vvStopPlayerTop() {
    try {
        if (VV._playerTopTimer) { clearInterval(VV._playerTopTimer); VV._playerTopTimer = null; }
    } catch (e) {}
}

function vvVideoKey(url) {
    // 进度记忆的 key。这里刻意【不用】媒体域名：
    // 多 CDN 的站点同一个视频每次刷新会换 CDN 域名
    // （同一份清单在几个不同的 CDN 主机名下轮换），
    // 用 host+path 做 key 会让同一个视频每次都被当成新视频，进度永远记不住。
    try {
        var u = new URL(url);
        var path = u.pathname || '';
        // 1) 路径里带视频 ID（32 位 hex 或 UUID，如某些站的 guid、多数站的 vid）：
        //    直接用它做 key。同一个视频往往有多个清单变体
        //    （/asp/enc/hls/…、/asp/hls/…、/asp/hlsaudio/…），它们路径不同但 guid 相同，
        //    用 guid 才能让这些变体共享同一份进度。
        var m = /[0-9a-f]{32}/i.exec(path)
            || /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(path);
        if (m) return 'id:' + m[0].toLowerCase();
        // 2) 路径太短太通用（/v.mp4、/video/1.mp4 这种）时补上域名，避免不同站点互相串进度
        if (path.length < 24) return u.hostname.replace(/^www\./, '') + path;
        // 3) 其余用 pathname —— 跨 CDN 稳定
        return path;
    } catch (e) {
        return String(url).slice(0, 180);
    }
}

// 兼容旧格式（host+path）的历史进度记录，避免升级后用户记录全丢
function vvProgGet(map, url) {
    var k = vvVideoKey(url);
    if (map[k]) return map[k];
    try {
        var u = new URL(url);
        var oldK = u.hostname.replace(/^www\./, '') + u.pathname;
        if (map[oldK]) return map[oldK];
    } catch (e) {}
    return null;
}

function vvSetPageFreeze(on) {
    try {
        document.documentElement.style.overflow = on ? 'hidden' : '';
        document.body.style.overflow = on ? 'hidden' : '';
    } catch (e) {}
}

// 播放器打开时，把页面里其它 media 的**解码器**收回来。
// 只 pause 不释放是无效的：<video> 仍然握着一条完整的解码管线，
// 同一页两路（站点原生 + 我们的）在 1080p 下就可能把硬件解码器顶满。
function vvPausePageMedia() {
    if (!VV._pageMedia) VV._pageMedia = [];
    try {
        var els = document.querySelectorAll('video,audio');
        for (var i = 0; i < els.length; i++) {
            var el = els[i];
            if (!el || (ROOT && ROOT.contains(el))) continue;
            if (el.mediaKeys) continue;
            var src = el.currentSrc || el.getAttribute('src') || '';
            if (!src) continue;
            // 只处理"确实在播"的那几路：暂停的元素本身不产生解码负载，
            // 盲目拆掉会破坏站点播放器的状态（视频黑掉、之后 play() 一直不 resolve）。
            // 在播的才是真占着 MediaCodec 的。
            var playing = false;
            try { playing = !el.paused && !el.ended && el.readyState > 0; } catch (eP) {}
            if (!playing) continue;
            var dup = false;
            for (var j = 0; j < VV._pageMedia.length; j++) {
                if (VV._pageMedia[j] && VV._pageMedia[j].el === el) { dup = true; break; }
            }
            if (dup) continue;
            VV._pageMedia.push({
                el: el, src: src, blob: src.indexOf('blob:') === 0,
                t: el.currentTime || 0, paused: !!el.paused,
                // 用“用户原本的静音状态”，别用此刻的 el.muted：
                // 上一轮让出解码器可能刚把它临时静音，拿当前值记下来就永远静音了。
                muted: (el.__vvMuted !== undefined ? el.__vvMuted : !!el.muted)
            });
            vvDetachMedia(el);
        }
    } catch (e) {}
}

// 播放器打开期间，页面自己的播放器光「暂停」是不够的。
//
// <video> 暂停后 preload 仍然有效：站点播放器普遍 preload="auto"，暂停只是停了解码，
// 分片还在继续下载，弱网/移动数据下等于跟我们的首片抢带宽——用户看到的是
// 「网页播放器很顺，插件播放器又慢又卡」。实测只把 preload 压成 none 不够：属性改完
// 浏览器仍会重新发起一次元数据请求，缓冲还在长；只有摘掉 src 才真的把网络停掉。
//
// 所以对**非 blob**、且当前没在播的页面媒体整条收起来（`vvDetachMedia`）。
// 注意这条链路【不复用】`VV._pageMedia`：那份清单的语义是「我正在播、关掉播放器后要
// 自动续播」，混进来会把续播逻辑搞乱（曾经把同一元素记两遍，导致播放器打开时页面视频
// 根本没被暂停）。这里用独立的 `VV_PRELOAD_HELD`，关闭时只装回 src、不自动起播。
//
// blob/MSE（currentSrc 以 blob: 开头）不能摘：摘了站点那条 MediaSource 就 closed，
// 关掉播放器也装不回来。这类只把 preload 按成 none，尽量少拉。
// 正在播的那些由 `vvPausePageMedia` 负责（它会连解码器一起收），这里跳过。
function vvStopPagePreload() {
    var els;
    try { els = document.querySelectorAll('video,audio'); } catch (e) { return; }
    for (var i = 0; i < els.length; i++) {
        var el = els[i];
        try {
            if (!el) continue;
            if (ROOT && ROOT.contains(el)) continue;      // 我们自己的播放器
            if (el.mediaKeys) continue;                    // DRM 的别碰
            var src = '';
            try { src = el.currentSrc || el.getAttribute('src') || ''; } catch (eS) {}
            if (!src) continue;
            // 正在播的归 vvPausePageMedia 管（它要连解码器一起收，并且要在关闭时续播）
            var playing = false;
            // 只有明确 paused===false 才算在播：某些壳里 paused 可能是 undefined，
            // 用 !el.paused 会把"没在播"误判成在播而整条跳过
            try { playing = el.paused === false && !el.ended; } catch (eP0) {}
            if (playing) continue;
            // 已经在某个清单里：上一轮收过了，别重复记账
            if (vvPreHeldIndexOf(el) >= 0) continue;
            if (src.indexOf('blob:') === 0) {
                // MSE：只能尽量让它别预载
                if (!el.__vvPreSaved) {
                    el.__vvPreSaved = true;
                    el.__vvPreAttr = el.getAttribute('preload');
                    VV._pagePreload = VV._pagePreload || [];
                    VV._pagePreload.push(el);
                }
                if (el.getAttribute('preload') !== 'none') el.setAttribute('preload', 'none');
                continue;
            }
            var t = 0, muted = false, pre = null;
            try { t = el.currentTime || 0; } catch (eT) {}
            try { muted = (el.__vvMuted !== undefined ? el.__vvMuted : !!el.muted); } catch (eM) {}
            try { pre = el.getAttribute('preload'); } catch (ePr) {}
            VV_PRELOAD_HELD.push({ el: el, src: src, t: t, muted: muted, pre: pre });
            VV._preloadAbort = (VV._preloadAbort || 0) + 1;
            vvDetachMedia(el);
        } catch (e1) {}
    }
}

function vvPreHeldIndexOf(el) {
    for (var i = 0; i < VV_PRELOAD_HELD.length; i++) {
        if (VV_PRELOAD_HELD[i] && VV_PRELOAD_HELD[i].el === el) return i;
    }
    return -1;
}

// 关播放器时把页面媒体装回去。
// 不自动起播：这些元素进播放器前就是暂停的，用户没点播放就不该自己动。
// preload 属性按原样还回去，站点自己的播放/暂停逻辑决定什么时候重新拉流。
function vvRestorePagePreload() {
    var list = VV._pagePreload || [];
    VV._pagePreload = [];
    for (var i = 0; i < list.length; i++) {
        var el = list[i];
        try {
            if (!el || !el.__vvPreSaved) continue;
            if (el.__vvPreAttr) el.setAttribute('preload', el.__vvPreAttr);
            else el.removeAttribute('preload');
            el.__vvPreSaved = false;
            el.__vvPreAttr = null;
        } catch (e) {}
    }
    var held = VV_PRELOAD_HELD;
    VV_PRELOAD_HELD = [];
    for (var k = 0; k < held.length; k++) {
        (function (rec) {
            var v = rec && rec.el;
            if (!v) return;
            try {
                if (rec.pre) v.setAttribute('preload', rec.pre);
                else v.removeAttribute('preload');
            } catch (e0) {}
            // 已经被站点/我们的其它链路装回去了：只把静音状态还回去
            if (vvHasSrc(v)) {
                try { v.muted = !!rec.muted; } catch (e1) {}
                try { delete v.__vvUsMuted; delete v.__vvMuted; delete v.__vvVol; } catch (e2) {}
                return;
            }
            try {
                // 用属性写回（和站点自己写 src 的方式一致，也让测试桩能观察到）
                v.setAttribute('src', rec.src);
                if (rec.t > 0.5) {
                    var once = function () {
                        try { v.removeEventListener('loadedmetadata', once); } catch (e3) {}
                        try { if (!v.__vvUserPlayed) v.currentTime = rec.t; } catch (e4) {}
                    };
                    v.addEventListener('loadedmetadata', once);
                }
                v.muted = !!rec.muted;
                delete v.__vvUsMuted; delete v.__vvMuted; delete v.__vvVol;
                v.load();
            } catch (e5) {}
        })(held[k]);
    }
}

// 播放中定时补扫：站点会在播放期间自己建新的播放器/预载下一集，
// 只靠打开那一刻扫一遍会漏（广告位、下一集预载都是后建的）
function vvStartPreloadGuard() {
    vvStopPreloadGuard();
    VV._preloadTimer = setInterval(function () {
        try {
            if (!VV.playerActive) { vvStopPreloadGuard(); return; }
            vvStopPagePreload();
        } catch (e) { vvStopPreloadGuard(); }
    }, 3000);
}

function vvStopPreloadGuard() {
    try {
        if (VV._preloadTimer) { clearInterval(VV._preloadTimer); VV._preloadTimer = 0; }
    } catch (e) {}
}

function vvResumePageMedia() {
    var list = VV._pageMedia || [];
    VV._pageMedia = [];
    if (!list.length) return;
    // 后台页签里绝对不能重新起播：一起播就等于又占一个硬件解码器，
    // 而用户根本看不见它——这正是"开几个页签后新页签播不动"的来源之一。
    // 所以这里只在可见时恢复；不可见就先把清单存着，等回到前台再恢复。
    if (typeof vvTabHidden === 'function' && vvTabHidden()) {
        VV._pageMediaDeferred = (VV._pageMediaDeferred || []).concat(list);
        return;
    }
    vvResumePageMediaNow(list);
}

function vvResumePageMediaNow(list) {
    if (!list || !list.length) return;
    if (typeof vvTabHidden === 'function' && vvTabHidden()) {
        VV._pageMediaDeferred = (VV._pageMediaDeferred || []).concat(list);
        return;
    }
    // 延迟恢复：退出播放器时刚 destroy 掉 MSE，Android WebView 回收 MediaCodec 需要一点时间，
    // 立刻 play() 会撞上"解码器忙"，表现就是页面视频黑着不动，要等一阵或干脆关页签。
    // 首次 700ms（给我们的硬释放让路），被拒的话再补一次，多数机型第二次就能起来。
    setTimeout(function () {
        if (typeof vvTabHidden === 'function' && vvTabHidden()) {
            VV._pageMediaDeferred = (VV._pageMediaDeferred || []).concat(list);
            return;
        }
        for (var i = 0; i < list.length; i++) {
            (function (rec) {
                // 兼容旧格式（纯元素）
                var el = (rec && rec.el) ? rec.el : rec;
                if (!el) return;
                // 没被摘过 src 的（保守模式 / 后来自己恢复了）：直接接着播
                var hasSrc = vvHasSrc(el);
                if (hasSrc) {
                    try { vvApAllowNext(el); } catch (eA) {}
                    try { el.play().catch(function () {}); } catch (e1) {}
                    return;
                }
                if (!rec || !rec.src) return;
                // 被摘过的：装回去再播。直链基本都能成功；
                // blob 只有在页面还没 revoke、MediaSource 还没 closed 时才有机会。
                vvAttachMedia(el, rec.src, rec.t, rec.paused === false, function () {
                    if (rec.blob) vvMediaLost(el);
                }, rec.muted);
            })(list[i]);
        }
    }, 700);
}

var ROOT = null, VID = null, BRIGHT = null, TOPBAR = null, BOTBAR = null, CBTN = null,
    CSPLAY = null, CSTIME = null, CSPROG = null, CSBUF = null, CSCUR = null,
    CSPROGDOT = null, LOCKMARK = null, SEEKTIP = null, GESTIP = null,
    LOADING = null, LOADBAR = null, LOADFILL = null, ERRBOX = null,
    POSTER = null,
    MINIBAR = null, MINIDRAG = null,
    // 时长元素与当前秒文案缓存：timeupdate 约 4Hz，原来每次都 getElementById('vv-dur')
    // 并用 innerHTML 重建文本节点；文案按秒变化，缓存后绝大多数回调可以直接跳过。
    DUREL = null, LAST_CUR_TXT = '';

// 播放器打开期间被「整条收起来」的页面媒体（不是 VV._pageMedia：那份是"要续播"的语义）。
// 关闭播放器时只装回 src 与静音状态，不自动起播。
var VV_PRELOAD_HELD = [];

// 播放态低特效：开关只落在播放器根层的 class 上，CSS 一律按这个 class 匹配。
// 换源/重建 ROOT 时会在 vvEnsurePlayerRoot 里重新同步，避免改了设置却不生效。
function vvSyncLowFx() {
    try {
        if (!ROOT) return;
        if (VV.cfg.lowFx) ROOT.classList.add('vv-lowfx');
        else ROOT.classList.remove('vv-lowfx');
    } catch (e) {}
}

function vvSetCurTime(cur) {
    if (!CSTIME) return;
    var s = vvFmtTime(cur === undefined ? (VID ? VID.currentTime : 0) : cur);
    if (s === LAST_CUR_TXT) return;
    LAST_CUR_TXT = s;
    CSTIME.textContent = s;
}

// 百分比量化到 0.1%：360px 屏上一步不到 0.5px，肉眼无差，但长视频里能省掉
// 绝大多数无意义的 style 写入。比较的是 inline 值而不是内存缓存，所以拖动预览、
// seek 等别处直接写的 width 不会和这里的缓存打架。
function vvSetBarPct(el, prop, pct) {
    if (!el) return;
    var s = (Math.round(pct * 10) / 10) + '%';
    if (el.style[prop] !== s) el.style[prop] = s;
}


// 环形进度周长（r=19 → 2πr ≈ 119.38）
var VV_LOAD_CIRC = 119.4;
// HLS 显示百分比时认为"缓冲到位"的目标秒数（够播就算 100%）
var VV_LOAD_TARGET_S = 15;

// 控制栏按钮的统一工厂：图标 + data-act + 可访问名。
// title 不只是提示——几个诊断脚本用 textContent + title 找"播放/关闭"按钮，
// 换成纯 SVG 后 textContent 为空，title 是它们的兜底路径。
function vvCsBtn(act, icon, size, label, cls) {
    var b = vvEl('button', 'vv-csbtn' + (cls ? ' ' + cls : ''));
    b.setAttribute('data-act', act);
    b.setAttribute('aria-label', label);
    b.title = label;
    b.innerHTML = vvIcon(icon, size);
    return b;
}

function vvEnsurePlayerRoot() {
    if (ROOT) {
        try { document.documentElement.appendChild(ROOT); } catch (e) {}
        vvSyncLowFx();
        return ROOT;
    }
    vvEnsureStyle();
    ROOT = vvEl('div', 'vv-player-root');
    ROOT.id = 'vv-player-root';
    vvSyncLowFx();
    VID = vvEl('video', 'vv-player-video');
    VID.setAttribute('playsinline', '');
    VID.setAttribute('webkit-playsinline', '');
    VID.setAttribute('x5-playsinline', '');
    VID.setAttribute('preload', 'auto');
    VID.controls = false;
    // 系统画中画真正可用时（桌面 Chrome / Chrome for Android），进小窗要把整层播放器藏掉，
    // 但退出时必须把 display 还回来 —— 原来只藏不还原，从小窗返回就是一片黑。
    VID.addEventListener('enterpictureinpicture', function () {
        try { if (VV._mini) vvMiniWindow(false); } catch (eM) {}
        if (ROOT) ROOT.style.display = 'none';
        vvSetPageFreeze(false);
    });
    VID.addEventListener('leavepictureinpicture', function () {
        if (!ROOT) return;
        // 已经切到页内小窗了就别把页面重新冻上
        if (VV._mini) { vvSetPageFreeze(false); return; }
        ROOT.style.display = '';
        vvSetPageFreeze(true);
        vvBringToFront(ROOT);
        try { vvShowCS(); } catch (eS) {}
    });
    BRIGHT = vvEl('div', 'vv-bright');
    // 起播等待期的封面顶替：解码管线起来之前画面是纯黑，先把页面自己的封面铺上去，
    // 用户看到的是"画面已经在了，只是在转圈"。首帧一到就摘掉。
    POSTER = vvEl('div', 'vv-poster');
    LOADING = vvEl('div', 'vv-loading');
    LOADING.innerHTML =
        '<div class="vv-lr">' +
        '<svg class="vv-lr-svg" viewBox="0 0 58 58">' +
        '<circle class="vv-lr-bg" cx="29" cy="29" r="19"></circle>' +
        '<circle class="vv-lr-fg" cx="29" cy="29" r="19"></circle>' +
        '</svg>' +
        '<div class="vv-lr-num">0%</div>' +
        '</div>' +
        '<div class="vv-load-text">加载中…</div>' +
        '<div class="vv-load-detail"></div>';
    // 顶部细进度条：缓冲时给出"还在走"的直观反馈（不确定进度）
    LOADBAR = vvEl('div', 'vv-loadbar');
    LOADBAR.innerHTML = '<div class="vv-loadbar-fill"></div>';
    LOADFILL = LOADBAR.querySelector('.vv-loadbar-fill');

    // 起播失败卡片。很多站（一次性 token 鉴权、纯 blob 流）在第三方播放器里
    // 必然拉不到流；原来只弹一条 toast 就消失，用户看到的是"黑屏 + 一直转圈"。
    // 这里给一个持久卡片，写清原因并给出退路（重试 / 外部播放器 / 返回）。
    ERRBOX = vvEl('div', 'vv-err');
    ERRBOX.innerHTML =
        '<div class="vv-err-ico">!</div>' +
        '<div class="vv-err-t">无法播放</div>' +
        '<div class="vv-err-m"></div>' +
        '<div class="vv-err-btns">' +
        '<button class="vv-err-btn primary" data-a="retry">重试</button>' +
        '<button class="vv-err-btn" data-a="ext">外部播放器</button>' +
        '<button class="vv-err-btn" data-a="close">返回</button>' +
        '</div>';
    ERRBOX.addEventListener('click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('.vv-err-btn') : null;
        if (!b) return;
        e.stopPropagation();
        var a = b.getAttribute('data-a');
        if (a === 'retry') {
            vvHideErr();
            try {
                // 重试是同一个片源再来一次：集号要一起带回去，否则标题栏会退回文件名
                if (VV.active && VV.active.item) {
                    openPlayer(VV.active.item, { epNum: VV.active.epNum, epTitle: VV.active.epTitle });
                }
            } catch (eR) {}
        } else if (a === 'ext') {
            try { if (VV.active) vvOpenExternal(VV.active.item, VV.active.hls); } catch (eE) {}
        } else {
            try { closePlayer(); } catch (eC) {}
        }
    }, true);

    TOPBAR = vvEl('div', 'vv-cs-top');
    var backBtn = vvCsBtn('back', 'back', 22, '关闭');
    backBtn.id = 'vv-back';
    var title = vvEl('div', 'vv-title', '');
    title.id = 'vv-title';
    // 右侧次要操作收进一枚玻璃胶囊：和标题分开归组，也让它们有统一的 32px 命中框。
    // 选集放最左：看剧时切集比画中画/下载频繁，不该埋在「更多」两级菜单里。
    var topActs = vvEl('div', 'vv-top-acts');
    var epBtn = vvCsBtn('episodes', 'list', 20, '选集（剧集列表）');
    epBtn.id = 'vv-ep-btn';
    var pipBtn = vvCsBtn('pip', 'pip', 20, '画中画');
    // 两枚全屏按钮并列：fs 是系统沉浸全屏（栏会被隐藏），
    // webfs 是网页铺满（只把站点播放器放大到可视区，不碰浏览器栏）。
    // 互斥见 vvTryFs / vvPageFsSet。
    var fsBtn = vvCsBtn('fs', 'fs', 20, '沉浸全屏（隐藏状态栏）');
    fsBtn.id = 'vv-fs';
    var webFsBtn = vvCsBtn('webfs', 'webfs', 20, '网页铺满（放大到可视区）');
    webFsBtn.id = 'vv-pagefs-btn';
    var dlTop = vvCsBtn('download', 'dl', 20, '下载');
    dlTop.addEventListener('click', function () { if (VV.active) vvDownloadItem(VV.active.item); });
    topActs.appendChild(epBtn);
    topActs.appendChild(pipBtn);
    topActs.appendChild(fsBtn);
    topActs.appendChild(webFsBtn);
    topActs.appendChild(dlTop);
    TOPBAR.appendChild(backBtn);
    TOPBAR.appendChild(title);
    TOPBAR.appendChild(topActs);

    BOTBAR = vvEl('div', 'vv-cs-bottom');
    var progRow = vvEl('div', 'vv-prog-row');
    CSTIME = vvEl('div', 'vv-time', '00:00');
    CSTIME.id = 'vv-cur';
    CSPROG = vvEl('div', 'vv-prog');
    CSPROG.innerHTML = '<div class="vv-prog-track"></div><div class="vv-prog-buf"></div><div class="vv-prog-cur"></div><div class="vv-prog-dot"></div>';
    CSBUF = CSPROG.querySelector('.vv-prog-buf');
    CSCUR = CSPROG.querySelector('.vv-prog-cur');
    CSPROGDOT = CSPROG.querySelector('.vv-prog-dot');
    var durEl = vvEl('div', 'vv-time', '00:00');
    durEl.id = 'vv-dur';
    DUREL = durEl;
    progRow.appendChild(CSTIME);
    progRow.appendChild(CSPROG);
    progRow.appendChild(durEl);

    // 动作行：[播放][下一集] …… [清晰度][倍速][锁][更多]
    // 复制链接原来占着底栏一格，但它和"外部播放器 / 复制链接"完全重叠，
    // 收进「更多」菜单后右侧四件才有足够间距（360px 屏上不再挤成一团）。
    var actRow = vvEl('div', 'vv-act-row');
    CSPLAY = vvCsBtn('play', 'play', 22, '播放');
    CSPLAY.id = 'vv-play-btn';

    var nextBtn = vvEl('button', 'vv-csbtn vv-next-btn');
    nextBtn.id = 'vv-next-btn';
    nextBtn.setAttribute('data-act', 'next');
    nextBtn.setAttribute('aria-label', '下一集');
    nextBtn.title = '下一集';
    nextBtn.innerHTML = vvIcon('next', 16) + '<span class="vv-next-t">下一集</span>';
    nextBtn.style.display = 'none';

    var spacer = vvEl('div', 'vv-spacer');

    // 清晰度常驻按钮：只在多码率 HLS 时出现。原来它埋在「更多 → 画质」两级深处，
    // 而切码率是观看中最常用的操作之一，值得一个一级入口。
    var qualityChip = vvEl('button', 'vv-csbtn vv-chip vv-chip--q');
    qualityChip.id = 'vv-quality-chip';
    qualityChip.setAttribute('data-act', 'quality');
    qualityChip.setAttribute('aria-label', '清晰度');
    qualityChip.title = '清晰度';

    var speedChip = vvEl('button', 'vv-csbtn vv-chip');
    speedChip.id = 'vv-speed-chip';
    speedChip.setAttribute('data-act', 'speed');
    speedChip.setAttribute('aria-label', '播放速度');
    speedChip.title = '播放速度';

    var lockBtn = vvCsBtn('lock', 'unlock', 20, '锁定');
    lockBtn.id = 'vv-lock-btn';
    var moreBtn = vvCsBtn('more', 'more', 20, '更多');

    actRow.appendChild(CSPLAY);
    actRow.appendChild(nextBtn);
    actRow.appendChild(spacer);
    actRow.appendChild(qualityChip);
    actRow.appendChild(speedChip);
    actRow.appendChild(lockBtn);
    actRow.appendChild(moreBtn);

    BOTBAR.appendChild(progRow);
    BOTBAR.appendChild(actRow);

    CBTN = vvEl('button', 'vv-center-play');
    CBTN.innerHTML = vvIcon('play', 30);
    CBTN.setAttribute('aria-label', '播放');
    LOCKMARK = vvEl('button', 'vv-lockmark');
    LOCKMARK.innerHTML = vvIcon('lock', 18);
    LOCKMARK.setAttribute('aria-label', '锁定');
    SEEKTIP = vvEl('div', 'vv-seek-tip', '');
    GESTIP = vvEl('div', 'vv-ges-tip', '');

    // 页内小窗的操作条：常驻但不显示，只有 .mini 时才露出来。
    // 放在 ROOT 里而不是另起一层，closePlayer 回收 ROOT 时一起带走。
    MINIBAR = vvEl('div', 'vv-mini-bar');
    MINIBAR.id = 'vv-mini-bar';
    MINIBAR.innerHTML = '<span class="vv-mini-grip">小窗 · 可拖动</span>' +
        '<span class="vv-mini-acts">' +
        '<button class="vv-mini-btn" data-mini="restore" aria-label="还原全屏" title="还原全屏">' + vvIcon('fs', 14) + '</button>' +
        '<button class="vv-mini-btn" data-mini="close" aria-label="关闭" title="关闭">' + vvIcon('close', 14) + '</button>' +
        '</span>';
    MINIBAR.addEventListener('click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('.vv-mini-btn') : null;
        if (!b) return;
        e.stopPropagation();
        if (b.getAttribute('data-mini') === 'close') { try { closePlayer(); } catch (eC) {} }
        else vvMiniWindow(false);
    }, true);

    var sheet = vvEl('div', 'vv-sheet');
    sheet.id = 'vv-sheet';

    ROOT.appendChild(VID);
    ROOT.appendChild(POSTER);
    ROOT.appendChild(BRIGHT);
    ROOT.appendChild(LOADBAR);
    ROOT.appendChild(LOADING);
    ROOT.appendChild(ERRBOX);
    ROOT.appendChild(TOPBAR);
    ROOT.appendChild(BOTBAR);
    ROOT.appendChild(CBTN);
    ROOT.appendChild(LOCKMARK);
    ROOT.appendChild(SEEKTIP);
    ROOT.appendChild(GESTIP);
    ROOT.appendChild(MINIBAR);
    ROOT.appendChild(sheet);
    document.documentElement.appendChild(ROOT);

    // 小窗拖动绑在 ROOT 上；全屏手势在 vvGesStart/Move/End 里遇到 VV._mini 会让位
    ROOT.addEventListener('touchstart', vvMiniDragStart, { passive: false });
    ROOT.addEventListener('touchmove', vvMiniDragMove, { passive: false });
    ROOT.addEventListener('touchend', vvMiniDragEnd, { passive: false });
    ROOT.addEventListener('touchcancel', vvMiniDragEnd, { passive: false });

    backBtn.addEventListener('click', function () { closePlayer(); });
    epBtn.addEventListener('click', function () { vvEpisodesOpen(); });
    pipBtn.addEventListener('click', vvTryPip);
    fsBtn.addEventListener('click', vvTryFs);
    webFsBtn.addEventListener('click', vvTogglePageFullscreen);
    CSPLAY.addEventListener('click', vvTogglePlay);
    CBTN.addEventListener('click', vvTogglePlay);
    speedChip.addEventListener('click', function (e) { e.stopPropagation(); vvSpeedMenu(); });
    qualityChip.addEventListener('click', function (e) { e.stopPropagation(); vvQualityMenu(); });
    lockBtn.addEventListener('click', function (e) { e.stopPropagation(); vvToggleLock(); });
    LOCKMARK.addEventListener('click', function (e) { e.stopPropagation(); vvToggleLock(); });
    nextBtn.addEventListener('click', function (e) { e.stopPropagation(); vvGoNext(); });
    moreBtn.addEventListener('click', function (e) { e.stopPropagation(); vvMenuSheet(); });

    // 全屏图标随状态切换。document 级只绑一次，避免反复开关播放器叠加监听。
    if (!VV._fsBound) {
        VV._fsBound = true;
        document.addEventListener('fullscreenchange', function () {
            try {
                var b = document.querySelector('.vv-cs-top [data-act="fs"]');
                if (b) b.innerHTML = vvIcon(document.fullscreenElement ? 'fsExit' : 'fs', 20);
            } catch (eF) {}
        });
    }

    // 播放器 root 每次打开都重建：按钮的高亮要跟着「网页铺满」当前状态走，
    // 否则从菜单开着网页铺满再打开播放器，新按钮会显示成未激活。
    try { vvPageFsSyncBtn(); } catch (ePF) {}
    vvBindGestures();
    vvBindVideo();
    vvBindProgress();
    return ROOT;
}

function vvSetTitle(s) {
    try { document.getElementById('vv-title').innerHTML = vvEscape(s); } catch (e) {}
}

// ---- 起播等待期的封面顶替 ----
// 解码管线起来之前画面是纯黑；有封面就先铺上去，用户看到的是"画面已经在了，只是在转圈"。
// 封面来源只用三处，拿不到就不显示——自己造个色块顶上去比黑屏更像"加载失败"：
// 条目自带（嗅探时记的 video[poster]）→ 页面里面积最大的 video[poster] → og:image。
function vvPickPoster(item) {
    try {
        if (item && item.poster) return vvAbsUrl(item.poster);
        var best = '', bestArea = 0;
        var vs = document.querySelectorAll('video[poster]');
        for (var i = 0; i < vs.length; i++) {
            var p = vs[i].getAttribute('poster');
            if (!p) continue;
            var r = vs[i].getBoundingClientRect();
            var a = (r.width || 0) * (r.height || 0);
            if (!best || a > bestArea) { best = p; bestArea = a; }
        }
        if (best) return vvAbsUrl(best);
        var og = document.querySelector('meta[property="og:image"],meta[name="og:image"],meta[itemprop="image"]');
        var c = og && og.getAttribute('content');
        if (c) return vvAbsUrl(c);
    } catch (e) {}
    return '';
}

function vvShowPoster(src) {
    try {
        if (!POSTER) return;
        var url = String(src || '');
        if (!url) { vvHidePoster(); return; }
        // url() 里只可能因为引号出事，统一转义一下，别让站点给的地址把 CSS 断掉
        POSTER.style.backgroundImage = 'url("' + url.replace(/["\\]/g, '\\$&') + '")';
        POSTER.classList.add('on');
        if (VV.active) { VV.active._posterOn = 1; VV.active._posterSrc = url; }
    } catch (e) {}
}

function vvHidePoster() {
    try {
        if (!POSTER) return;
        POSTER.classList.remove('on');
        if (VV.active) VV.active._posterOn = 0;
    } catch (e) {}
}

function vvShowLoading(text) {    try {
        if (!LOADING) return;
        var tx = LOADING.querySelector('.vv-load-text');
        if (tx) tx.innerHTML = vvEscape(text || '加载中…');
        LOADING.classList.add('on');
        if (ROOT) ROOT.classList.add('vv-loading-on');
        vvSetLoadPct(null, true);
        vvShowLoadBar(true);
        vvStartLoadTick();
    } catch (e) {}
}

// 加载中的进度刷新定时器：HLS 的缓冲深度变化没有 progress 事件，需要轮询
function vvStartLoadTick() {
    try {
        if (VV._loadTick) return;
        VV._loadTick = setInterval(function () {
            try {
                if (!LOADING || !LOADING.classList.contains('on')) { vvStopLoadTick(); return; }
                vvUpdateLoadProgress();
            } catch (e) {}
        }, 300);
    } catch (e) {}
}

function vvStopLoadTick() {
    try {
        if (VV._loadTick) { clearInterval(VV._loadTick); VV._loadTick = null; }
    } catch (e) {}
}

function vvHideLoading() {
    try {
        if (LOADING) {
            LOADING.classList.remove('on');
            LOADING.classList.remove('indet');
        }
        if (ROOT) ROOT.classList.remove('vv-loading-on');
    } catch (e) {}
    vvShowLoadBar(false);
    vvStopLoadTick();
}

// 顶部细进度条：只在"确实在等数据"时出现
function vvShowLoadBar(on) {
    try {
        if (!LOADBAR) return;
        LOADBAR.classList.toggle('on', !!on);
        if (!on) {
            LOADBAR.classList.remove('indet');
            if (LOADFILL) LOADFILL.style.width = '0';
        }
    } catch (e) {}
}

// ---- 起播失败卡片 ----
// 为什么需要它：不少站点的视频源在第三方播放器里根本拉不到
//   · 一次性 token 鉴权：m3u8 里的 token 被页面播放器消费后，第三方再请求必 403
//   · 纯 blob:（MSE 会话句柄）：离开原页面上下文就失效
// 原来只弹一条 toast，2 秒后消失，用户看到的是黑屏 + 无限转圈，不知道该干什么。
function vvShowErr(msg, title) {
    try {
        if (!ERRBOX) return;
        var t = ERRBOX.querySelector('.vv-err-t');
        var m = ERRBOX.querySelector('.vv-err-m');
        if (t) t.textContent = title || '无法播放';
        if (m) m.textContent = msg || '';
        ERRBOX.classList.add('on');
        vvHideLoading();
        // 都失败了就别再把封面留在后面：看起来像"视频停在那儿"，会让人以为只是卡住
        vvHidePoster();
    } catch (e) {}
}

function vvHideErr() {
    try { if (ERRBOX) ERRBOX.classList.remove('on'); } catch (e) {}
}

// 起播预算：先等 12s 才第一次判断，之后每次续命 5~6s，总上限 120s。
// 为什么不是"等 12s 要么播要么报错"：1080P 的一片常见 2~6MB，弱网（2G/限速 WiFi/跨境线路）
// 下 12s 连元数据都拿不到是常态，而错误卡片会把加载进度环顶掉，用户看到的是"播不了"，
// 十几秒后视频又自己播起来——最典型的 CDN 抖动（TCP 不死不断、停 20 秒）就能稳定复现。
var VV_WDOG_FIRST_MS = 12000;
var VV_WDOG_STEP_MS = 6000;
// 只有「弱证据」（连接还开着、请求还在飞、但一个字节都没来）时最多等这么久，
// 超过就认定流真的死了；有字节持续增长的「强证据」可以一路等到总上限。
var VV_WDOG_WEAK_S = 45;
// 但"一个字节都没来过"和"来过字节、只是慢"要分开算：4KB/s 的线路拉 1MB mp4，
// 一次 progress 事件都不发、元数据 40 秒才到也照样能播（实测）。已经确认链路通了的，
// 就按总上限等，别在它马上要出画的时候弹卡片。
var VV_WDOG_NET_S = 100;
var VV_WDOG_MAX_S = 120;

// "数据还在往下走"的证据等级：0 = 一点动静都没有，1 = 请求还在飞（弱），2 = 确实有字节进来（强）。
// 这份判据必须覆盖直连 mp4 —— hls 的 _fragLoadingSince/_fragLoadedAt 只有 hls.js 的事件会写，
// 直连 mp4 永远没有这两个标记，旧版看门狗等于对 mp4 完全瞎掉，慢一点就判死。
function vvNetFlow(act, nowMs) {
    try {
        if (!act) return 0;
        var now = nowMs || Date.now();
        if (VID && VID.error) return 0;
        // 强证据：最近 6s 内有字节到账（分片下载完成 / 清单下载完成 / mp4 的 progress 增长）
        if (act._netAt && now - act._netAt < 6000) return 2;
        // 弱证据：请求在飞。hls 的分片有 45s 宽限（超过就该由 hls 自己 abort 重试），
        // 清单/子清单 30s（弱网下第一个 m3u8 跳两级子清单很常见）。
        if (act._fragLoadingSince && now - act._fragLoadingSince < 45000) return 1;
        if (act._manifLoadingSince && now - act._manifLoadingSince < 30000) return 1;
        // 直连 mp4 / 原生 HLS：networkState=2 就是"浏览器还在向网络要数据"，
        // 没有 error 说明连接没被判死，值得再等（但只算弱证据，有总上限兜着）。
        if (VID && VID.networkState === 2) return 1;
        return 0;
    } catch (e) {
        return 0;
    }
}

// 续命期间把加载环留住并改文案：这时候"还在下"本身就是最重要的反馈，
// 把进度环换成错误卡片（旧行为）等于对着一个还在下载的视频说播不了。
function vvMarkLoadingSlow() {
    try {
        if (!LOADING) return;
        var on = LOADING.classList.contains('on');
        if (!on) vvShowLoading('网络较慢，仍在加载…');
        var tx = LOADING.querySelector('.vv-load-text');
        if (tx && tx.textContent !== '网络较慢，仍在加载…') tx.textContent = '网络较慢，仍在加载…';
        vvShowLoadBar(true);
        vvStartLoadTick();
        vvUpdateLoadProgress();
        // 没有总长度时（moov 都还没到 / HLS 还没缓冲）detail 是空的，
        // 这时给出已下载字节，用户至少能看到数字在涨、不是死在这里。
        var det = LOADING.querySelector('.vv-load-detail');
        if (det && !det.textContent) {
            var gotB = (VV.active && VV.active._loaded) || 0;
            if (gotB > 0) det.textContent = '已下载 ' + vvFmtBytes(gotB);
        }
    } catch (e) {}
}

// 起播看门狗：打开后一段时间仍没有画面数据 → 给错误卡片，而不是让用户对着黑屏
// 但"没画面"分三种：还在下（续命）、解码器抢不到（自救）、流真死了（报错）。
// delay 只给测试用（smoke 里跑 10ms 的假预算）。
function vvArmStartWatchdog(delay) {
    try {
        if (VV._startWdog) { clearTimeout(VV._startWdog); VV._startWdog = null; }
        var armAct = VV.active;
        if (armAct && !armAct._wdogT0) armAct._wdogT0 = Date.now();
        VV._startWdog = setTimeout(function () {
            VV._startWdog = null;
            try {
                if (!VV.playerActive || !VID) return;
                if (VID.readyState >= 2 || (VV.active && VV.active._sawFrame)) return;
                var act = VV.active || {};
                var netFail = act._netFail || 0;
                var code = act._lastHttpCode || 0;
                var nowMs = Date.now();
                var t0 = act._wdogT0 || nowMs;
                var elapsed = (nowMs - t0) / 1000;
                // 源站明说不行（4xx）就不等了：那不是"慢"，是拒绝。
                // 注意：**不能把 hls.js 的重试次数当判死依据**。弱网下它自己会按
                // maxTimeToFirstByteMs 超时重试，一次卡顿就能刷出 3 次 NETWORK_ERROR，
                // 而请求其实还挂着、数据也还在来——那正是"慢"。
                // 真拉不动的，hls.js 会给出 fatal，走它自己的错误分支；看门狗这边
                // 还有弱证据 45s / 总上限 120s 兜底，不会无限等。
                // 先算流量证据再判死。_lastHttpCode 是「最后一次见到的状态码」的粘性值，
                // 只在非致命错误里写、成功后不清零：起播阶段只要出现一个 4xx（变体探测、
                // 加密 key、某个分片），旧逻辑就 dead=true → flow 强制成 0 → keep 必然为
                // false，哪怕 6 秒内还有分片到账也会弹「这个视频源播不了」。
                // 现在要求「3 秒内出现过 4xx」且「这段时间没有任何字节到账」才算源站拒绝。
                var flow = vvNetFlow(act, nowMs);
                var fresh = code >= 400 && (nowMs - (act._lastHttpCodeAt || 0)) < 3000;
                var dead = fresh && flow === 0;
                var strong = flow >= 2;
                // 有没有确认过"链路是通的"：收到过字节、或元数据已经解析出来。
                // 通了的按 VV_WDOG_NET_S 等，完全没动静的按 VV_WDOG_WEAK_S 判死。
                var gotAny = !!act._netAt || (act._loaded || 0) > 0 || (VID.readyState >= 1);
                var weakCap = gotAny ? VV_WDOG_NET_S : VV_WDOG_WEAK_S;
                var keep = !dead && elapsed < VV_WDOG_MAX_S && (strong || (flow === 1 && elapsed < weakCap));
                if (keep) {
                    act._wdogExtend = (act._wdogExtend || 0) + 1;
                    VV._startWdogExtend = (VV._startWdogExtend || 0) + 1;
                    vvMarkLoadingSlow();
                    vvArmStartWatchdog(strong ? VV_WDOG_STEP_MS : VV_WDOG_STEP_MS - 1000);
                    return;
                }
                // 数据确实不流了，却已经拿到元数据：这时才按"解码器抢不到"自救。
                // 数据还在走的慢资源不会走到这里，所以不会再把"慢"当解码器故障、
                // 销毁 hls 从零重下（旧行为在弱网下等于每 12s 自毁一次）。
                if (flow === 0 && !dead && VID.readyState >= 1 && !act._blobOnly && !act._nativeTried) {
                    if (vvCodecRescue('watchdog')) return;
                    vvShowErr('设备的硬件解码器被占满了：同时打开的视频页签太多，系统没有空闲解码器给这一页。\n关掉 2～3 个视频页签后再点播放即可。', '解码器不够用');
                    return;
                }
                var why;
                if (code === 403 || netFail >= 3) {
                    why = '源站拒绝了请求（' + (code ? 'HTTP ' + code : '多次连接失败') + '）。不少站点的播放地址是一次性鉴权的，被页面播放器用过之后第三方就无法复用。';
                } else if (act._blobOnly) {
                    why = '该页面只用浏览器内部的视频流（blob），离开页面上下文就无法播放。';
                } else {
                    why = '长时间没有拿到画面数据。可能是防盗链、需要登录，或线路暂时不可用。'
                        + (elapsed >= VV_WDOG_MAX_S ? '（已等待 ' + Math.round(elapsed) + ' 秒）' : '');
                }
                vvShowErr(why, '这个视频源播不了');
            } catch (eW) {}
        }, delay || VV_WDOG_FIRST_MS);
    } catch (e) {}
}

function vvDisarmStartWatchdog() {
    try { if (VV._startWdog) { clearTimeout(VV._startWdog); VV._startWdog = null; } } catch (e) {}
}

// ---- 解码器抢不到时的自救 ----
//
// 现象：播放器"能加载"（hls 拉到分片、进度条也在动），但画面一直是黑的，
//       currentTime 卡在 0 不走；关掉几个其它视频页签后又正常。
// 这不是网络问题，是设备级的硬件解码器被占满了（Android 的 MediaCodec 实例数是硬上限，
// 一个后台页签里的 <video> 也会占一个）。JS 没有办法"跨页签释放"，
// 能做的是三件事：本页全交出来 → 广播让别的页签也交 → 降到最低码率重来一次。
function vvArmFrameWatch() {
    vvDisarmFrameWatch();
    var act = VV.active;
    if (!act) return;
    var t0 = Date.now();
    VV._frameWatch = setInterval(function () {
        try {
            if (!VV.playerActive || !VID || VV.active !== act) { vvDisarmFrameWatch(); return; }
            var el = Date.now() - t0;
            if (el > 7000) { vvDisarmFrameWatch(); return; }
            if (VID.error) { vvDisarmFrameWatch(); return; }
            // 有画面在走：正常
            if (!VID.paused && VID.currentTime > 0.08) { vvDisarmFrameWatch(); return; }
            // 数据已经够了（HAVE_FUTURE_DATA 以上）却一帧都不出 → 解码器没拿到。
            // 判据要卡在"真的一帧都没解出来"：readyState 只到 2（HAVE_CURRENT_DATA）时
            // 解码器可能还在初始化，这时候重建只会把刚拿到的分片丢掉、从头再来。
            if (el > 4200 && !VID.paused && VID.readyState >= 3) {
                var q = null;
                try { q = VID.getVideoPlaybackQuality ? VID.getVideoPlaybackQuality() : null; } catch (eq) {}
                var frames = q && typeof q.totalVideoFrames === 'number' ? q.totalVideoFrames : -1;
                // frames 已经在涨：解码器是通的，只是 currentTime 还没跨过阈值，别重建
                if (frames === 0 || frames === -1) {
                    vvDisarmFrameWatch();
                    vvCodecRescue('no-frame');
                }
            }
        } catch (e) { vvDisarmFrameWatch(); }
    }, 600);
}

function vvDisarmFrameWatch() {
    try { if (VV._frameWatch) { clearInterval(VV._frameWatch); VV._frameWatch = 0; } } catch (e) {}
}

function vvCodecRescue(why) {
    try {
        var act = VV.active;
        if (!act || !act.item) return false;
        act._rescue = act._rescue || 0;
        // 三次：0.9s / 2.5s / 5s。
        // 一次不够——别的页签从"发现自己失去焦点"到真正把 MediaCodec 交出来
        // 要几秒（本页 4 秒的失焦确认阈值 + 释放耗时），只试一次就判死等于
        // 让用户以为这页废了，其实再等几秒解码器就空出来了。
        if (act._rescue >= 3) return false;
        act._rescue++;
        var wait = act._rescue === 1 ? 900 : act._rescue === 2 ? 2500 : 5000;
        var pos = 0;
        try { pos = (VID && isFinite(VID.currentTime) && VID.currentTime > 0) ? VID.currentTime : 0; } catch (eP) {}
        if (!pos) pos = act._suspendT || 0;
        act._suspendT = pos;
        // 只作诊断标记（诊断面板显示重试次数），不再据此把 ABR 钉在最低档
        act._forceLow = true;
        VV._lastRescue = { ts: Date.now(), why: why || '', n: act._rescue };
        vvToast(act._rescue === 1 ? '没能拿到硬件解码器，正在让出资源并重建…'
            : act._rescue === 2 ? '再试一次（其它页面正在归还解码器）…'
                : '最后一次尝试（画质保持不变）…', true);
        // 1) 广播：请其它页签把解码器交出来
        try { vvRequestPeerRelease(); } catch (e0) {}
        // 2) 本页全交：hls / 播放器 <video> / 站点自带的 MSE 播放器
        try { vvKillMedia(); } catch (e1) {}
        try { vvKillAllHls(); } catch (e2) {}
        try { vvDeepHibernateBlob(); } catch (e3) {}
        // 3) 给 media 进程一点时间真正 release，再重建
        setTimeout(function () {
            try {
                if (!VV.playerActive || VV.active !== act) return;
                act._mediaReleased = false;
                vvRebuildMedia();
            } catch (e4) {}
        }, wait);
        return true;
    } catch (e) { return false; }
}

// 设置加载进度：pct 为 null/NaN 时进入"不确定态"（只显示动画，不显示百分比）
function vvSetLoadPct(pct, indet, detail) {
    try {
        if (!LOADING) return;
        var ring = LOADING.querySelector('.vv-lr-fg');
        var num = LOADING.querySelector('.vv-lr-num');
        var det = LOADING.querySelector('.vv-load-detail');
        var C = 119.4; // r=19 的周长
        if (indet || pct === null || pct === undefined || isNaN(pct)) {
            LOADING.classList.add('indet');
            if (ring) ring.style.strokeDashoffset = '0';
            if (num) num.textContent = '';
            if (LOADBAR) {
                LOADBAR.classList.add('indet');
                if (LOADFILL) LOADFILL.style.width = '';
            }
        } else {
            var p = Math.max(0, Math.min(100, pct));
            LOADING.classList.remove('indet');
            if (ring) ring.style.strokeDashoffset = String(C * (1 - p / 100));
            if (num) num.textContent = Math.round(p) + '%';
            if (LOADBAR) {
                LOADBAR.classList.remove('indet');
                if (LOADFILL) LOADFILL.style.width = p + '%';
            }
        }
        if (det) det.textContent = detail || '';
    } catch (e) {}
}

// 统计下载速度（KB/s）：用 video 元素的 progress 事件增量
function vvTrackSpeed(bytes) {
    try {
        var act = VV.active;
        if (!act) return;
        var now = Date.now();
        if (act._spdT) {
            var dt = (now - act._spdT) / 1000;
            if (dt > 0.35) {
                var delta = bytes - (act._spdB || 0);
                if (delta > 0) {
                    var kbps = delta / dt / 1024;
                    // 指数平滑，避免速度数字剧烈跳动
                    act._spd = act._spd ? (act._spd * 0.6 + kbps * 0.4) : kbps;
                }
                act._spdT = now;
                act._spdB = bytes;
            }
        } else {
            act._spdT = now;
            act._spdB = bytes;
        }
    } catch (e) {}
}

// HLS 模式：没有"总大小"概念，用"已缓冲时长 / 目标缓冲时长"当进度
function vvHlsLoadPct() {
    try {
        if (!VID || !VID.buffered || VID.buffered.length === 0) return null;
        var cur = VID.currentTime || 0;
        var end = 0;
        for (var i = 0; i < VID.buffered.length; i++) {
            if (cur >= VID.buffered.start(i) - 0.5 && cur <= VID.buffered.end(i) + 0.5) {
                end = VID.buffered.end(i);
                break;
            }
        }
        if (!end) end = VID.buffered.end(VID.buffered.length - 1);
        var ahead = Math.max(0, end - cur);
        if (ahead <= 0) return null;
        return Math.min(100, (ahead / VV_LOAD_TARGET_S) * 100);
    } catch (e) {
        return null;
    }
}

// 还要多久才能开始（或恢复）播放（秒）。只用"确实在长"的信号，算不出来就不写：
//   1) 缓冲增长速度（秒媒体 / 秒真实时间）—— 通用，直链与 HLS 都能用；
//      但缓冲还是 0 的时候没有增长，这时给不出数（那就别编，加载环 + 速度已经够看）
//   2) HLS 有分片吞吐与当前档码率时，能换算"每秒填几秒媒体"，第一片下完就有数
// 目标缓冲量取 1.5 秒：播放器够 1 秒就能起/能续，按 15 秒目标算出来的是"缓冲攒满"，
// 比用户真正要等的时间长一个量级，等于骗人。
var VV_ETA_TARGET_S = 1.5;
// 当前分片下到几成了（已下载字节 / 已耗时）：这一版 hls.js 没有 FRAG_LOAD_PROGRESS
// 事件（vendor 里连事件名都没有），但 FRAG_LOADING 给出的 frag.stats 会随 XHR 的
// onprogress 实时更新（真机实测 XHR 有 300 次增量回调、lengthComputable=1、total 有值），
// 而加载层本来就在 300ms 轮询刷新，顺手读出来就够算 ETA 了。
// 注意 stats.loading.start 是 performance.now()，别拿 Date.now() 去减。
function vvReadFragProgress(act) {
    try {
        var st = act && act._liveFrag && act._liveFrag.stats;
        if (!st || !st.loading || !st.loading.start) return;
        var now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        var el = now - st.loading.start;
        if (!(el > 0)) return;
        var done = st.loaded || 0;
        act._liveMs = Math.round(el);
        act._liveLoaded = done;
        act._liveTotal = st.total || 0;
        // 瞬时速度（最近一个采样窗口）：全程平均会把慢启动那几百毫秒摊进去，
        // ETA 就会一直偏高（实测首片 15s，全程平均算出来 32s，起播时还剩"13s"）
        var lm = act._liveLastMs || 0, ld = act._liveLastLoaded || 0;
        if (lm && el - lm >= 250 && done > ld) {
            var inst = (done - ld) / ((el - lm) / 1000);   // 字节/秒
            act._liveBps = act._liveBps ? (act._liveBps * 0.5 + inst * 0.5) : inst;
        }
        act._liveLastMs = el;
        act._liveLastLoaded = done;
    } catch (e) {}
}
function vvLoadEta(act, ahead) {
    try {
        if (!act) return 0;
        var need = Math.max(0, VV_ETA_TARGET_S - (ahead || 0));
        if (need <= 0) return 0;
        var secs = 0;
        // ① 有总大小与时长：算出"够播的那点数据"还差多少字节，排队里最准
        //    （直接拿剩余字节算会变成"整段下完还要多久"，能差十倍）
        var total = act._total || 0, loaded = act._loaded || 0;
        var dur = (VID && VID.duration && isFinite(VID.duration)) ? VID.duration : 0;
        if (total > 0 && act._spd > 0 && dur > 0) {
            var needB = total * (VV_ETA_TARGET_S / dur) - loaded;
            if (needB > 0) secs = needB / (act._spd * 1024);
        }
        // ② 缓冲增长速度（秒媒体 / 秒真实时间）：通用信号
        if (!secs) {
            var rate = act._aheadRate || 0;
            var isHls = !!(act.item && act.item.type === 'HLS');
            // ③ HLS 起播阶段等的是"首个分片下完"，不是"够 1.5s 缓冲"：
            //    分片没 append 之前一帧都画不出来，按够播换算会给出一个远小于真实
            //    等待的数（慢源上 2s vs 实际 15s），那是骗人。这里直接用 hls 自己
            //    的分片进度算「这一片还要多久」。
            //    一旦下完过一片（_fragLoads 非空），首片已就绪，正在下的就是"下一片"，
            //    拿它算会让用户以为还要等很久（实测首片 15s 下完后转码期间写着"约 10s"，
            //    而真实只剩 1.3s）——那时改走 ④ 的码率换算。
            if (isHls && !((act._lastGoodT || 0) > 0.5) && !(act._fragLoads && act._fragLoads.length)) {
                var liveMs = act._liveMs || 0, liveDone = act._liveLoaded || 0, liveTotal = act._liveTotal || 0;
                if (liveMs >= 250 && liveDone > 0 && liveTotal > liveDone) {
                    // 优先用瞬时速度：平均速度把慢启动摊进去，会一直偏大
                    var sp2 = (act._liveBps > 0) ? act._liveBps : (liveDone / liveMs) * 1000;
                    if (sp2 > 0) secs = (liveTotal - liveDone) / sp2;
                }
            }
            // ④ 分片全部下完（没有在下的片）时，用「分片吞吐 ÷ 当前档码率」换算
            //    "每秒填几秒媒体"。这是 HLS 唯一剩下的估算路径，粗但聊胜于无。
            if (!secs && !(rate > 0.01) && isHls) {
                var bps = act._fragMsSum > 0 ? (act._fragBytesSum / act._fragMsSum) * 1000 : 0;
                var inst = act.hlsInst;
                var lv = inst && inst.levels && inst.currentLevel >= 0 ? inst.levels[inst.currentLevel] : null;
                var br = lv && lv.bitrate;
                if (bps > 0 && br > 0) rate = (bps * 8) / br - ((VID && !VID.paused) ? 1 : 0);
            }
            if (!secs && rate > 0.01) secs = need / rate;
        }
        var eta = Math.round(secs);
        return (eta >= 1 && eta <= 180) ? eta : 0;
    } catch (e) { return 0; }
}

// 统一的进度刷新：
// - 直链 mp4：能拿到总长度就用真实下载百分比，否则退回"缓冲时长比"
// - HLS：没有"总大小"概念，用"已缓冲时长 / 目标缓冲时长"当进度
// 大转圈只在"正在等数据"时出现；mp4 播放起来之后，细进度条继续显示下载进度直到完成
function vvUpdateLoadProgress() {
    try {
        if (!LOADING) return;
        var act = VV.active;
        if (!act) return;
        vvReadFragProgress(act);
        var isHls = act.item && act.item.type === 'HLS';
        var pct = null, detail = '';
        var ahead = 0;
        try {
            if (VID && VID.buffered && VID.buffered.length) {
                ahead = Math.max(0, VID.buffered.end(VID.buffered.length - 1) - (VID.currentTime || 0));
            }
        } catch (eA) {}
        // 缓冲增长速度（秒媒体 / 秒真实时间）：拿不到总大小时，这是唯一能估"还要多久"的信号。
        // 平滑一下，避免单个采样窗口里 ahead 跳变（seek 后预读、切档）把 ETA 带飞。
        try {
            var nowMs = Date.now();
            if (!act._aheadT) { act._aheadT = nowMs; act._ahead0 = ahead; }
            else if (nowMs - act._aheadT >= 600) {
                var dA = ahead - (act._ahead0 || 0);
                var dtS = (nowMs - act._aheadT) / 1000;
                if (dtS > 0) {
                    var r0 = dA / dtS;
                    if (r0 > 0) act._aheadRate = act._aheadRate ? (act._aheadRate * 0.5 + r0 * 0.5) : r0;
                    else if (r0 < 0) act._aheadRate = 0;   // 在播、缓冲没长：不算"在等"
                }
                act._aheadT = nowMs;
                act._ahead0 = ahead;
            }
        } catch (eR0) {}
        if (isHls) {
            var sp = act._fragMsSum > 0 ? (act._fragBytesSum / act._fragMsSum) * 1000 / 1024 : (act._spd || 0);
            if (ahead > 0) pct = Math.min(100, (ahead / VV_LOAD_TARGET_S) * 100);
            if (sp > 0) detail = vvFmtSpeed(sp);
            if (ahead > 0) detail = (detail ? detail + ' · ' : '') + '已缓冲 ' + ahead.toFixed(1) + 's';
        } else {
            var total = act._total || 0, loaded = act._loaded || 0;
            if (total > 0) {
                pct = Math.min(100, (loaded / total) * 100);
                detail = vvFmtBytes(loaded) + ' / ' + vvFmtBytes(total);
                if (act._spd > 0) detail += ' · ' + vvFmtSpeed(act._spd);
            } else if (ahead > 0) {
                pct = Math.min(100, (ahead / VV_LOAD_TARGET_S) * 100);
                detail = '已缓冲 ' + ahead.toFixed(1) + 's';
                if (act._spd > 0) detail += ' · ' + vvFmtSpeed(act._spd);
            }
        }
        // 还要等多久：慢网时"数字在涨"仍不足以判断，给个时间用户才愿意继续等
        var etaS = vvLoadEta(act, ahead);
        // detail 可能是空的（HLS 刚连上，速度还没测出来）：别让文案以「 · 约」打头
        if (etaS > 0) detail += (detail ? ' · ' : '') + '约 ' + (etaS >= 60 ? Math.round(etaS / 60) + ' 分钟' : etaS + 's');
        var spinnerOn = LOADING.classList.contains('on');
        if (spinnerOn) {
            // 只有"播放中卡顿"才强制不确定态：
            // 缓冲深的时候 ahead 可能已经远超目标（seek 后预读 80s），
            // 照"已缓冲/目标"算就是 100%，会出现「满环 + 写着缓冲中」的矛盾画面。
            // 但起播首屏加载不能这么处理 —— 那时 _lastGoodT 还是 0（还没成功播过一帧），
            // 必须照常显示百分比，否则用户首屏永远看不到进度。
            var playedBefore = (act._lastGoodT || 0) > 0.5;
            var indetNow = (pct === null) || (!!act._buffering && playedBefore);
            vvSetLoadPct(indetNow ? null : pct, indetNow, detail);
        } else {
            // 不在加载：只有直链还没下完时，才让顶部细条继续显示下载进度
            if (!isHls && total > 0 && loaded < total) {
                vvShowLoadBar(true);
                if (LOADBAR) {
                    LOADBAR.classList.remove('indet');
                    if (LOADFILL) LOADFILL.style.width = pct + '%';
                }
            } else {
                vvShowLoadBar(false);
            }
        }
    } catch (e) {}
}

// 分片首字节超时：正常播放要短（慢分片尽快失败 → ABR 降档重试），
// seek 时放宽（慢 CDN 也别被中途放弃，否则跳转永远失败）。
var VV_FRAG_TTF = 10000;
var VV_FRAG_MAX_LOAD = 60000;
var VV_FRAG_TTF_SEEK = 45000;
var VV_FRAG_MAX_LOAD_SEEK = 180000;

// —— MSE codec 约束位兜底 ——
// 很多直播/点播码流的 H.264 SPS 带 constraint_set 标志，hls.js 据此拼出的 MIME 形如
// avc1.640128；而 Chromium 系（含 Android WebView）的 mp4 demuxer 只认约束字节为 00 的
// 等价写法 avc1.640028，addSourceBuffer 直接抛 NotSupportedError。外部表现就是
// "加载圈转到 100% 然后黑屏"或者一直转圈，错误卡只说无法播放，完全看不出是编码标号问题。
// 这里在创建 SourceBuffer 前做一次等价改写：profile 与 level 原样保留，只把约束位归零，
// 且必须 isTypeSupported 为 true 才换，避免把本来就播不了的流硬塞进去。
var VV_MS_PATCHED = false;

function vvFixMimeCodec(mime) {
    try {
        if (!mime || typeof mime !== 'string' || mime.indexOf('avc') < 0) return mime;
        var MS = window.MediaSource;
        if (!MS || typeof MS.isTypeSupported !== 'function') return mime;
        if (MS.isTypeSupported(mime)) return mime;
        var out = mime.replace(/avc([13])\.([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})/g, function (all, ver, prof, cons, lev) {
            if (cons === '00') return all;
            return 'avc' + ver + '.' + prof + '00' + lev;
        });
        if (out !== mime && MS.isTypeSupported(out)) return out;
    } catch (e) {}
    return mime;
}

function vvPatchMseCodec() {
    if (VV_MS_PATCHED) return;
    VV_MS_PATCHED = true;
    try {
        var MS = window.MediaSource;
        if (!MS || !MS.prototype || typeof MS.prototype.addSourceBuffer !== 'function') return;
        var orig = MS.prototype.addSourceBuffer;
        MS.prototype.addSourceBuffer = function (mime) {
            var m = mime;
            try { m = vvFixMimeCodec(mime); } catch (e) {}
            try {
                return orig.call(this, m);
            } catch (e2) {
                // 改写后仍失败：退回原写法，让 hls.js 走自己的错误分支（别把原始错误吞掉）
                if (m !== mime) return orig.call(this, mime);
                throw e2;
            }
        };
    } catch (e) {}
}

// hls.js 每次拉分片都会重新读 config.fragLoadPolicy.default，
// 所以运行时改这两个字段，对下一片立即生效。
function vvHlsSetSeekMode(inst, on) {
    try {
        if (!inst || !inst.config || !inst.config.fragLoadPolicy) return;
        var d = inst.config.fragLoadPolicy.default;
        if (!d) return;
        d.maxTimeToFirstByteMs = on ? VV_FRAG_TTF_SEEK : VV_FRAG_TTF;
        d.maxLoadTimeMs = on ? VV_FRAG_MAX_LOAD_SEEK : VV_FRAG_MAX_LOAD;
    } catch (e) {}
}

// hls.js 移动端参数：参考官方 API 的 loadPolicy / gap controller 建议。
// 目标：弱网起播快、seek 遇到小缓冲空洞不卡死、断流后从当前位置恢复。
// 画质红线：不做任何自动降档。掉帧 / 小窗 / 并行 / 解码器重试都只能改缓冲与 UI，
// 不能改码率档位；要降画质只能由用户在「画质」菜单里手动选。
function vvHlsConfig() {
    return {
        enableWorker: true,
        lowLatencyMode: false,
        // 媒体分片走 OPFS 缓存 loader（13-opfs.js）：命中缓存的分片不发网络请求。
        // 只接 fragment（清单/加密 key 走 pLoader / loader），缓存失败自动回落网络加载。
        fLoader: vvOpfsFragLoader,
        // 清单（主清单 / 子清单 / 音轨字幕清单）与加密 key 走带 GM 兜底的 loader：
        // 默认 XHR 先试，被 CORS / 防盗链挡掉再用 GM_xmlhttpRequest 重试一次。
        // 少数站点「页面里能播、插件里一直转圈」就是卡在这一步。
        pLoader: vvGmFallbackLoader,
        loader: vvGmFallbackLoader,
        // 不按播放器 DOM 尺寸封顶：手机 WebView 里播放器常被 CSS 缩到 360×203，
        // 按它封顶会把 720P/1080P 档直接排除，且网页铺满 / 系统全屏后尺寸还会变。
        capLevelToPlayerSize: false,
        // 不因掉帧降档：UI 毛玻璃引起的合成掉帧跟视频解码无关，
        // 以前这会让画面在打开菜单时悄悄变糊；掉帧改由 lowFx 在 UI 层解决。
        capLevelOnFPSDrop: false,
        // -1 = 交给 ABR 自动选档（配合 2Mbps 起估），不再硬钉最低档起播。
        startLevel: -1,
        startFragPrefetch: true,
        testBandwidth: false,
        abrBandWidthUpFactor: 0.6,
        // 点播不是直播，缓冲越深越抗抖：36s 目标（6s 分片约 6 片余量）。
        // 回看缓冲全留（Infinity，hls.js 默认值，与桌面播放器行为一致）：
        // 跳远处再跳回任意已看位置直接命中缓冲，不重新下载。
        // 已播数据是 SourceBuffer 里的压缩分片（≈ 码率 × 时长），1080P 一集最多
        // 几百 MB —— 这是全留的固有代价，多实例并发的内存上限仍由
        // maxBufferSize 预算与默认单实例模式兜底。
        backBufferLength: Infinity,
        maxBufferLength: 36,
        maxMaxBufferLength: 72,
        maxBufferSize: 50 * 1000 * 1000,
        maxBufferHole: 0.5,
        nudgeOffset: 0.2,
        nudgeMaxRetry: 6,
        highBufferWatchdogPeriod: 2,
        maxFragLookUpTolerance: 0.5,
        // 2Mbps 起估：原来 500k 会让前 30 秒一直在最低档爬坡，每次升档都吃空缓冲
        abrEwmaDefaultEstimate: 2000000,
        manifestLoadPolicy: {
            default: {
                maxTimeToFirstByteMs: 12000,
                maxLoadTimeMs: 30000,
                timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 },
                errorRetry: { maxNumRetry: 3, retryDelayMs: 800, maxRetryDelayMs: 8000 }
            }
        },
        playlistLoadPolicy: {
            default: {
                maxTimeToFirstByteMs: 12000,
                maxLoadTimeMs: 30000,
                timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 },
                errorRetry: { maxNumRetry: 3, retryDelayMs: 800, maxRetryDelayMs: 8000 }
            }
        },
        fragLoadPolicy: {
            default: {
                // 默认走快速失败；seek 期间由 vvHlsSetSeekMode 放宽
                maxTimeToFirstByteMs: VV_FRAG_TTF,
                maxLoadTimeMs: VV_FRAG_MAX_LOAD,
                timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 },
                errorRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 10000 }
            }
        }
    };
}

function vvCanNativeHls() {
    try { return !!(VID && VID.canPlayType && VID.canPlayType('application/vnd.apple.mpegurl')); } catch (e) { return false; }
}

// 优先用构建时内联的标准版 hls.js：很多站点会往页面里注入自家魔改版并覆盖 window.Hls
// （页面注入的是定制版），第三方再拿它 new 实例时行为完全不可控，常见表现就是
// 主清单能解析、分片却永远进不了 SourceBuffer，最后只剩黑屏。
function vvPickHlsCtor() {
    try {
        var own = window.__vvHlsCtor;
        if (own && typeof own.isSupported === 'function' && own.isSupported()) return own;
    } catch (e1) {}
    try {
        var g = window.Hls;
        if (g && typeof g.isSupported === 'function' && g.isSupported()) return g;
    } catch (e2) {}
    return null;
}

function vvHasMseHls() {
    return !!vvPickHlsCtor();
}

function vvLoadMedia(item) {
    vvKillMedia();
    // vvKillMedia → vvHardReleaseVideo 会把音量压成 0、静音打开（为了立刻止住残余音频）。
    // 重建时第一件事就是把用户原来的音量/静音还回去，否则整条重建之后画面在动、
    // 声音一直是 0——用户感知就是"播放没声音"，而且每次从后台切回来都要中一次。
    try { vvRestoreAudio(VID); } catch (eVA) {}
    if (VV.active) {
        VV.active._waitCount = 0;
        VV.active._waitMs = 0;
        VV.active._waitStart = 0;
        VV.active._fragLoads = [];
        VV.active._fragMs = 0;
        VV.active._fragBytes = 0;
        VV.active._fragMsSum = 0;
        VV.active._fragBytesSum = 0;
        VV.active._fragLoadingSince = 0;
        VV.active._fragLoadedAt = 0;
        // 当前分片的实时进度（ETA 用）：换源后必须清零，否则拿上一片的字节数去
        // 估这一片，会算出一个和现实无关的数
        VV.active._liveMs = 0;
        VV.active._liveLoaded = 0;
        VV.active._liveTotal = 0;
        VV.active._liveBps = 0;
        VV.active._liveLastMs = 0;
        VV.active._liveLastLoaded = 0;
        VV.active._liveFrag = null;
        // 起播看门狗的判据全部重置：换源/重建是一次全新的起播，不能带着上一轮的
        // "刚下到过数据"记录，否则新地址明明没动静也会被续命拖到总上限。
        VV.active._netAt = 0;
        VV.active._manifLoadingSince = 0;
        VV.active._wdogT0 = 0;
        VV.active._wdogExtend = 0;
        VV.active._loaded = 0;
        VV.active._total = 0;
        VV.active._spd = 0;
        VV.active._spdT = 0;
        VV.active._spdB = 0;
        VV.active._buffering = false;
        VV.active._sawFrame = false;
        VV.active._lastHttpCode = 0;
        VV.active._lastHttpCodeAt = 0;
        VV.active._blobOnly = false;
        VV.active._netFail = 0;
        try { clearTimeout(VV.active._seekModeTimer); } catch (eSM) {}
        VV.active._seekModeTimer = 0;
    }
    var url = item.url;
    // 起播看门狗：打开后 12s 还没有画面就给错误卡片（不同站点策略差异很大，不能只靠 toast）
    vvHideErr();
    // 封面先顶上去，首帧到了（playing）再摘
    vvShowPoster(vvPickPoster(item));
    vvArmStartWatchdog();
    if (item.type === 'BLOB') {
        // blob: 是页面自己 MSE 会话的句柄，换到独立播放器必然拿不到数据
        if (VV.active) VV.active._blobOnly = true;
        vvAttachDirect(url, true);
        return;
    }
    if (item.type === 'HLS') {
        // 先把 codec 约束位的兜底补丁装上，hls.js 建 SourceBuffer 时才能被接住
        vvPatchMseCodec();
        var engine = VV.cfg.hlsEngine || 'auto';
        // 系统原生 HLS 通常更省电/更流畅，也不受 CORS 限制；但部分 WebView 不支持
        if (engine === 'native') {
            if (vvCanNativeHls()) {
                if (VV.active) VV.active._nativeTried = true;
                vvAttachDirect(url, false);
                vvToast('使用系统 HLS 播放');
                return;
            }
            vvToast('系统不支持原生 HLS，改用 hls.js', true);
        }
        // 系统 WebView 支持原生 HLS 且没有 MSE 能力时直接走原生，省去 CDN 等待
        if (!vvHasMseHls() && vvCanNativeHls()) {
            if (VV.active) VV.active._nativeTried = true;
            vvAttachDirect(url, false);
            vvToast('使用系统 HLS 播放');
            return;
        }
        vvLoadHls(function (ok, hlsCtor) {
            if (!ok) {
                vvAttachDirect(url, false);
                vvToast('无法加载 hls.js，尝试原生播放 m3u8', true);
                return;
            }
            try {
                // hls.js 的 Events/ErrorTypes 是构造函数上的静态成员，实例上没有
                var hlsEv = hlsCtor.Events || {};
                var hlsErr = hlsCtor.ErrorTypes || {};
                // 缓存 loader 的内部实现取自这份 hls.js 的默认 XHR loader（版本可能不同，
                // 不能在模块加载期静态抓）
                try { vvOpfsSetInner(hlsCtor); } catch (eOI2) {}
                var inst = vvTrackHls(new hlsCtor(vvHlsConfig()));
                VV.active.hls = inst;
                // 清单/子清单阶段也是"请求在飞"：弱网下主清单跳两级子清单能磨十几秒，
                // 这段时间 fMP4/TS 一个分片都还没开始下，只有 FRAG_* 事件时看门狗等于瞎的。
                // 这里补上 MANIFEST_* / LEVEL_* 的在飞标记，并算作"有数据到账"。
                var manifBusy = ['MANIFEST_LOADING', 'LEVEL_LOADING', 'AUDIO_TRACK_LOADING'];
                var manifDone = ['MANIFEST_LOADED', 'LEVEL_LOADED', 'AUDIO_TRACK_LOADED'];
                manifBusy.forEach(function (en) {
                    if (!hlsEv[en]) return;
                    inst.on(hlsEv[en], function () {
                        try { if (VV.active) VV.active._manifLoadingSince = Date.now(); } catch (eMn0) {}
                    });
                });
                manifDone.forEach(function (en) {
                    if (!hlsEv[en]) return;
                    inst.on(hlsEv[en], function () {
                        try {
                            if (VV.active) {
                                VV.active._manifLoadingSince = 0;
                                VV.active._netAt = Date.now();
                            }
                        } catch (eMn1) {}
                    });
                });
                ['MANIFEST_LOAD_ERROR', 'MANIFEST_LOAD_TIMEOUT', 'LEVEL_LOAD_ERROR', 'LEVEL_LOAD_TIMEOUT'].forEach(function (en) {
                    if (!hlsEv[en]) return;
                    inst.on(hlsEv[en], function () {
                        try { if (VV.active) VV.active._manifLoadingSince = 0; } catch (eMn2) {}
                    });
                });
                if (hlsEv.MANIFEST_PARSED) inst.on(hlsEv.MANIFEST_PARSED, function () {
                    try {
                        VV.active._netFail = 0;
                        VV.active._hlsRetried = false;
                        var ls = inst.levels || [];
                        if (ls.length > 1) vvBuildQualityMenu(ls, inst);
                        // 画质红线：解码器重试过也不设 autoLevelCapping，
                        // 让 ABR 按带宽自己选档；要降档由用户在画质菜单手动选。
                        var ats = inst.audioTracks || [];
                        VV.active.hlsInst = inst;
                        VV.active.audioTracks = ats;
                        // 字幕轨与音轨同一时机捕获；默认关闭（subtitleTrack -1），
                        // 用户在「更多 → 字幕」里手动选。
                        // 注意：全量构建里轨道列表在 MANIFEST_PARSED 之后才由 switchLevel
                        // 填充（SUBTITLE_TRACKS_UPDATED / AUDIO_TRACKS_UPDATED），这里只兜底，
                        // 真正的列表更新走下面的事件监听。
                        try { VV.active.subTracks = inst.subtitleTracks || []; } catch (eSub) { VV.active.subTracks = []; }
                        try { VV.active.audioTracks = inst.audioTracks || []; } catch (eAud) {}
                        if (ats.length > 1) {
                            VV.active.audioIndex = typeof inst.audioTrack === 'number' ? inst.audioTrack : 0;
                            vvUpdateSpeedChip();
                        }
                        // 续播：清单解析完就直接从目标位置拉分片。
                        // 等 loadedmetadata 再 seek 的话，hls 已经把 0s 附近那片下完了，
                        // 用户要为"下一片再 flush 一次"多等 0.7 秒左右（真机实测）。
                        var es = vvEarlyStart();
                        if (es.t > 5) {
                            try { inst.startLoad(es.t); } catch (eES) {}
                            try { VV.active._earlyT = es.t; } catch (eES2) {}
                        }
                    } catch (eQ) {}
                });
                // 轨道列表的真正更新点：全量构建里 switchLevel 在 LEVEL_LOADING 阶段才
                // 把字幕/音轨组填进 tracksInGroup，随后触发这两个事件（MANIFEST_PARSED
                // 时 inst.subtitleTracks 还是空数组，只在这里抓会永远拿到 0）。
                if (hlsEv.SUBTITLE_TRACKS_UPDATED) inst.on(hlsEv.SUBTITLE_TRACKS_UPDATED, function (eST, dST) {
                    try {
                        if (!VV.active) return;
                        VV.active.subTracks = (dST && dST.subtitleTracks) || [];
                        // 默认关闭：清单标了 AUTOSELECT=YES/DEFAULT=YES 时 hls.js 会自己选轨
                        // 起播就显示字幕；在用户明确选过之前一律压回 -1。
                        if (!VV.active._subUserPick && typeof inst.subtitleTrack === 'number' && inst.subtitleTrack >= 0) {
                            inst.subtitleTrack = -1;
                        }
                    } catch (eST2) {}
                });
                if (hlsEv.AUDIO_TRACKS_UPDATED) inst.on(hlsEv.AUDIO_TRACKS_UPDATED, function (eAT, dAT) {
                    try {
                        if (!VV.active) return;
                        VV.active.audioTracks = (dAT && dAT.audioTracks) || [];
                        if (VV.active.audioTracks.length > 1) vvUpdateSpeedChip();
                    } catch (eAT2) {}
                });
                if (hlsEv.LEVEL_SWITCHED) inst.on(hlsEv.LEVEL_SWITCHED, function (eL, dataL) {
                    try {
                        var lv = inst.levels && inst.levels[dataL.level];
                        if (lv && lv.height) {
                            VV.active.qAutoHeight = lv.height;
                            vvUpdateSpeedChip();
                        }
                    } catch (eLS) {}
                });
                if (hlsEv.FRAG_LOADING) inst.on(hlsEv.FRAG_LOADING, function (eFL1, dataFL) {
                    try {
                        if (VV.active) {
                            VV.active._fragLoadingSince = Date.now();
                            // 留住这一片，ETA 要轮询问它"下到几成了"
                            VV.active._liveFrag = (dataFL && dataFL.frag) || null;
                        }
                    } catch (eFL0) {}
                });
                if (hlsEv.FRAG_LOADED) inst.on(hlsEv.FRAG_LOADED, function (eF, dataF) {
                    try {
                        if (VV.active) {
                            VV.active._fragLoadingSince = 0;
                            // 这一片下完了，实时进度不再代表"在等的东西"，交给累计吞吐
                            VV.active._liveFrag = null;
                            VV.active._liveMs = 0;
                            VV.active._liveLoaded = 0;
                            VV.active._liveTotal = 0;
                            VV.active._liveBps = 0;
                            VV.active._liveLastMs = 0;
                            VV.active._liveLastLoaded = 0;
                            // 记录"最近一次真的拿到分片"的时刻：起播看门狗用它区分
                            // 「网络慢但数据在走」和「流根本没动静」
                            VV.active._fragLoadedAt = Date.now();
                            VV.active._netAt = Date.now();
                            VV.active._netFail = 0;
                            VV.active._mediaFail = 0;
                            VV.active._hlsRetried = false;
                            var st = dataF && dataF.frag && dataF.frag.stats;
                            if (st && st.loading && st.loading.start && st.loading.end) {
                                VV.active._fragMs = Math.max(0, Math.round(st.loading.end - st.loading.start));
                                VV.active._fragBytes = st.loaded || (st.loading && st.loading.bytes) || 0;
                                VV.active._fragMsSum = (VV.active._fragMsSum || 0) + VV.active._fragMs;
                                VV.active._fragBytesSum = (VV.active._fragBytesSum || 0) + VV.active._fragBytes;
                                VV.active._fragLoads = VV.active._fragLoads || [];
                                VV.active._fragLoads.push(VV.active._fragMs);
                                if (VV.active._fragLoads.length > 8) VV.active._fragLoads.shift();
                            }
                            vvUpdateLoadProgress();
                        }
                    } catch (eFL) {}
                });
                // 分片失败/超时后要清掉“正在加载”标记，watchdog 才能重试
                ['FRAG_LOAD_ERROR', 'FRAG_LOAD_TIMEOUT', 'FRAG_LOAD_EMERGENCY_ABORTED'].forEach(function (en) {
                    if (hlsEv[en]) inst.on(hlsEv[en], function () {
                        try { if (VV.active) VV.active._fragLoadingSince = 0; } catch (eFL2) {}
                    });
                });
                if (hlsEv.ERROR) inst.on(hlsEv.ERROR, function (eType, data) {
                    if (!data) return;
                    // 留一份现场：真机上"能加载但播不了"到底是网络、鉴权还是解码器，
                    // 只看界面是分不出来的，自检面板要靠这条判断。
                    try {
                        VV._lastHlsErr = {
                            type: data.type || '', details: data.details || '',
                            fatal: !!data.fatal,
                            code: (data.response && data.response.code) || 0,
                            at: Date.now()
                        };
                    } catch (eLE) {}
                    try {
                        if (!data.fatal) {
                            // 记录最近一次 HTTP 状态，供失败卡片判断"是 403 还是网络问题"。
                            // 音轨 / 字幕清单的 4xx 不算主源被拒：hls.js 会继续用别的档位正常播，
                            // 把它记进 _lastHttpCode 会让起播看门狗把整条流误判成已死。
                            try {
                                var sideTrack = /audioTrack|subtitleTrack/i.test(String(data.details || ''));
                                if (!sideTrack && data.response && data.response.code && VV.active) {
                                    VV.active._lastHttpCode = data.response.code;
                                    VV.active._lastHttpCodeAt = Date.now();
                                }
                            } catch (eC0) {}
                            // 只在完全没有画面数据时轻推一下；seek 过程中不要反复 startLoad 打断分片加载
                            if (data.details === 'bufferStalledError' && VID && VID.readyState < 2) vvHlsNudge(inst);
                            return;
                        }
                        // 403 基本等于"这个地址不给第三方便用"（一次性 token / 防盗链），
                        // 重试再多次也不会好，直接给失败卡片，别让用户对着黑屏等
                        var hc = 0;
                        try { hc = (data.response && data.response.code) || 0; } catch (eC1) {}
                        // fatal 的 4xx/5xx 也要落账：否则看门狗拿到的 code 恒为 0，
                        // 既判不出「源站拒绝」，失败文案也只能是那句通用的「长时间没有拿到画面数据」。
                        try {
                            if (hc && VV.active && !/audioTrack|subtitleTrack/i.test(String(data.details || ''))) {
                                VV.active._lastHttpCode = hc;
                                VV.active._lastHttpCodeAt = Date.now();
                            }
                        } catch (eC2a) {}
                        if (hc === 403 || hc === 401) {
                            try { if (VV.active) VV.active._lastHttpCode = hc; } catch (eC2) {}
                            vvShowErr('源站返回 HTTP ' + hc + '，拒绝第三方播放。这类站点的播放地址常是一次性鉴权的，被页面播放器用掉后无法复用。可以点「外部播放器」试试，或直接在页面里播放。', '这个视频源播不了');
                            try { inst.stopLoad(); } catch (eC3) {}
                            return;
                        }
                        var pos = Math.max(0, (VID && VID.currentTime) || 0);
                        if (data.type === hlsErr.NETWORK_ERROR) {
                            VV.active._netFail = (VV.active._netFail || 0) + 1;
                            // 自动模式下 hls.js 连续拉流失败（常见于 CORS/防盗链）时尝试系统原生 HLS
                            if (VV.cfg.hlsEngine === 'auto' && VV.active._netFail >= 3 && !VV.active._nativeTried && vvCanNativeHls()) {
                                VV.active._nativeTried = true;
                                try { inst.destroy(); } catch (eND) {}
                                VV.active.hls = null;
                                VV.active._inst = null;
                                vvToast('hls.js 拉流失败，改用系统 HLS', true);
                                var natT = pos;
                                vvAttachDirect(url, false);
                                var onNatMeta = function () {
                                    try { VID.removeEventListener('loadedmetadata', onNatMeta); } catch (eNM) {}
                                    try { if (natT > 0.5) VID.currentTime = natT; } catch (eNS) {}
                                };
                                try { VID.addEventListener('loadedmetadata', onNatMeta); } catch (eNA) {}
                                return;
                            }
                            if (VV.active._netFail <= 6) {
                                vvToast('m3u8 网络断流，第 ' + VV.active._netFail + ' 次重连…');
                                setTimeout(function () {
                                    try {
                                        // 主清单/子清单失败时只 startLoad 往往无效，需要重新 loadSource
                                        var needManifest = /manifest|level/i.test(data.details || '') || !inst.levels || !inst.levels.length;
                                        if (needManifest) inst.loadSource(url);
                                        inst.startLoad(pos);
                                    } catch (eN) {}
                                }, 1000 * Math.min(4, VV.active._netFail));
                            } else {
                                vvHideLoading();
                                vvToast('m3u8 多次重连失败，试试下载或换线路', true);
                            }
                        } else if (data.type === hlsErr.MEDIA_ERROR) {
                            VV.active._mediaFail = (VV.active._mediaFail || 0) + 1;
                            // "分片下载正常、就是不出画"在 hls.js 里几乎都落到这里：
                            // addSourceBuffer / appendBuffer 拿不到解码器。
                            // 原地 recoverMediaError 救不了这种情况，第二次就直接让位 + 重建。
                            if (VV.active._mediaFail >= 2 && vvCodecRescue('media')) return;
                            if (VV.active._mediaFail <= 3) {
                                vvToast('解码异常，正在恢复…');
                                setTimeout(function () {
                                    try {
                                        if (VV.active._mediaFail === 2 && inst.swapAudioCodec) inst.swapAudioCodec();
                                        inst.recoverMediaError();
                                    } catch (eM) {}
                                }, 400);
                            } else {
                                vvToast('解码持续失败：可能同时打开的 m3u8 页面太多，关掉其他页面后用「重建播放实例」', true);
                            }
                        } else {
                            if (!VV.active._hlsRetried) {
                                VV.active._hlsRetried = true;
                                vvToast('m3u8 加载失败，重新拉流中…');
                                setTimeout(function () {
                                    try {
                                        inst.loadSource(url);
                                        inst.startLoad(pos);
                                    } catch (eR) {}
                                }, 1000);
                            } else {
                                vvHideLoading();
                                vvToast('m3u8 无法播放，可复制链接换播放器', true);
                            }
                        }
                    } catch (eErr) {}
                });
                inst.attachMedia(VID);
                inst.loadSource(url);
                VV.active._inst = inst;
                // 立即在用户手势内调用 play，避免 hls.js 等待播放才拉流、以及自动播放被拦截
                VID.play().catch(function () {
                    try { inst.startLoad(); } catch (eP2) {}
                });
            } catch (e2) {
                vvAttachDirect(url, false);
                vvToast('m3u8 初始化失败，尝试原生播放', true);
            }
        });
        return;
    }
    vvAttachDirect(url, item.type === 'BLOB', item.type === 'HLS' ? 0 : vvEarlyStart().t);
}

function vvAttachDirect(url, isBlob, startT) {
    try {
        var src = url;
        // 只有渐进式直链能用媒体片段把起点带上；blob（页面自己的 MSE 句柄）和
        // m3u8（原生 HLS 是否认 #t= 各机型不一致）都老实用 seek 的方式。
        if (!isBlob && startT > 5) {
            src = vvWithStartFragment(url, startT);
            if (VV.active) { VV.active._srcFrag = 1; VV.active._earlyT = startT; }
        }
        VID.src = src;
        VID.load();
        VID.play().catch(function () {
            if (isBlob) vvToast('原生流可能已失效，建议退回网页内播放', true);
        });
    } catch (e1) {
        vvToast('播放失败');
    }
}

// —— hls 实例池 ——
// 每个 new 出来的 Hls 都登记在这里，destroy 时自动出池。关闭播放器时再统一清一次池，
// 这样无论哪条分支（换源、失败重试、连续起播）漏掉了 destroy，都不会把实例和它背后的
// Worker / SourceBuffer / MediaCodec 留在页面里——Android WebView 上这类残留正是
// "退出播放器后要过一会、甚至关了页签才恢复正常"的元凶。
function vvTrackHls(inst) {
    try {
        if (!inst) return inst;
        if (!VV._hlsPool) VV._hlsPool = [];
        VV._hlsPool.push(inst);
        var rawDestroy = inst.destroy;
        inst.destroy = function () {
            try {
                var arr = VV._hlsPool || [];
                var i = arr.indexOf(inst);
                if (i >= 0) arr.splice(i, 1);
                VV._killCount = (VV._killCount || 0) + 1;
            } catch (e0) {}
            try { if (typeof rawDestroy === 'function') return rawDestroy.call(inst); } catch (e1) {}
        };
    } catch (e) {}
    return inst;
}

function vvKillAllHls() {
    var pool = (VV._hlsPool || []).slice();
    VV._hlsPool = [];
    for (var i = 0; i < pool.length; i++) {
        var inst = pool[i];
        try { if (inst && typeof inst.stopLoad === 'function') inst.stopLoad(); } catch (e1) {}
        try { if (inst && typeof inst.detachMedia === 'function') inst.detachMedia(); } catch (e2) {}
        try { if (inst && typeof inst.destroy === 'function') inst.destroy(); } catch (e3) {}
    }
}

// 硬释放一个 video 元素占着的解码器。
//
// Android WebView 上 pause() 只是停播，MediaCodec 仍然被 media 进程持有；
// 真正让它 release 的只有「把元素回退到没有资源的状态」这一条路径：
//   pause → 断 srcObject → 摘 src → 清 <source> → load()
// 顺序不能换：先 load() 再摘 src 等于让 WebView 重新挂一次空资源。
// 而且这一步必须在元素还留在文档里时做，元素脱离 DOM 之后再 load() 多半是空操作。
function vvHardReleaseVideo(v) {
    if (!v) return;
    var wasSrc = '';
    try { wasSrc = v.currentSrc || v.src || ''; } catch (e0) {}
    // 先把用户原本的音量/静音记下来，再往里写"静音 + 音量 0"。
    // 释放时静音是必要的（pause 在某些机型上有延迟，残余音频会漏出来），
    // 但这是**临时状态**：重建播放实例时必须还原，否则画面在播、一点声音没有。
    // 只记一次：重建过程中可能连着释放好几轮，第一轮记的才是用户真正设的值。
    try { if (v.__vvMuted === undefined) v.__vvMuted = (v.muted === true); } catch (eM0) {}
    try { if (v.__vvVol === undefined) v.__vvVol = (typeof v.volume === 'number' ? v.volume : 1); } catch (eV0) {}
    try { v.pause(); } catch (e1) {}
    // 释放后万一还有残余音频，静音能立刻止住（pause 在某些机型上有延迟）
    try {
        v.__vvUsMuted = true;
        v.muted = true;
        VV._muteBy = 'hard';
        VV._muteCount = (VV._muteCount || 0) + 1;
    } catch (e2) {}
    try { v.volume = 0; } catch (e3) {}
    try { v.srcObject = null; } catch (e4) {}
    try { v.removeAttribute('src'); } catch (e5) {}
    try { while (v.firstChild) v.removeChild(v.firstChild); } catch (e6) {}
    // load() 走一遍"空资源"加载算法，WebView 在这里 teardown 解码器
    try { v.load(); } catch (e7) {}
    // 兜底 revoke：hls.js 正常会自己撤销它创建的 blob，但 detachMedia 与 destroy
    // 的先后顺序一变就可能漏掉，漏掉的 blob 会连带 MediaSource 一起挂在内存里
    try {
        if (wasSrc && wasSrc.indexOf('blob:') === 0) URL.revokeObjectURL(wasSrc);
    } catch (e8) {}
}

// 把 vvHardReleaseVideo / vvDetachMedia 为省资源临时压掉的音量还原回去。
// 没有这一步，用户看到的现象就是"视频在播但没声音"——而且每次从后台切回来都会中一次。
function vvRestoreAudio(v) {
    if (!v) return false;
    if (v.__vvMuted === undefined) return false;
    try { VV._muteBy = 'restore'; VV._restoreCount = (VV._restoreCount || 0) + 1; } catch (eMk) {}
    try {
        // 静音照原样还原：用户本来就是静音看的，不能擅自开声音
        v.muted = (v.__vvMuted === true);
        try { VV._userMuted = (v.__vvMuted === true); } catch (eUM) {}
        // 音量无条件还原：硬释放会把它压成 0，而"静音 + 音量 0"是两个开关，
        // 只还原静音的话，用户后面一取消静音仍然是 0，看起来还是没声音。
        var vol = (typeof v.__vvVol === 'number' && v.__vvVol > 0) ? v.__vvVol : 1;
        if (!v.volume) v.volume = vol;
    } catch (e0) {}
    try { delete v.__vvMuted; delete v.__vvVol; } catch (e1) {}
    return true;
}

function vvKillMedia() {
    vvDisarmStartWatchdog();
    try { vvDisarmFrameWatch(); } catch (eFW) {}
    var act = VV.active;
    var inst = act && act.hls;
    // 先把引用断掉：destroy 抛错时也不会留下一个"看起来还在"的悬挂实例，
    // 下次 openPlayer 就不会误判成"已有实例可复用"。
    if (act) {
        act.hls = null;
        act._inst = null;
        try { clearTimeout(act._seekModeTimer); } catch (eSM2) {}
        act._seekModeTimer = 0;
    }
    if (inst) {
        // stopLoad 先停掉还在飞的分片请求，detachMedia 断开 MSE，最后 destroy 释放 Worker。
        // 三步都是同步返回，但 destroy 内部的 transmuxer 清理是排到微任务之后的，
        // 所以后面给 video 的硬释放要留出一点时间，不能同一个 tick 全干完。
        try { if (typeof inst.stopLoad === 'function') inst.stopLoad(); } catch (e0) {}
        try { if (typeof inst.detachMedia === 'function') inst.detachMedia(); } catch (e1) {}
        try { inst.destroy(); } catch (e2) {}
    }
    vvHardReleaseVideo(VID);
}

function vvLoadHls(cb) {
    var own = vvPickHlsCtor();
    if (own) {
        cb(true, own);
        return;
    }
    var urls = VV_HLS_URLS;
    var idx = 0;
    function tryNext() {
        if (idx < urls.length) {
            var s = document.createElement('script');
            s.src = urls[idx++];
            s.onload = function () {
                var got = vvPickHlsCtor();
                if (got) {
                    try { window.__vvHlsCtor = got; } catch (eS) {}
                    cb(true, got);
                } else {
                    tryNext();
                }
            };
            s.onerror = function () { try { s.parentNode.removeChild(s); } catch (e) {} tryNext(); };
            try { document.documentElement.appendChild(s); } catch (e) { cb(false); }
            return;
        }
        if (typeof GM_xmlhttpRequest === 'function') {
            try {
                GM_xmlhttpRequest({
                    method: 'GET',
                    url: urls[0],
                    onload: function (r) {
                        try {
                            if (r && r.status >= 200 && r.status < 400 && r.responseText && r.responseText.length > 1000) {
                                (0, eval)(r.responseText);
                                var got = vvPickHlsCtor();
                                if (got) {
                                    try { window.__vvHlsCtor = got; } catch (eS2) {}
                                    cb(true, got);
                                    return;
                                }
                                cb(false);
                            } else cb(false);
                        } catch (e) { cb(false); }
                    },
                    onerror: function () { cb(false); },
                    ontimeout: function () { cb(false); },
                    timeout: 15000
                });
                return;
            } catch (eG) {}
        }
        cb(false);
    }
    tryNext();
}

// 该不该续播、续到哪儿。
// 关键一条：上次已经看到结尾附近就不要再跳过去——跳过去会立刻 ended，1.6s 后播放器
// 自己关掉，用户看到的是「点开闪一下就没」，很容易被当成播放器坏了。
// 短片（<60s）按剩余 10%（至少 3s）判，长片固定留 15s。
function vvResumeTarget(d, duration) {
    var dur = (duration && isFinite(duration)) ? duration : 0;
    var maxT = dur ? Math.max(0, dur - 0.1) : 0;
    var t = (d && d.t > 5) ? (maxT ? Math.min(d.t, maxT) : d.t) : 0;
    if (t && dur) {
        var tail = dur < 60 ? Math.max(3, dur * 0.1) : 15;
        if (dur - t <= tail) t = 0;
    }
    return t;
}

// 起播该落在哪儿：续播位置与「跳过片头」取更靠后的那个。
// 以前是"先 seek 到续播位置、再看要不要跳片头"，一次打开连做两次 seek；
// 合成一个目标位后，起播阶段就能一次落位（直连用 #t=、hls 用 startLoad(t)）。
// duration 还没拿到时传 0，就用续播记录里存的那份时长（回来改判用）。
function vvStartTarget(d, duration, skipS) {
    // 直播不落位。直播窗口是滑动的，按「上次看到哪儿」或「跳过片头」落位，落点很可能已经
    // 滑出窗口：hls.js 会退到窗口里最早的可用分片重拉（一下子落后十几秒到几分钟），
    // 原生 HLS 干脆起不来。「跳过片头」对直播也没有意义——直播没有片头。
    // 判不出直播时（元数据还没到、master 清单的 details 还没下）照旧走下面的逻辑，
    // 那条路要靠 loadedmetadata 再纠正一次。
    if (vvIsLive()) return { t: 0, why: '' };
    var dur = (duration && isFinite(duration)) ? duration : ((d && d.d && isFinite(d.d)) ? d.d : 0);
    var maxT = dur ? Math.max(0, dur - 0.1) : 0;
    var t = vvResumeTarget(d, dur);
    var sk = (skipS && skipS > 2) ? (maxT ? Math.min(skipS, maxT) : skipS) : 0;
    if (sk && (!t || t < sk)) return { t: sk, why: 'skip' };
    return { t: t, why: t ? 'resume' : '' };
}

// 元数据还没到时的起点：能提前落位就不用"先下 0s 附近、再 seek 过去"，
// 这一次 seek 在真机上要 0.5~1.1 秒（见 README「续播起播耗时」）。
function vvEarlyStart() {
    var act = VV.active;
    if (!act || act._noEarly) return { t: 0, why: '' };
    return vvStartTarget(act.resumeInfo, act.resumeInfo && act.resumeInfo.d, act.skipS);
}

// 把起点写成媒体片段（mp4 直链）：浏览器第一个 Range 就从这里要数据。
// 已有片段（#t=40 / #xywh=…）时替换或续写，别拼出两个 #。
function vvWithStartFragment(url, t) {
    var s = Math.round(t * 100) / 100;
    var i = url.indexOf('#');
    var base = i < 0 ? url : url.slice(0, i);
    var frag = i < 0 ? '' : url.slice(i + 1);
    if (/(^|&)t=/.test(frag)) frag = frag.replace(/(^|&)t=[^&]*/, '$1t=' + s);
    else frag = frag ? frag + '&t=' + s : 't=' + s;
    return base + '#' + frag;
}

function vvBindVideo() {
    VID.addEventListener('loadedmetadata', function () {
        try {
            if (VV.active) { VV.active._netAt = Date.now(); VV.active._sawMeta = 1; }
            var d = VV.active && VV.active.resumeInfo;
            var dur = (VID.duration && isFinite(VID.duration)) ? VID.duration : 0;
            var target = vvStartTarget(d, dur, VV.active && VV.active.skipS);
            // 起播时已经落过位（直连的 #t=、hls 的 startLoad(t)）就基本不用再 seek；
            // 差 3 秒以上才纠正，避免每次打开都白多一次 seek
            if (target.t > 2 && Math.abs(VID.currentTime - target.t) > 3) {
                VID.currentTime = target.t;
                // HLS 续播时让 hls.js 直接从目标位置拉流，避免只 seek 不加载而卡住
                try { if (VV.active.hls) VV.active.hls.startLoad(target.t); } catch (eH) {}
                vvToast(target.why === 'skip' ? '已跳过片头' : ('已回到上次位置 ' + vvFmtTime(target.t)));
            }
            try { if (DUREL) DUREL.textContent = vvFmtTime(VID.duration); } catch (eD) {}
            try { VID.playbackRate = VV.active.speed || 1; } catch (eR) {}
            VID.play().catch(function () {});
        } catch (e) {}
    });
    VID.addEventListener('timeupdate', vvOnTime);
    // mp4/直链：progress 事件给出已下载字节与总字节 → 真实百分比 + 下载速度
    VID.addEventListener('progress', function (e) {
        try {
            if (!VV.active) return;
            var prevLoaded = VV.active._loaded || 0;
            if (e && e.lengthComputable && e.total > 0) {
                VV.active._total = e.total;
                VV.active._loaded = e.loaded;
                vvTrackSpeed(e.loaded);
            } else if (e && e.loaded > 0) {
                VV.active._loaded = e.loaded;
                vvTrackSpeed(e.loaded);
            }
            // 字节在涨 = 强证据：起播看门狗据此续命。
            // 直连 mp4 没有 hls 的分片事件，这个标记是它唯一的"还在下"信号。
            if ((VV.active._loaded || 0) > prevLoaded) VV.active._netAt = Date.now();
            vvUpdateLoadProgress();
        } catch (eP) {}
    });
    // 缓冲/下载中定时刷新进度（HLS 缓冲深度变化没有 progress 事件）
    VID.addEventListener('durationchange', function () { try { vvUpdateLoadProgress(); } catch (eD2) {} });
    VID.addEventListener('seeking', function () {
        if (!VV.active) return;
        VV.active._seekSince = Date.now();
        VV.active._seekFallback = 0;
        // 跳转期间放宽分片超时：慢 CDN 的首字节可能要 20s+，
        // 用 10s 会在中途 abort，跳转永远成功不了。
        vvHlsSetSeekMode(VV.active.hls, true);
        try { clearTimeout(VV.active._seekModeTimer); } catch (eS0) {}
        // 兜底：万一 playing 一直没触发，90s 后回到快速失败模式，避免长期挂在慢分片上
        VV.active._seekModeTimer = setTimeout(function () {
            VV.active._seekModeTimer = 0;
            vvHlsSetSeekMode(VV.active && VV.active.hls, false);
        }, 90000);
    });
    VID.addEventListener('seeked', function () {
        if (!VV.active) return;
        VV.active._seekSince = 0;
        VV.active._seekFallback = 0;
    });
    VID.addEventListener('pause', function () { vvUpdatePlayUI(); vvSaveNow(); });
    VID.addEventListener('play', function () { vvUpdatePlayUI(); });
    VID.addEventListener('playing', function () {
        if (VV.active && VV.active._waitStart) {
            VV.active._waitMs = (VV.active._waitMs || 0) + (Date.now() - VV.active._waitStart);
            VV.active._waitStart = 0;
        }
        // 已经有画面了：起播看门狗收工，错误卡片也收起
        if (VV.active) VV.active._sawFrame = true;
        // 封面让位给真实画面：淡出由 CSS 过渡做，别在这里叠一次动画
        vvHidePoster();
        vvDisarmStartWatchdog();
        vvHideErr();
        // 缓冲已经接上，恢复正常播放的短超时，让后续慢分片能触发降档
        try { clearTimeout(VV.active && VV.active._seekModeTimer); } catch (eS1) {}
        if (VV.active) VV.active._seekModeTimer = 0;
        vvHlsSetSeekMode(VV.active && VV.active.hls, false);
        if (VV.active) VV.active._buffering = false;
        vvHideLoading();
    });
    VID.addEventListener('canplay', function () {
        try {
            // 明确在缓冲中时不要被 canplay 提前收掉（canplay 在起播瞬间就会触发）
            if (VV.active && VV.active._buffering) return;
            vvHideLoading();
        } catch (e) {}
    });
    VID.addEventListener('waiting', function () {
        if (VV.active) {
            VV.active._waitCount = (VV.active._waitCount || 0) + 1;
            if (!VV.active._waitStart) VV.active._waitStart = Date.now();
            VV.active._buffering = true;
            vvShowLoading('缓冲中…');
        }
    });
    VID.addEventListener('ended', vvOnEnded);
    VID.addEventListener('error', function () {
        vvHideLoading();
        if (!VID) return;
        var act = VV.active;
        // 系统原生 HLS 失败时回退 hls.js（只尝试一次，避免来回切换）
        if (act && act.item && act.item.type === 'HLS' && act._nativeTried && !act.hls && !act._nativeFailed && vvHasMseHls()) {
            act._nativeFailed = true;
            vvToast('系统 HLS 播放失败，改用 hls.js', true);
            vvLoadMedia(act.item);
            return;
        }
        // #t= 起点被个别源判成打不开（不支持 Range、或反代把片段当路径）：
        // 还没出过画面时退回不带片段的地址重来一次。已经出过画面的不能这么重试——
        // 那会把用户直接丢回片头。
        if (act && act._srcFrag && !act._srcFragFailed && !act._sawMeta && act.item) {
            act._srcFragFailed = true;
            act._noEarly = true;
            vvLoadMedia(act.item);
            return;
        }
        if (VID.src && VID.src.indexOf('m3u8') < 0) {
            var code = VID.error && VID.error.code;
            var msg = (VID.error && VID.error.message) || '';
            // 用 _blobOnly 判断"这是页面自己的 MSE 句柄"，不能看 src 是不是 blob：
            // 我们自己的 hls.js 也是走 blob 的，按 src 判会把正常播放误报成"页面私有流"。
            if (act && act._blobOnly) {
                vvShowErr('这条是页面自己 MSE 会话的句柄（blob），只能留在原页面播放器里用，独立播放器拿不到数据。', '这个视频源播不了');
            } else if (code === 3 || (code === 4 && act && act.hls)) {
                // MSE 管线已经建起来却解码失败：这是"拿不到解码器"，不是地址问题。
                // 先说清原因，再自救一次（降到最低档 + 让别的页签让出解码器）。
                if (vvCodecRescue('media-error')) return;
                vvShowErr('解码失败：设备没有空闲的硬件解码器（同时打开的视频页签太多），或这个编码本机不支持。\n关掉几个视频页签后再点播放。', '解码器不够用');
            } else if (code === 4) {
                vvShowErr('地址打不开（可能已过期、需要 Referer/Cookie，或是防盗链限制）。可以点「外部播放器」再试，或用页面自带的播放器。', '这个视频源播不了');
            } else {
                vvToast('视频加载失败' + (msg ? '：' + msg.slice(0, 40) : '，可能需要防盗链或已失效'), true);
            }
        }
    });
    // 只挂一次：这段在每次 openPlayer 都会执行（ROOT 每次关闭都会被回收），
    // 不加保护就会每开一次播放器多一个 document 级监听，久用之后回调越堆越多。
    if (!VV._visBound) {
        VV._visBound = true;
        document.addEventListener('visibilitychange', function () {
            if (document.hidden) {
                vvFlushLazy();
                vvSaveNow();
            }
        });
    }
}

// 直播判定：不能只看 duration。hls.js 对直播给出的 duration 是"当前窗口长度"（十几秒到几分钟），
// 是有限值，按 isFinite 判会当点播；真正可靠的是它解析出的 level details.live。
// 原生 HLS（Android WebView 常见）没有 details，只能靠 duration === Infinity 兜底。
function vvIsLive() {
    try {
        if (!VID) return false;
        var inst = VV.active && VV.active.hls;
        if (inst && inst.levels && inst.levels.length) {
            var anyKnown = false;
            for (var i = 0; i < inst.levels.length; i++) {
                var dt = inst.levels[i] && inst.levels[i].details;
                if (dt && typeof dt.live === 'boolean') {
                    anyKnown = true;
                    if (dt.live) return true;
                }
            }
            if (anyKnown) return false;
        }
        return VID.duration === Infinity;
    } catch (e) {
        return false;
    }
}

function vvOnTime() {
    if (!VV.active) return;
    try {
        var cur = VID.currentTime;
        var dur = VID.duration || 0;
        // 直播：没有总长概念，进度条按比例算会一直是 0% 或 100% 乱跳，
        // 直接把进度条整条点亮 + 时长位写「直播」，并且禁掉拖动/横滑快进（见 31-player-x.js）。
        var live = vvIsLive();
        // 文案按秒变化，缓存后同秒内的重复 timeupdate 不再重建文本节点
        vvSetCurTime(cur);
        if (live) {
            // 仍要每次校正：hls.js 拿到直播窗口后会把 duration 从 Infinity 变成有限值，
            // 那次 durationchange 会带着 loadedmetadata 再写一遍时长位，只写一次会被覆盖回去。
            // 但只在文案真的不同时才动 DOM，元素引用也不再每轮查一次。
            try { if (DUREL && DUREL.textContent !== '直播') DUREL.textContent = '直播'; } catch (eDL) {}
            if (VV.active._durTxt !== '直播') {
                VV.active._durTxt = '直播';
                // 直播没有"下一集"，把连播按钮收起来（页面里常能嗅到一堆频道链接，会被误判成剧集）
                try {
                    var nb = document.getElementById('vv-next-btn');
                    if (nb) nb.style.display = 'none';
                } catch (eNB1) {}
            }
            vvSetBarPct(CSCUR, 'width', 100);
            vvSetBarPct(CSPROGDOT, 'left', 100);
            vvSetBarPct(CSBUF, 'width', 100);
        } else if (dur > 0 && CSCUR && !(typeof vvG === 'object' && vvG && vvG.progDrag)) {
            var pct = Math.min(100, (cur / dur) * 100);
            vvSetBarPct(CSCUR, 'width', pct);
            vvSetBarPct(CSPROGDOT, 'left', pct);
        }
        try {
            if (VID.buffered && VID.buffered.length > 0 && dur > 0 && !live) {
                var bEnd = VID.buffered.end(VID.buffered.length - 1);
                vvSetBarPct(CSBUF, 'width', Math.min(100, (bEnd / dur) * 100));
            }
        } catch (eB) {}
        var now = Date.now();
        if (VV.active._lastT !== cur) {
            VV.active._lastT = cur;
            VV.active._lastAdv = now;
            // 记录最近一个已经正常播放的位置，seek 失败时回到这里而不是粗暴地回到 0
            if (VID.readyState >= 2 && !VID.seeking) {
                VV.active._lastGoodT = cur;
                // 时间在走 = 已经有画面，起播看门狗可以收工
                if (!VV.active._sawFrame) {
                    VV.active._sawFrame = true;
                    vvDisarmStartWatchdog();
                    vvHideErr();
                }
            }
        }
        if (now - VV.active.lastSave > 10000 && (VID.paused === false)) {
            vvSaveNow();
        }
        // 断流恢复/续播跳转后，只要画面已经能正常推进，就收起"缓冲中"提示。
        // 判定用 readyState >= 3（HAVE_FUTURE_DATA）：只有 >= 2 时数据可能马上又断，
        // 会导致加载提示一闪一闪。
        // 如果明确处于 buffering 状态（waiting 触发），至少要撑过 1.5s，
        // 否则真实播放流里紧随其后的 playing/seeked 会把提示秒关掉，看不到进度。
        if (LOADING && LOADING.classList.contains('on')) {
            var buffering = !!(VV.active && VV.active._buffering);
            if (buffering) {
                var waited = VV.active._waitStart ? (now - VV.active._waitStart) : 0;
                // 兜底：waiting 之后数据其实已经就绪（部分设备不发 playing）→ 视为已恢复
                if (waited > 1500 && VID.readyState >= 3 && !VID.seeking) {
                    VV.active._buffering = false;
                    buffering = false;
                }
            }
            if (!buffering && VID.readyState >= 3 && !VID.seeking) vvHideLoading();
        }
        if (VV.active.skipE > 2 && dur > 0 && cur >= dur - VV.active.skipE && !VID.ended) {
            vvOnEnded();
        }
    } catch (e) {}
}

function vvSaveNow() {
    if (!VV.active || !VID) return;
    try {
        var t = VID.currentTime;
        var d = VID.duration || 0;
        if (!t || t < 4) return;
        // 已经播完的不记位置：ended 时 vvOnEnded 把记录清零了，但紧接着的 pause/close
        // 又会把结尾位置写回去，下次打开就变成「跳结尾 → 立刻结束 → 自己关掉」。
        try { if (VID.ended) return; } catch (eE) {}
        // 直播没有可续播的位置，记下来只会让下次进同一频道时莫名其妙跳到某处
        if (!isFinite(d) || vvIsLive()) return;
        var m = vvGetProgressMap();
        m[VV.active.key] = { t: t, d: d, s: VV.active.skipS, e: VV.active.skipE, u: Date.now() };
        vvSaveProgressMap(m);
        VV.active.lastSave = Date.now();
    } catch (e) {}
}

function vvUpdatePlayUI() {
    var paused = true;
    try { paused = VID.paused; } catch (e) {}
    try {
        var label = paused ? '播放' : '暂停';
        CSPLAY.innerHTML = vvIcon(paused ? 'play' : 'pause', 22);
        CBTN.innerHTML = vvIcon(paused ? 'play' : 'pause', 30);
        CSPLAY.setAttribute('aria-label', label);
        CBTN.setAttribute('aria-label', label);
        // 播放三角在圆里视觉上偏右，暂停双竖条则不需要偏移
        if (paused) CBTN.classList.remove('pause'); else CBTN.classList.add('pause');
    } catch (e2) {}
}

function vvTogglePlay() {
    try {
        if (VID.paused) VID.play().catch(function () {}); else VID.pause();
    } catch (e) {}
    vvShowCS();
}

function vvShowCS() {
    try {
        // 小窗里控制栏整组隐藏，别再给它挂自动收起计时
        if (VV._mini) return;
        ROOT.classList.add('cs-on');
        clearTimeout(ROOT._csTimer);
        ROOT._csTimer = 0;
        // 底部菜单 / 选集浮层开着时不启动自动收起：用户正在菜单里挑选项，
        // 3 秒后把顶/底栏抽走会让人以为"菜单自己没了"，还得再点一次才回来。
        var sht = document.getElementById('vv-sheet');
        if (sht && sht.classList.contains('open')) return;
        if (ROOT.classList.contains('ep-open')) return;
        ROOT._csTimer = setTimeout(function () {
            // 播放器可能已经关闭（ROOT / VID 被置空），延迟回调不能再碰它们
            try { if (ROOT && VID && !VID.paused) ROOT.classList.remove('cs-on'); } catch (e) {}
        }, VV.cfg.autoHide);
    } catch (e) {}
}

function vvHideCS() {
    try { ROOT.classList.remove('cs-on'); } catch (e) {}
}

function closePlayer() {
    // 每一步独立 try：任何一步抛错都不能影响后面的清理，
    // 否则页面会被"冻住"（overflow:hidden + 全屏播放器层），看起来像整个浏览器坏了。
    // 播放器退场也要作废「下一集」的异步结果与原地换集的重扫定时器：
    // 它们晚回来会对着已经关掉的播放器再 openPlayer 一次（界面自己弹回来）。
    try { VV._nextRun = (VV._nextRun || 0) + 1; } catch (eNR) {}
    try { if (typeof vvEpGoAbort === 'function') vvEpGoAbort(); } catch (eGA) {}
    try { vvFlushLazy(); } catch (e1) {}
    try { vvSaveNow(); } catch (e2) {}
    try { vvStopWatchdog(); } catch (e3) {}
    try { vvStopPlayerTop(); } catch (e4) {}
    try { vvLeaseStop(); } catch (e5) {}
    try { vvKillMedia(); } catch (e6) {}
    // 兜底：任何分支漏掉 destroy 的实例，在这里统一收掉（含 Worker 与 SourceBuffer）
    try { vvKillAllHls(); } catch (e6b) {}
    try { if (vvG.progDrag) { vvG.progDrag = false; vvG.mode = 'none'; vvG.gtgt = null; } } catch (eG) {}
    VV.playerActive = false;
    VV.active = null;
    // 原地换集留下的"当前集"必须随播放器一起清掉：下次从页面重新打开播放器时，
    // 高亮该由页面自己决定，不能还指着上一轮换到的那一集
    VV._curEp = null;
    // 小窗状态跟着播放器一起退场，否则下次开播放器还带着 .mini 的残留尺寸
    VV._mini = false;
    MINIDRAG = null;
    // 选集浮层是挂在 <html> 上的独立层，播放器退场时别把它落单留在页面上
    try { if (VV._epOpen) vvEpisodesClose(); } catch (eEp) {}
    // 播放器退场后，若「网页铺满」仍开着就把网页那层恢复回来
    try { vvPageFsSync(); } catch (ePF) {}
    try { vvSetPageFreeze(false); } catch (ef) {}
    // 如果页面视频在进播放器前被"后台休眠"摘过 src，这里必须装回去，
    // 否则退出播放器后它就是个没有地址的空壳，只能靠关页签恢复。
    try { if (typeof vvThawMedia === 'function') vvThawMedia(); } catch (et) {}
    // 预载守卫必须在恢复页面媒体之前收工，否则刚还回去的 preload 又被按住
    try { vvStopPreloadGuard(); } catch (epg) {}
    try { vvRestorePagePreload(); } catch (epr) {}
    try { if (typeof vvApRestorePreload === 'function') vvApRestorePreload(true); } catch (epr0) {}
    try { vvResumePageMedia(); } catch (er) {}
    try {
        if (document.fullscreenElement) document.exitFullscreen();
    } catch (ex) {}
    var deadVideo = VID;
    var deadRoot = ROOT;
    // 注意顺序：这里【不能】先把 ROOT 摘掉。
    // Android WebView 的 media 进程只有在 video 仍挂在文档里、并且走完一次
    // 「无资源」的 load() 之后，才会真正 release MediaCodec。先摘 DOM 再 load()
    // 在真机上基本是空操作，解码器会一直占着，直到整页销毁（关页签）为止。
    try { if (deadRoot) deadRoot.style.display = 'none'; } catch (eHide) {}
    setTimeout(function () {
        try { vvHardReleaseVideo(deadVideo); } catch (eR1) {}
        try { if (deadRoot && deadRoot.parentNode) deadRoot.parentNode.removeChild(deadRoot); } catch (eR2) {}
    }, 80);
    // 二次巡检：hls destroy 内部的 transmuxer 清理排在微任务之后，个别机型上
    // 元素摘除的回收也是延迟的。这里再兜一次，池里还有实例就说明有分支漏了 destroy。
    setTimeout(function () {
        // 期间用户可能已经重新打开了播放器，此时池里装的是新实例，不能连坐杀掉
        if (!VV.playerActive) {
            try { if ((VV._hlsPool || []).length) vvKillAllHls(); } catch (eR3) {}
        }
        try { vvHardReleaseVideo(deadVideo); } catch (eR4) {}
        // 留一份关闭后 0.9s 的快照，真机上点「资源释放自检」就能看到它
        try {
            VV._lastAudit = {
                ts: Date.now(),
                pool: (VV._hlsPool || []).length,
                videos: document.querySelectorAll('video').length,
                root: !!document.getElementById('vv-player-root')
            };
        } catch (eR5) {}
        try { deadVideo = null; deadRoot = null; } catch (eR6) {}
    }, 900);
    // 关播放器时把自动收起计时也清掉：ROOT 马上要置空，留着它只会在 4.5s 后抛空指针
    try { if (ROOT && ROOT._csTimer) { clearTimeout(ROOT._csTimer); ROOT._csTimer = 0; } } catch (eCs) {}
    ROOT = null; VID = null; BRIGHT = null; TOPBAR = null; BOTBAR = null; CBTN = null;
    MINIBAR = null;
    CSPLAY = null; CSTIME = null; CSPROG = null; CSBUF = null; CSCUR = null; CSPROGDOT = null;
    LOCKMARK = null; SEEKTIP = null; GESTIP = null; LOADING = null; LOADBAR = null; LOADFILL = null;
    ERRBOX = null; DUREL = null; LAST_CUR_TXT = '';
    vvStopLoadTick();
    if (VV.items.length) vvToggleBadge(true);
}

function vvToggleLock() {
    if (!VV.active) return;
    VV.active.locked = !VV.active.locked;
    var on = VV.active.locked;
    ROOT.classList.toggle('locked', on);
    // 两处锁图标必须来自同一个状态源：以前底栏 🔒 与浮动 🔓 各写各的，语义还相反
    LOCKMARK.innerHTML = vvIcon(on ? 'unlock' : 'lock', 18);
    LOCKMARK.setAttribute('aria-label', on ? '解锁' : '锁定');
    var lb = document.getElementById('vv-lock-btn');
    if (lb) {
        lb.innerHTML = vvIcon(on ? 'lock' : 'unlock', 20);
        lb.setAttribute('aria-pressed', on ? 'true' : 'false');
        lb.setAttribute('aria-label', on ? '已锁定' : '锁定');
    }
    vvToast(on ? '已锁定，点右上方图标解锁' : '已解锁');
}

// 系统画中画在 Via 这类 WebView 里根本不提供：pictureInPictureEnabled 为 false，
// 硬调 requestPictureInPicture() 只会拿到 NotSupportedError。按钮不能只弹一句
// 「小窗启动失败」就完事，所以不可用/被拒时降级成页内悬浮小窗。
function vvTryPip() {
    if (VV._mini) { vvMiniWindow(false); return; }
    try {
        if (VID && VID.requestPictureInPicture && document.pictureInPictureEnabled !== false) {
            VID.requestPictureInPicture().then(function () {
                if (ROOT) ROOT.style.display = 'none';
                vvSetPageFreeze(false);
            }).catch(function (er) {
                vvMiniWindow(true, (er && er.name) || 'reject');
            });
            return;
        }
    } catch (e) {}
    vvMiniWindow(true, 'unsupported');
}

// 页内小窗：不换源、不重建 video，只把播放器这层缩成一枚可拖动的 fixed 窗口。
// 控制栏整组隐藏（240px 宽塞不下），页面解除冻结，视频继续播。
function vvMiniWindow(on, reason) {
    if (!ROOT || !VV.playerActive) return false;
    try {
        if (on) {
            if (VV._mini) return true;
            try { if (document.pictureInPictureElement) document.exitPictureInPicture(); } catch (eP) {}
            VV._mini = true;
            ROOT.style.display = '';
            ROOT.classList.add('mini');
            ROOT.classList.remove('cs-on', 'locked');
            try { vvHideSheet(); } catch (eH) {}
            try { if (ROOT._csTimer) { clearTimeout(ROOT._csTimer); ROOT._csTimer = 0; } } catch (eT) {}
            vvSetPageFreeze(false);
            var w = Math.max(150, Math.min(240, Math.round(window.innerWidth * 0.46)));
            var h = Math.round(w * 9 / 16);
            ROOT.style.width = w + 'px';
            ROOT.style.height = h + 'px';
            ROOT.style.left = Math.max(8, window.innerWidth - w - 12) + 'px';
            ROOT.style.top = Math.max(8, window.innerHeight - h - 24) + 'px';
            vvBringToFront(ROOT);
            vvToast(reason && reason !== 'direct'
                ? '系统小窗不可用，已切到页内小窗（可拖动）'
                : '已切到页内小窗，拖动可移动位置', true);
        } else {
            if (!VV._mini) return true;
            VV._mini = false;
            MINIDRAG = null;
            ROOT.classList.remove('mini');
            ROOT.style.left = ''; ROOT.style.top = '';
            ROOT.style.width = ''; ROOT.style.height = '';
            ROOT.style.display = '';
            vvSetPageFreeze(true);
            vvBringToFront(ROOT);
            vvShowCS();
        }
        return true;
    } catch (e) { return false; }
}

// 小窗拖动：全屏那套手势在 vvGesStart/Move/End 里遇到 VV._mini 会让位，
// 这里单独处理；没移动的轻点直接还原全屏。
function vvMiniDragStart(e) {
    if (!VV._mini || !ROOT) return;
    if (e.target && e.target.closest && e.target.closest('.vv-mini-btn')) return;
    var t = e.touches && e.touches[0];
    if (!t) return;
    MINIDRAG = {
        x: t.clientX, y: t.clientY,
        l: parseFloat(ROOT.style.left) || 0,
        t: parseFloat(ROOT.style.top) || 0,
        moved: false
    };
    try { e.preventDefault(); } catch (eP) {}
}
function vvMiniDragMove(e) {
    if (!MINIDRAG || !ROOT) return;
    var t = e.touches && e.touches[0];
    if (!t) return;
    var dx = t.clientX - MINIDRAG.x, dy = t.clientY - MINIDRAG.y;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) MINIDRAG.moved = true;
    var w = ROOT.offsetWidth || 200, h = ROOT.offsetHeight || 120;
    ROOT.style.left = Math.max(0, Math.min(window.innerWidth - w, MINIDRAG.l + dx)) + 'px';
    ROOT.style.top = Math.max(0, Math.min(window.innerHeight - h, MINIDRAG.t + dy)) + 'px';
    try { e.preventDefault(); } catch (eP) {}
}
function vvMiniDragEnd(e) {
    if (!MINIDRAG) return;
    var moved = MINIDRAG.moved;
    MINIDRAG = null;
    if (!moved) vvMiniWindow(false);
}

function vvTryFs() {
    // 两枚全屏按钮互斥：点系统沉浸全屏时静默关掉「网页铺满」。
    // 不这么做的话 fullscreenchange 也会让位，但按钮高亮会慢一拍才跳变。
    try { if (VV._pageFs && VV._pageFs.on) vvPageFsSet(false, true); } catch (ePF) {}
    try {
        if (document.fullscreenElement) document.exitFullscreen();
        else ROOT.requestFullscreen().then(function () {
            try {
                if (screen.orientation && screen.orientation.lock) {
                    screen.orientation.lock('landscape').catch(function () {});
                }
            } catch (e2) {}
        }).catch(function () { vvToast('全屏不可用'); });
    } catch (e) {
        vvToast('全屏不可用');
    }
}
