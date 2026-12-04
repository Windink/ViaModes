function vvHlsNudge(inst) {
    try {
        if (!VV.active) return;
        var now = Date.now();
        // 有分片正在加载时绝对不要 startLoad：那会中断当前请求。
        // 冷门 CDN 的分片首字节可能要 30s+，反复打断会让 seek 永远失败。
        if (inst && VV.active._fragLoadingSince && now - VV.active._fragLoadingSince < 45000) return;
        // 清单还没下来时同理：startLoad 会把在飞的清单请求打断，弱网下等于从头再要一次
        if (inst && VV.active._manifLoadingSince && now - VV.active._manifLoadingSince < 30000) return;
        // 同一个卡顿不要频繁 startLoad，否则会反复中断分片请求
        if (VV.active._lastNudge && now - VV.active._lastNudge < 15000) return;
        VV.active._lastNudge = now;
        if (inst) {
            var t = VID.currentTime || 0;
            inst.startLoad(t);
        } else if (VID) {
            VID.play().catch(function () {
                try { VID.currentTime = VID.currentTime + 0.1; VID.play().catch(function () {}); } catch (e) {}
            });
        }
    } catch (e) {}
}

// 统一的跳转入口：夹紧到可 seek 范围；服务器不支持 Range 时给出明确提示
function vvSeekTo(t, silent) {
    try {
        if (!VID) return;
        var d = VID.duration || 0;
        // 直播 duration 是 Infinity：不能拿它当上界（pct*dur 会算出 Infinity），
        // 交给下面的 seekable 窗口来夹紧，只能在自己的缓冲窗口内回看。
        if (!isFinite(d)) d = 0;
        if (d > 0) t = Math.max(0, Math.min(d - 0.05, t));
        var sk = VID.seekable;
        if (sk && sk.length) {
            var lo = sk.start(0);
            var hi = sk.end(sk.length - 1);
            if (hi - lo < 0.5 && d > 2 && VID.readyState >= 2) {
                if (!silent) vvToast('该视频不支持跳转（服务器未开启 Range）', true);
                // 把进度条恢复到真实位置，避免停在拖动预览处
                try {
                    var cur = VID.currentTime || 0;
                    vvSetCurTime(cur);
                    if (d > 0 && CSCUR) {
                        var pct = Math.min(100, (cur / d) * 100);
                        vvSetBarPct(CSCUR, 'width', pct);
                        vvSetBarPct(CSPROGDOT, 'left', pct);
                    }
                } catch (eU) {}
                return;
            }
            // 只有拿到有效范围时才夹紧；HLS 刚加载时 seekable 可能还是 [0,0]
            if (hi - lo >= 0.5) {
                if (t < lo) t = lo;
                if (t > hi - 0.05) t = Math.max(lo, hi - 0.05);
            }
        }
        VID.currentTime = t;
    } catch (e) {}
}

function vvStartWatchdog() {
    vvStopWatchdog();
    if (!VV.active) return;
    VV.active._lastAdv = Date.now();
    VV.active._lastT = -1;
    VV._wdt = setInterval(function () {
        try {
            if (!VV.playerActive || !VID || !VV.active) return;
            // 暂停状态也要处理 seek：用户经常先暂停、拖到未缓冲位置，再点播放
            if (VID.paused && !VID.seeking) { VV.active._lastAdv = Date.now(); VV.active._seekSince = 0; return; }
            if (vvG.progDrag) { VV.active._lastAdv = Date.now(); VV.active._seekSince = Date.now(); return; }
            // 续播/跳转后分片一直加载不出来时，seek 会永久卡住；这里做超时重试和兜底。
            // 但分片正在加载时只能等：中断请求会让慢 CDN 反复从头开始。
            if (VID.seeking) {
                if (!VV.active._seekSince) VV.active._seekSince = Date.now();
                var fragBusy = VV.active._fragLoadingSince && Date.now() - VV.active._fragLoadingSince < 45000;
                if (!fragBusy && Date.now() - VV.active._seekSince > 45000) {
                    VV.active._seekSince = Date.now();
                    if (!VV.active._seekFallback) {
                        VV.active._seekFallback = 1;
                        vvToast('跳转位置加载超时，正在重试…');
                        vvHlsNudge(VV.active.hls);
                    } else {
                        VV.active._seekFallback = 0;
                        var back = VV.active._lastGoodT || 0;
                        vvToast(back > 3 ? '该位置暂时无法加载，已回到 ' + vvFmtTime(back) : '该位置暂时无法加载，已从头播放', true);
                        try { if (VV.active.hls) VV.active.hls.startLoad(back); } catch (eH0) {}
                        try { VID.currentTime = back; } catch (eH1) {}
                    }
                }
                VV.active._lastAdv = Date.now();
                return;
            }
            VV.active._seekSince = 0;
            VV.active._seekFallback = 0;
            if (VID.readyState >= 3) { VV.active._lastAdv = Date.now(); return; }
            if (Date.now() - VV.active._lastAdv > 20000) {
                VV.active._lastAdv = Date.now();
                // 分片还在正常加载（只是慢）就不要提示“卡住”并打断它
                var fragBusy2 = VV.active._fragLoadingSince && Date.now() - VV.active._fragLoadingSince < 45000;
                if (fragBusy2) return;
                // 直连 mp4 没有分片事件，用同一套"字节在涨"的证据：
                // 慢速下载时 readyState 会在 2 停留很久，那不是卡住，是还没下够。
                if (vvNetFlow(VV.active, Date.now()) >= 2) return;
                VV.active._lastT = -1;
                vvToast('播放卡住，自动恢复中…');
                vvHlsNudge(VV.active.hls);
            }
        } catch (e) {}
    }, 2000);
}

function vvStopWatchdog() {
    try {
        if (VV._wdt) { clearInterval(VV._wdt); VV._wdt = null; }
    } catch (e) {}
}

function vvApplyBrightness(pct) {
    try {
        pct = Math.max(0, Math.min(1, pct));
        if (BRIGHT) BRIGHT.style.opacity = String(Math.max(0, (1 - pct) * 0.92));
        if (VV.active) VV.active.bright = pct;
        // 手势每帧都会调用，只更新画面，停手 500ms 后再写存储
        vvSetLazy('bright', pct);
    } catch (e) {}
}

function vvApplyVolume(pct) {
    try {
        pct = Math.max(0, Math.min(1, pct));
        // 手势调音量一律视为"取消静音"：不然上一轮为省解码器做的临时静音
        // 会把用户这一下抬手吞掉，看起来像"滑了没反应"。
        try { VID.muted = false; } catch (eM) {}
        try { VV._userMuted = false; } catch (eUM) {}
        VID.volume = pct;
        if (VV.active) VV.active.vol = pct;
        // vol 只持久化非零值，0 单独记成静音开关。
        // 只存 vol 的话，一次滑到底就会让"之后每一次打开都是静音"，
        // 而界面上没有任何按钮能看出音量是 0——用户只会说"播着没声音"。
        if (pct > 0.01) {
            vvSetLazy('vol', pct);
            vvSetLazy('mute', 0);
            VV._userMuted = false;
        } else {
            vvSetLazy('mute', 1);
            VV._userMuted = true;
        }
    } catch (e) {}
}

// 通用提示：屏幕上居中的胶囊（双击快进、横滑 seek 用这个）
function vvShowSeek(text) {
    try {
        if (!SEEKTIP) return;
        SEEKTIP.classList.remove('scrub');
        SEEKTIP.style.left = '';
        SEEKTIP.innerHTML = vvEscape(text);
        SEEKTIP.classList.add('on');
    } catch (e) {}
}

// 拖动进度条时的气泡：吸附在拇指正上方而不是画面中央，这样视线不用离开进度条
function vvShowSeekAt(text, pct) {
    try {
        if (!SEEKTIP || !ROOT || !CSPROG) return;
        var rr = ROOT.getBoundingClientRect();
        var pr = CSPROG.getBoundingClientRect();
        var cx = (pr.left - rr.left) + Math.max(0, Math.min(1, pct)) * pr.width;
        // 夹紧到距边 46px：气泡比拇指宽，贴边时会溢出到屏幕外
        cx = Math.max(46, Math.min(Math.max(46, rr.width - 46), cx));
        SEEKTIP.innerHTML = vvEscape(text);
        SEEKTIP.style.left = cx + 'px';
        SEEKTIP.classList.add('scrub', 'on');
    } catch (e) {}
}

function vvHideSeek() {
    try {
        if (!SEEKTIP) return;
        SEEKTIP.classList.remove('on', 'scrub');
        SEEKTIP.style.left = '';
    } catch (e) {}
}

function vvShowGes(text) {
    try {
        GESTIP.innerHTML = vvEscape(text);
        GESTIP.classList.add('on');
    } catch (e) {}
}

function vvHideGes() {
    try { GESTIP.classList.remove('on'); } catch (e) {}
}

function vvInCtrlZone(el) {
    try {
        var t = el;
        while (t && t !== ROOT) {
            if (t.classList && (t.classList.contains('vv-cs-top') || t.classList.contains('vv-cs-bottom') || t.classList.contains('vv-sheet') || t.classList.contains('vv-lockmark') || t.classList.contains('vv-center-play'))) return true;
            t = t.parentNode;
        }
    } catch (e) {}
    return false;
}

var vvG = { mode: 'none', pass: false, sx: 0, sy: 0, t0: 0, startT: 0, startB: 1, startV: 1, longTimer: null, boost: false, tapT: 0, singleTimer: null, moved: false, progDrag: false, progT: null, gtgt: null };

var vvLastTouch = 0;

// 桌面/鼠标场景：触摸后浏览器可能补发鼠标事件，短时间内忽略，避免双触发
function vvIsMouseLike(e) {
    try {
        if (e && e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents) return false;
        return Date.now() - vvLastTouch > 800;
    } catch (e2) { return true; }
}

// 手指在播放器上时暂停“置顶检测”，避免 DOM 重排打断拖动进度条/横滑 seek
function vvMarkTouch(on) {
    try {
        clearTimeout(VV._touchTimer);
        VV._touchDown = !!on;
        if (on) VV._touchTimer = setTimeout(function () { VV._touchDown = false; }, 60000);
    } catch (e) {}
}

function vvBindGestures() {
    ROOT.addEventListener('touchstart', function () { vvLastTouch = Date.now(); vvMarkTouch(true); }, true);
    ROOT.addEventListener('touchend', function () { vvMarkTouch(false); }, true);
    ROOT.addEventListener('touchcancel', function () { vvMarkTouch(false); }, true);
    ROOT.addEventListener('touchstart', vvGesStart, { passive: false });
    ROOT.addEventListener('touchmove', vvGesMove, { passive: false });
    ROOT.addEventListener('touchend', vvGesEnd, { passive: false });
    ROOT.addEventListener('touchcancel', vvGesCancel, { passive: false });
    // 鼠标移动显示控制栏（桌面浏览器 / 接鼠标的平板）
    ROOT.addEventListener('mousemove', function (e) {
        if (!VV.active || !vvIsMouseLike(e)) return;
        var now = Date.now();
        if (VV._lastMouseCS && now - VV._lastMouseCS < 150) return;
        VV._lastMouseCS = now;
        vvShowCS();
    }, { passive: true });
    ROOT.addEventListener('mousedown', function (e) {
        if (!VV.active || !vvIsMouseLike(e)) return;
        vvShowCS();
    });
    // 鼠标单击画面切换播放/暂停；控制栏上的按钮各自处理
    ROOT.addEventListener('click', function (e) {
        if (!VV.active || !vvIsMouseLike(e)) return;
        if (vvInCtrlZone(e.target)) return;
        // 同触屏：菜单开着时点画面先收菜单，而不是把视频暂停掉
        var s = vvGetSheet();
        if (s && s.classList.contains('open')) { vvHideSheet(); return; }
        vvTogglePlay();
    });
    ROOT.addEventListener('contextmenu', function (e) { e.preventDefault(); });
}

function vvGesStart(e) {
    // 页内小窗里交给 vvMiniDrag*：全屏的亮度/音量/seek 手势在 240px 宽下只会误触
    if (VV._mini) { vvG.pass = false; return; }
    if (!VV.active) return;
    try {
        if (vvInCtrlZone(e.target)) { vvG.pass = true; return; }
        vvG.pass = false;
        var t = e.touches[0];
        vvG.sx = t.clientX;
        vvG.sy = t.clientY;
        vvG.t0 = Date.now();
        vvG.mode = 'none';
        vvG.moved = false;
        // 记住按下瞬间控制栏是显示还是隐藏，供 vvInvokeSingle 判断该显示还是该隐藏
        vvG.csOn0 = !!(ROOT && ROOT.classList.contains('cs-on'));
        try {
            vvG.startT = VID.currentTime || 0;
            vvG.startV = VID.volume || 1;
        } catch (ev) {}
        vvG.startB = vvGet('bright', 1);
        clearTimeout(vvG.longTimer);
        vvG.longTimer = setTimeout(function () {
            if (vvG.t0 && !vvG.moved && VV.playerActive && !VV.active.locked && VID && !VID.paused) {
                vvG.boost = true;
                try {
                    var bx = Math.min(4, (VV.active.speed || 1) * 2);
                    VID.playbackRate = bx;
                    vvShowGes('▶▶ ' + bx + 'x 倍速中，松手恢复');
                } catch (e2) {}
            }
        }, 520);
    } catch (e3) {
        vvG.pass = true;
    }
}

function vvGesMove(e) {
    if (VV._mini) { vvG.pass = false; return; }
    if (!VV.active || vvG.pass) return;
    try {
        var t = e.touches[0];
        var dx = t.clientX - vvG.sx;
        var dy = t.clientY - vvG.sy;
        if (vvG.mode === 'none' && Math.sqrt(dx * dx + dy * dy) > 16) {
            vvG.moved = true;
            clearTimeout(vvG.longTimer);
            if (Math.abs(dx) > Math.abs(dy)) vvG.mode = 'h';
            else if (t.clientX < window.innerWidth / 2) vvG.mode = 'bright';
            else vvG.mode = 'vol';
        }
        if (vvG.mode === 'h') {
            e.preventDefault();
            var dur = VID.duration || 0;
            // 直播没有总长，横向滑动快进的 delta 会按窗口长度算，直接忽略
            if (dur > 0 && isFinite(dur) && !vvIsLive()) {
                var delta = (dx / window.innerWidth) * dur * 0.75;
                var tgt = Math.max(0, Math.min(dur - 0.3, vvG.startT + delta));
                vvG.gtgt = tgt;
                var sign = delta >= 0 ? '+' : '−';
                vvShowSeek(sign + vvFmtTime(Math.abs(delta)) + '  →  ' + vvFmtTime(tgt));
                try {
                    CSCUR.style.width = (tgt / dur * 100) + '%';
                    CSPROGDOT.style.left = (tgt / dur * 100) + '%';
                } catch (eP) {}
            }
        } else if (vvG.mode === 'bright') {
            e.preventDefault();
            var pct = Math.max(0.08, Math.min(1, vvG.startB - dy / (window.innerHeight * 0.75)));
            vvApplyBrightness(pct);
            vvShowGes('☀ 亮度 ' + Math.round(pct * 100) + '%');
        } else if (vvG.mode === 'vol') {
            e.preventDefault();
            var vp = Math.max(0, Math.min(1, vvG.startV - dy / (window.innerHeight * 0.65)));
            vvApplyVolume(vp);
            vvShowGes((vp === 0 ? '🔇' : '🔊') + ' 音量 ' + Math.round(vp * 100) + '%');
        }
    } catch (em) {}
}

function vvGesEnd(e) {
    if (VV._mini) { vvG.pass = false; return; }
    if (!VV.active || vvG.pass) { vvG.pass = false; return; }
    try {
        clearTimeout(vvG.longTimer);
        if (vvG.boost) {
            vvG.boost = false;
            try { VID.playbackRate = VV.active.speed || 1; } catch (eB) {}
            vvHideGes();
        }
        if (vvG.mode === 'h') {
            e.preventDefault();
            vvHideSeek();
            if (typeof vvG.gtgt === 'number' && VID.duration) vvSeekTo(vvG.gtgt);
        } else if (vvG.mode === 'bright' || vvG.mode === 'vol') {
            e.preventDefault();
            vvHideGes();
        } else {
            var quick = Date.now() - vvG.t0 < 300 && !vvG.moved;
            if (quick) {
                // 菜单开着时单击立即可关，不走 300ms 双击判定：
                // 等那 300ms 才收菜单，手感就是"点了没反应"。
                // 菜单浮在画面上，这时双击快进也没有意义。
                var sOpen = vvGetSheet();
                if (sOpen && sOpen.classList.contains('open')) {
                    vvHideSheet();
                } else if (Date.now() - vvG.tapT < 300) {
                    clearTimeout(vvG.singleTimer);
                    vvG.tapT = 0;
                    vvInvokeDouble(e);
                } else {
                    vvG.tapT = Date.now();
                    vvG.singleTimer = setTimeout(function () { vvInvokeSingle(); }, 300);
                }
            }
        }
        vvG.mode = 'none';
        vvG.gtgt = null;
        vvShowCS();
    } catch (e4) {}
}

// 触摸被系统/广告重排打断时，尽量把已经预览到的跳转目标提交，避免“拖了但没跳”
function vvGesCancel(e) {
    try {
        clearTimeout(vvG.longTimer);
        if (vvG.boost) {
            vvG.boost = false;
            try { VID.playbackRate = VV.active.speed || 1; } catch (eB) {}
        }
        if (vvG.mode === 'h' && typeof vvG.gtgt === 'number' && VID.duration) vvSeekTo(vvG.gtgt);
        vvG.mode = 'none';
        vvG.gtgt = null;
        vvG.progDrag = false;
        try { if (CSPROG) CSPROG.classList.remove('dragging'); } catch (eD) {}
        vvHideSeek();
        vvHideGes();
    } catch (e) {}
}

function vvInvokeSingle() {
    try {
        // 菜单开着的时候，点画面只负责收起菜单，不改变控制栏显隐：
        // 菜单是浮在画面上的，用户点空白的第一意图一定是"关掉这个菜单"。
        var s = vvGetSheet();
        if (s && s.classList.contains('open')) { vvHideSheet(); return; }
        // 以"按下瞬间"控制栏的状态决定显示还是隐藏。
        // 不能直接判断当前 class：vvGesEnd 末尾会先调 vvShowCS() 把 cs-on 打开，
        // 那样单击就只会隐藏，永远唤不出控制栏。
        if (vvG.csOn0) ROOT.classList.remove('cs-on');
        else vvShowCS();
    } catch (e) {}
}

function vvInvokeDouble(e) {
    try {
        var x = (e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0].clientX : 0;
        var W = window.innerWidth;
        if (vvIsLive()) {
            // 直播的双击快进/快退会一头撞到窗口边缘，只保留中间区域切播放/暂停
            if (x >= W / 3 && x <= W * 2 / 3) vvTogglePlay();
            else vvShowGes('直播流不支持快进');
            return;
        }
        if (x < W / 3) {
            vvSeekTo(Math.max(0, VID.currentTime - 10));
            vvShowSeek('快退 10s ▶ ' + vvFmtTime(VID.currentTime));
        } else if (x > W * 2 / 3) {
            vvSeekTo(Math.min(VID.duration || 1e9, VID.currentTime + 10));
            vvShowSeek('快进 10s ▶ ' + vvFmtTime(VID.currentTime));
        } else {
            vvTogglePlay();
            return;
        }
        setTimeout(vvHideSeek, 700);
        ROOT.classList.add('cs-on');
        vvShowCS();
    } catch (e2) {}
}

function vvProgCommit() {
    try {
        if (CSPROG) CSPROG.classList.remove('dragging');
        if (vvG.progDrag && typeof vvG.progT === 'number' && VID && VID.duration) vvSeekTo(vvG.progT);
    } catch (e) {}
    vvG.progDrag = false;
    vvHideSeek();
    vvShowCS();
}

function vvBindProgress() {
    if (!CSPROG) return;
    try {
        CSPROG.addEventListener('touchstart', function (e) {
            e.stopPropagation();
            if (e.cancelable) e.preventDefault();
            vvG.pass = false;
            vvG.progDrag = true;
            vvProgDrag(e.touches[0].clientX);
        }, { passive: false });
        CSPROG.addEventListener('touchmove', function (e) {
            e.stopPropagation();
            if (e.cancelable) e.preventDefault();
            if (vvG.progDrag && e.touches[0]) vvProgDrag(e.touches[0].clientX);
        }, { passive: false });
        CSPROG.addEventListener('touchend', function (e) {
            e.stopPropagation();
            if (e.cancelable) e.preventDefault();
            vvProgCommit();
        }, { passive: false });
        // 触摸被系统手势/广告重排打断时也要提交，否则拖动后不会跳转
        CSPROG.addEventListener('touchcancel', function (e) {
            e.stopPropagation();
            vvProgCommit();
        }, { passive: false });

        // 鼠标拖动进度条（桌面浏览器 / 接鼠标的平板）
        CSPROG.addEventListener('mousedown', function (e) {
            if (!vvIsMouseLike(e)) return;
            e.stopPropagation();
            if (e.cancelable) e.preventDefault();
            vvG.pass = false;
            vvG.progDrag = true;
            vvProgDrag(e.clientX);
            vvShowCS();
        });
        ROOT.addEventListener('mousemove', function (e) {
            if (!vvG.progDrag || !vvIsMouseLike(e)) return;
            if (e.cancelable) e.preventDefault();
            vvProgDrag(e.clientX);
        });
        ROOT.addEventListener('mouseup', function (e) {
            if (!vvG.progDrag || !vvIsMouseLike(e)) return;
            if (e.cancelable) e.preventDefault();
            vvProgCommit();
        });
    } catch (e) {}
}

function vvProgDrag(x) {
    try {
        var rect = CSPROG.getBoundingClientRect();
        // 控制栏隐藏/收起时进度条宽度会是 0，此时按 x 算出来的比例会直接顶到 100%，
        // 表现成"一碰进度条就跳到片尾"。宽度异常时直接忽略这次拖动。
        if (!(rect.width > 4)) return;
        var pct = Math.max(0, Math.min(1, (x - rect.left) / rect.width));
        var dur = VID.duration || 0;
        // 直播不能拖：总长只是当前窗口长度，拖过去立刻卡在窗口边缘
        if (vvIsLive()) return;
        if (!(dur > 0) || !isFinite(dur)) return;
        var t = pct * dur;
        vvG.progT = t;
        CSCUR.style.width = (pct * 100) + '%';
        // 位置必须继续用 left 百分比表达（不改成 transform），拖动中也不会被 vvOnTime 回写覆盖
        CSPROGDOT.style.left = (pct * 100) + '%';
        CSPROG.classList.add('dragging');
        vvShowSeekAt(vvFmtTime(t) + ' / ' + vvFmtTime(dur), pct);
    } catch (e) {}
}

function vvOnEnded() {
    try {
        if (!VV.active || VV._endHandled) return;
        VV._endHandled = true;
        vvSaveNow();
        try {
            var m = vvGetProgressMap();
            var ent = m[VV.active.key];
            if (ent) { ent.t = 0; ent.u = Date.now(); vvSaveProgressMap(m); }
        } catch (eS) {}
        clearTimeout(vvG.longTimer);
        if (vvG.boost) { vvG.boost = false; VID.playbackRate = VV.active.speed || 1; }
        if (VV.cfg.autoplayNext && VV.active && VV.active.nextItem) {
            vvToast('连播下一集...');
            var nx = VV.active.nextItem;
            var nxNum = (VV.active.nextEp && VV.active.nextEp.num >= 0) ? VV.active.nextEp.num : -1;
            // 闭包抓这一集的 VV.active：这 600ms 里用户可能已经换了集 / 关了播放器，
            // 只查 playerActive 会把旧那一集的地址播到新那一集上
            var act = VV.active;
            setTimeout(function () {
                if (VV.active !== act) return;
                if (VV.active && VV.active._nextBusy) return;   // 取页途中，别叠一次换源
                // 集号一起带过去：标题栏和选集高亮靠它，不带就会退回文件名
                if (VV.playerActive) vvNextPlay(nx, nxNum, '');
            }, 600);
            return;
        }
        // 跨页选集也必须留在播放器里换集：以前走 vvNavNext() → location.href，
        // 整个站点重新加载一遍（广告、首屏脚本、播放器重建），违反「下一集不跳页」这条红线。
        // vvNextFromPage 已经覆盖同文档 hash / JS 切集元素 / 跨页取页三条路。
        if (VV.cfg.autoplayNext && VV.active && VV.active.nextPage) {
            vvNextFromPage(VV.active.nextPage, VV.active.nextEp);
            return;
        }
        // 站点用 JS 原地切集、元素上没有可跳地址：连播也要自动接上，
        // 否则这类站点开了连播播完就停在片尾
        if (VV.cfg.autoplayNext && VV.active && VV.active.nextEp && VV.active.nextEp.kind === 'el') {
            vvEpGoElement(VV.active.nextEp, null);
            return;
        }
        vvToast('播放结束');
        setTimeout(function () { if (VV.playerActive) closePlayer(); }, 1600);
    } catch (e) {}
}

function vvNavNext() {
    try {
        if (!VV.active || !VV.active.nextPage) return;
        vvSet('autoNextLast', { ts: Date.now() });
        var go = VV.active.nextPage;
        closePlayer();
        location.href = go;
    } catch (e) {}
}

function vvNumInfo(u) {
    try {
        var s = String(u);
        var q = s.indexOf('?');
        var p = q >= 0 ? s.slice(0, q) : s;
        var runs = [], r0, rx = /\d+/g;
        while ((r0 = rx.exec(p)) !== null) runs.push({ n: r0[0], pos: r0.index });
        for (var i = runs.length - 1; i >= 0; i--) {
            var num = parseInt(runs[i].n, 10);
            if (num >= 0 && num < 9998) return { num: num, len: runs[i].n.length, pos: runs[i].pos, base: s };
        }
    } catch (e) {}
    return null;
}

function vvBumpNum(info, add) {
    try {
        var n = info.num + add;
        var s = String(n);
        while (s.length < info.len) s = '0' + s;
        return info.base.slice(0, info.pos) + s + info.base.slice(info.pos + info.len);
    } catch (e) {}
    return null;
}

// 媒体直链的「下一集」地址：把集号那处数字 +add，保留原来的零填充宽度。
// 必须走 vvEpNumLocate（和 vvEpMediaNum 同一套三档规则），不能用 vvNumInfo：
// 后者取 path 里最后一段数字，ep1.mp4 读成 4（来自 mp4）、x.m3u8 读成 8，
// 于是去探测 ep1.mp5 / x.m3u9 —— 必然 404，按钮被白白收起。
// 认不出集号就返回 null：宁可没有下一集，也不能指到一条不存在的地址上。
function vvEpBumpUrl(url, add) {
    try {
        var hit = vvEpNumLocate(url);
        if (!hit) return null;
        var n = hit.num + add;
        if (!(n >= 0)) return null;
        var s = String(n);
        while (s.length < hit.len) s = '0' + s;
        return hit.base.slice(0, hit.pos) + s + hit.base.slice(hit.pos + hit.len);
    } catch (e) {}
    return null;
}

// 选集表里「当前集的下一集」：首选当前集 + 1；缺号时（第 3 集被下架、只有 1/2/4/5）
// 退一步取「比当前集大的最小集号」，那才是用户想接着看的那一集。
// 认不出当前集（cur < 0）时不猜，否则会跳到第 1 集。
function vvEpPickNext(list, cur) {
    if (!list || !list.length || !(cur >= 0)) return null;
    for (var i = 0; i < list.length; i++) if (list[i].num === cur + 1) return list[i];
    var nx = null;
    for (var j = 0; j < list.length; j++) {
        var n = list[j].num;
        if (n > cur && (!nx || n < nx.num)) nx = list[j];
    }
    return nx;
}

function vvTemplize(u) {
    return String(u).replace(/\d+/g, '#');
}

function vvProbeUrl(url, isHls, cb) {
    if (typeof GM_xmlhttpRequest !== 'function') { cb(true); return; }
    try {
        GM_xmlhttpRequest({
            method: isHls ? 'GET' : 'HEAD',
            url: url,
            timeout: 9000,
            headers: { Referer: location.href },
            onload: function (r) {
                var ok = r.status >= 200 && r.status < 400;
                if (ok && isHls) {
                    var t = (r.responseText || '').slice(0, 512);
                    if (t.indexOf('#EXTM3U') < 0) ok = false;
                }
                cb(ok);
            },
            onerror: function () { cb(false); },
            ontimeout: function () { cb(false); }
        });
    } catch (e) { cb(true); }
}

function vvFindNext() {
    try {
        if (!VV.active) return;
        // 每次重算都从「没有下一集」开始：按钮是全局单例，VV.active 也是换源时新建的，
        // 但上一次 vvShowNext(true) 留下的显示状态不会自己消失。不先清掉的话，
        // 换到最后一集时按钮还挂着，点了只会弹「没有检测到下一集」。
        VV.active.nextItem = null;
        VV.active.nextPage = null;
        VV.active.nextEp = null;
        vvShowNext(false);
        // 异步探测（vvProbeUrl 最长 9s）可能比下一次换源还晚回来。
        // 不带令牌的话，旧那一集的探测结果会写进新一集的 VV.active，
        // 用户点「下一集」播出来的是上一集之后的集 —— 表现就是「下一集显示错误」。
        var run = (VV._nextRun = (VV._nextRun || 0) + 1);
        // 选集表优先：随机 ID 剧集页每集地址没有集号，下面的「媒体数字 +1」「页面链接 ±1」
        // 都认不出下一集；选集网格本来就能把这一页的集列出来，表里「当前集 + 1」才是
        // 唯一可靠来源。本页剧集 → 只记 nextPage（点「下一集」时由 vvNextFromPage 取回
        // 那一页的片源，不再整页跳走）；嗅探分集 → 直接换源重开，不跳页。
        var eps = null;
        // 原地换集之后位置没变，800ms 缓存里的 current 是换集之前的，必须强制重算
        var curO = (VV._curEp && VV._curEp.num >= 0) ? VV._curEp.num : -1;
        try { eps = vvEpisodesScan(curO >= 0); } catch (eE) { eps = null; }
        if (eps && (eps.current || curO >= 0)) {
            // 当前集以播放器实际在播的那一集为准：URL / DOM 选中态都还停在原来那一集
            var epCur = -1;
            if (curO >= 0) epCur = curO;
            else if (eps.current && eps.current.page >= 0) epCur = eps.current.page;
            else if (eps.current && eps.current.media >= 0) epCur = eps.current.media;
            if (epCur >= 0 && (eps.page.length || eps.media.length)) {
                // media 优先于 page：直链换源不跳页、不用取回那一页 HTML，是三条路里最快的。
                // 以前 page 恒优先，命中不到时也不回退 media，白白丢掉能原地换源的机会。
                var nxM = vvEpPickNext(eps.media, epCur);
                if (nxM && nxM.kind === 'media' && nxM.item) {
                    VV.active.nextItem = { url: nxM.item.url, type: nxM.item.type, name: nxM.item.name };
                    VV.active.nextEp = nxM;
                    vvShowNext(true);
                    return;
                }
                var nxP = vvEpPickNext(eps.page, epCur);
                if (nxP) {
                    if (nxP.kind === 'page' && nxP.href) {
                        VV.active.nextPage = nxP.href;
                        VV.active.nextEp = nxP;
                        vvShowNext(true);
                        return;
                    }
                    if (nxP.kind === 'media' && nxP.item) {
                        VV.active.nextItem = { url: nxP.item.url, type: nxP.item.type, name: nxP.item.name };
                        VV.active.nextEp = nxP;
                        vvShowNext(true);
                        return;
                    }
                    // 站点用 JS 原地切集、没有可跳地址的元素：按钮照常显示，
                    // 点下去由 vvGoNext 替用户点那个元素再重新嗅探（见 vvNextFromPage 第 2 条）
                    if (nxP.kind === 'el') {
                        VV.active.nextEp = nxP;
                        vvShowNext(true);
                        return;
                    }
                }
                // 选集表可信地认出了当前集，表里却没有更大的集号：末集 / 只有一集 / 缺号到顶。
                // 这时必须直接收手 —— 再往下走「媒体数字 +1」「页面链接 ±1」那些兜底，
                // 只会在末集上挑出上一集，或者去探测一条不存在的地址，按钮闪一下又收起。
                return;
            }
        }
        var item = VV.active.item;
        var cands = [];
        // 媒体兜底：先按同一套三档规则认集号，认不出就不猜（不产生 media 候选）
        var mNum = (item && item.url) ? vvEpMediaNum(item.url) : null;
        if (mNum !== null && mNum > 0 && mNum < 900) {
            for (var k = 1; k <= 2; k++) {
                var nu = vvEpBumpUrl(item.url, k);
                if (nu) cands.push({ url: nu, via: 'media', num: mNum + k });
            }
        }
        try {
            var page = location.href;
            var pi = vvNumInfo(page);
            if (pi) {
                var links = document.querySelectorAll('a[href]');
                var pageTem = vvTemplize(page.split('#')[0]);
                for (var i = 0; i < links.length; i++) {
                    var l = links[i].getAttribute('href');
                    if (!l || l.indexOf('javascript:') === 0) continue;
                    var full;
                    try { full = new URL(l, location.href).href; } catch (e2) {}
                    var li = full ? vvNumInfo(full) : null;
                    // 必须判方向：只写「差 1」的话，末集会挑出上一集
                    if (li && li.num === pi.num + 1 && vvTemplize(full.split('#')[0]) === pageTem) {
                        cands.push({ url: full, via: 'page', num: li.num, el: links[i] });
                        break;
                    }
                }
            }
        } catch (e3) {}
        if (!cands.length) return;
        // 候选按优先级逐个试到成功为止：以前只试 cands[0]，cands[1] / [2] 是死代码，
        // 第一条探测失败按钮就收起来了。page 候选不需要探测，命中即写 nextPage。
        var tryCand = function (idx) {
            if (run !== VV._nextRun || !VV.active) return;   // 换过集了，这次结果作废
            if (idx >= cands.length) return;                // 全部失败：保持按钮收起
            var cand = cands[idx];
            if (cand.via === 'page') {
                VV.active.nextPage = cand.url;
                VV.active.nextEp = { kind: 'page', num: cand.num, label: '', href: cand.url, el: cand.el || null };
                vvShowNext(true);
                return;
            }
            vvProbeUrl(cand.url, VV.active.item.type === 'HLS', function (ok) {
                if (run !== VV._nextRun || !VV.active) return;
                if (ok) {
                    VV.active.nextItem = { url: cand.url, type: VV.active.item.type, name: VV.active.item.name };
                    VV.active.nextEp = { kind: 'media', num: cand.num, label: '', href: cand.url };
                    vvShowNext(true);
                    return;
                }
                // 探测失败：按钮必须收起来。开头已经收过一次，但探测是异步的，
                // 这期间若用户又换了一次源，vvFindNext 可能已经重跑过并显示了按钮
                try { if (!VV.active.nextItem && !VV.active.nextPage) vvShowNext(false); } catch (eP) {}
                tryCand(idx + 1);
            });
        };
        tryCand(0);
    } catch (e) {}
}

function vvShowNext(on) {
    try {
        var b = document.getElementById('vv-next-btn');
        // 直播永远不显示"下一集"：页面里搜到的频道/相关视频链接会被当成剧集
        if (b) b.style.display = (on && !vvIsLive()) ? '' : 'none';
    } catch (e) {}
}

// ---------------------------------------------------------------
// 「下一集」：全程留在当前页面
//
// 以前这里只有两条路：嗅到下一集直链就换源，否则 location.href 整页跳走。
// 跳页等于把站点重新加载一遍（广告、首屏脚本、播放器重建），用户只是想接着看，
// 却被打断好几秒，回来还得重新点播放。现在多一条主路：
//
//   nextItem  → 直接换源（同模板直链，最省事）
//   同文档选集 → 交给站点切（锚点 / JS 换片），再重新嗅探新片源
//   跨页选集 → GM_xhr 把那一页 HTML 取回来，解析 m3u8/mp4 再换源
//
// 三条路都不触发页面导航，标题与当前集数跟着换集一起更新。
// ---------------------------------------------------------------
function vvGoNext() {
    try {
        if (!VV.active) { vvToast('没有检测到下一集'); return; }
        // 连点会叠加多次换源/取页请求，后一次把前一次的播放状态顶掉
        if (VV.active._nextBusy) return;
        var ep = VV.active.nextEp || null;
        if (VV.active.nextItem) {
            vvNextPlay(VV.active.nextItem, ep && ep.num >= 0 ? ep.num : -1, '');
            return;
        }
        if (VV.active.nextPage) { vvNextFromPage(VV.active.nextPage, ep); return; }
        // 站点用 JS 原地切集、元素上没有可跳地址：替用户点一下再重新嗅探
        if (ep && ep.kind === 'el') {
            if (vvEpElAlive(ep.el)) { vvEpGoElement(ep, null); return; }
            vvToast('下一集的按钮已失效，可在「选集」里换集', true);
            return;
        }
        vvToast('没有检测到下一集');
    } catch (e) {}
}

// 集号优先用选集表给的（跨页地址里往往没有集号），拿不到才从媒体文件名里读。
// 标题不传「第N集」这种格子文本：拼起来会变成「第 6 集 · 第6集」。
function vvNextPlay(item, num, title) {
    try {
        vvNextDiag('nextPlay', (item && item.url) || '');
        var n = (num >= 0) ? num : -1;
        if (n < 0) { var mn = vvEpMediaNum(item && item.url); n = (mn === null || mn === undefined) ? -1 : mn; }
        openPlayer(item, { epNum: n >= 0 ? n : 0, epTitle: title || '' });
        vvToast(n >= 0 ? ('已切到第 ' + n + ' 集') : '已切到下一集');
    } catch (e) {}
}

// 跨页取页的失败点很多（取页 / 解析 / 探测 / 换源），只给一条 toast 事后没法定位。
// 在 VV 上留一条滚动诊断（不参与业务），测试台把它一起上报。
function vvNextDiag(step, detail) {
    try {
        var a = (VV._nextDiag = VV._nextDiag || []);
        a.push({ step: step, detail: String(detail === undefined || detail === null ? '' : detail), t: Date.now() });
        if (a.length > 20) a.shift();
    } catch (e) {}
}

function vvNextFromPage(url, ep) {
    try {
        vvNextDiag('fromPage', url);
        var here = location.href.split('#')[0];
        var goBase = String(url).split('#')[0];
        // 1) 同文档选集（#ep=6 / #/play/6）：站点自己会换片，只要把地址交过去，
        //    再重新嗅探它吐出来的新片源。hash 变化不会重载页面。
        if (goBase === here && ep) { vvEpGoElement(ep, url); return; }
        // 2) 站点用 JS 原地切集、只是没有可跳地址：替用户点一下那个元素
        if (ep && ep.kind === 'el' && vvEpElAlive(ep.el)) { vvEpGoElement(ep, null); return; }
        // 3) 跨页选集：取回那一页的 HTML 自己找片源。拿不到就如实说，绝不偷偷跳页
        if (typeof GM_xmlhttpRequest !== 'function' && typeof fetch !== 'function') {
            vvToast('当前环境取不到下一集地址，可在「选集」里换集', true);
            return;
        }
        VV.active._nextBusy = true;
        vvToast('正在取下一集…');
        // 取页最长 15s。这期间用户可能已经换集或关掉播放器，
        // 只查 !VV.active 会把旧那一集的结果写到新那一集的 VV.active 上
        var act = VV.active;
        vvFetchNextMedia(url, function (hit, info) {
            try { act._nextBusy = false; } catch (e0) {}
            if (VV.active !== act) return;   // 换过集了 / 取页途中被关掉了
            if (!hit) {
                vvNextDiag('miss', (info && info.err) || 'no-media');
                vvToast('没能取到下一集的视频地址，可在「选集」里换集', true);
                return;
            }
            vvNextDiag('hit', hit.url);
            var num = (ep && ep.num >= 0) ? ep.num : -1;
            var title = (info && info.title) || '';
            vvNextPlay({ url: hit.url, type: hit.type, name: title }, num, title);
        });
    } catch (e) {}
}

function vvEpElAlive(el) {
    try { return !!(el && document.contains && document.contains(el)); } catch (e) { return false; }
}

// 取一页 HTML → 解析出媒体地址 → 逐个探测可用性。
// 页面里没有直接给地址时，再往下钻一层 iframe（大量站点把播放器单独放在播放页里）。
function vvFetchNextMedia(pageUrl, cb) {
    var done = false, timer = 0;
    function fin(hit, info) {
        if (done) return;
        done = true;
        vvNextDiag('fetchFin', hit ? hit.url : ((info && info.err) || 'no-media'));
        try { clearTimeout(timer); } catch (e) {}
        try { cb(hit, info || {}); } catch (e2) {}
    }
    // 整条链路给一个硬上限：取页 + 探测都慢时不能让按钮一直"正在取…"
    timer = setTimeout(function () { fin(null, { err: 'timeout' }); }, 15000);
    vvHttpGet(pageUrl, function (html) {
        if (!html) { fin(null, { err: 'http' }); return; }
        vvNextDiag('pageHtml', String(html).length);
        var info = vvNextPageInfo(html, pageUrl);
        var list = vvMediaFromHtml(html, pageUrl);
        vvNextDiag('pageMedia', list.length);
        if (list.length) { vvProbeMediaList(list, 0, function (hit) { fin(hit, info); }); return; }
        var ifr = vvIframeFromHtml(html, pageUrl);
        if (!ifr) { fin(null, info); return; }
        vvHttpGet(ifr, function (h2) {
            if (!h2) { fin(null, info); return; }
            var info2 = vvNextPageInfo(h2, ifr);
            if (info2.title) info = info2;
            vvProbeMediaList(vvMediaFromHtml(h2, ifr), 0, function (hit) { fin(hit, info); });
        });
    });
}

// 取文本：优先脚本管理器（能带 Referer、不受 CORS 限制），退到 fetch 同源。
function vvHttpGet(url, cb) {
    var sent = false;
    function fin(txt) { if (sent) return; sent = true; cb(txt || ''); }
    try {
        if (typeof GM_xmlhttpRequest === 'function') {
            GM_xmlhttpRequest({
                method: 'GET', url: url, timeout: 12000,
                headers: { Referer: location.href },
                onload: function (r) { fin(r.status >= 200 && r.status < 400 ? r.responseText : ''); },
                onerror: function () { fin(''); },
                ontimeout: function () { fin(''); }
            });
            return;
        }
    } catch (e) {}
    try {
        if (typeof fetch === 'function') {
            fetch(url, { credentials: 'include', referrer: location.href })
                .then(function (r) { return r.ok ? r.text() : ''; })
                .then(fin).catch(function () { fin(''); });
            return;
        }
    } catch (e2) {}
    fin('');
}

// 页面标题 + 标题里的集号（跨页取回来后用来同步标题栏）
function vvNextPageInfo(html, url) {
    var out = { title: '', num: -1, url: String(url || '') };
    try {
        var m = /<title[^>]*>([\s\S]{0,400}?)<\/title>/i.exec(String(html || ''));
        if (m) {
            out.title = m[1].replace(/<[^>]*>/g, '')
                .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
                .replace(/\s+/g, ' ').trim().slice(0, 60);
        }
        var e = /(?:第\s*|EP\.?\s*)(\d{1,4})\s*(?:集|话|話|期|回)/i.exec(out.title);
        if (e) out.num = parseInt(e[1], 10);
    } catch (er) {}
    return out;
}

// 从 HTML 文本里捡媒体地址。站点写法极其随意：JSON 里的 \u002F、JS 字符串里的 \/、
// HTML 实体 &amp;，还有相对路径，全都得先归一化再匹配。
function vvMediaFromHtml(html, base) {
    var out = [], seen = {};
    var s;
    try {
        s = String(html || '')
            .replace(/\\u002[fF]/g, '/')
            .replace(/\\\//g, '/')
            .replace(/&amp;/gi, '&');
    } catch (e) { return out; }
    function add(u) {
        if (!u || seen[u] || vvMediaSkip(u)) return;
        seen[u] = 1;
        out.push({ url: u, type: /\.m3u8(?:$|\?)/i.test(u) ? 'HLS' : 'MP4' });
    }
    var m, rx = /(?:https?:)?\/\/[^\s"'<>(){}|\\^`]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>(){}|\\^`]*)?/gi;
    while ((m = rx.exec(s)) !== null) {
        var u = m[0];
        if (u.indexOf('//') === 0) u = (/^https:/i.test(base || '') ? 'https:' : 'http:') + u;
        add(u);
    }
    // 相对路径：src="/hls/1.m3u8"、'./v/2.mp4'
    var rx2 = /["'(=:]((?:\.{0,2}\/)[^\s"'<>(){}|\\^`]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>(){}|\\^`]*)?)/gi;
    while ((m = rx2.exec(s)) !== null) {
        try { add(new URL(m[1], base).href); } catch (e2) {}
    }
    // 清单排在前面：同一页既给 m3u8 又给一堆 mp4 时，那些 mp4 基本都是分片
    out.sort(function (a, b) {
        var wa = a.type === 'HLS' ? 0 : 1, wb = b.type === 'HLS' ? 0 : 1;
        return wa - wb;
    });
    return out.slice(0, 6);
}

// 明确不像正片地址的一律扔掉：广告、埋点、HLS 的 init/分片、纯序号文件
function vvMediaSkip(u) {
    try {
        if (!/^https?:/i.test(u)) return true;
        var x = new URL(u);
        var host = x.hostname || '', path = x.pathname || '';
        if (/doubleclick|googlesyndication|google-analytics|adservice|adsystem/i.test(host)) return true;
        if (/\/(?:ads?|advert|banner|promo)\//i.test(path)) return true;
        var f = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
        if (/^(?:init|seg|segment|chunk|frag|fragment|part|index)[-_]?\d*\.mp4$/.test(f)) return true;
        if (/^\d{1,5}\.mp4$/.test(f)) return true;
        return false;
    } catch (e) { return true; }
}

function vvIframeFromHtml(html, base) {
    try {
        var s = String(html || '').replace(/\\\//g, '/');
        var rx = /<iframe[^>]+src\s*=\s*["']([^"']+)["']/gi, m, first = '';
        while ((m = rx.exec(s)) !== null) {
            var u = '';
            try { u = new URL(m[1], base).href; } catch (e) { continue; }
            if (!/^https?:/i.test(u)) continue;
            if (/(?:play|player|embed|video|vod|iframe|m3u8|api)/i.test(u)) return u;
            if (!first) first = u;
        }
        return first;
    } catch (e) {}
    return '';
}

// 逐个探测到第一个能用的地址为止（最多试 5 个，避免一串死链把按钮拖死）
function vvProbeMediaList(list, i, cb) {
    if (!list || i >= list.length || i >= 5) { cb(null); return; }
    var it = list[i];
    vvProbeUrl(it.url, it.type === 'HLS', function (ok) {
        if (ok) { cb(it); return; }
        vvProbeMediaList(list, i + 1, cb);
    });
}

function vvEpTitleText(num, title) {
    var t = String(title || '').replace(/\s+/g, ' ').trim();
    // 选集格子的文本本身就是「第6集」，拼进标题会变成「第 6 集 · 第6集」
    if (/^(?:第\s*)?\d{1,4}\s*(?:集|话|話|期|回)$/.test(t)) t = '';
    if (!(num >= 0)) {
        return t || vvRawPageTitle();
    }
    if (!t) {
        // 直链换源（nextItem）拿不到新一集的页面标题。这时若直接只写「第 N 集」，
        // 标题栏会从「剧名 第2集」突然变成光秃秃的「第 6 集」，看着像点错了集。
        // 退回当前页面标题，并把里面属于旧那一集的集号剥掉。
        t = vvRawPageTitle().replace(/第\s*\d{1,4}\s*(?:集|话|話|期|回)/g, ' ');
    }
    // 页面标题通常也带「第N集」（"剧名 第2集 - 站点"），留着会和前缀重复
    if (t) {
        t = t.replace(new RegExp('第\\s*' + num + '\\s*(?:集|话|話|期|回)', 'g'), '')
            .replace(/^[\s·\-—|:：]+|[\s·\-—|:：]+$/g, '')
            .replace(/\s{2,}/g, ' ').trim();
    }
    return '第 ' + num + ' 集' + (t ? ' · ' + t : '');
}

// 页面标题原文（vvPageTitle 已经过 vvEscape，再喂给 vvSetTitle 会双转义）
function vvRawPageTitle() {
    try { return String(document.title || '').replace(/\s+/g, ' ').trim().slice(0, 60); } catch (e) { return ''; }
}

function vvGetSheet() {
    try { return document.getElementById('vv-sheet'); } catch (e) {}
    return null;
}

function vvHideSheet() {
    try {
        var s = vvGetSheet();
        if (s) { s.classList.remove('open'); s.innerHTML = ''; }
        // 菜单收起后控制栏要保持可见并重新计时。
        // 原来是"菜单一关就把控制栏也收掉"，点空白关菜单会连带把界面清空，
        // 看起来像"点一下全没了"，只能再点一次把控制栏唤回来。
        vvShowCS();
    } catch (e) {}
}

// 菜单协议：{group:'标题'} 表头；{label, sub?, icon?, on?, switch?, act}
// 选中态由 .on + 勾选图标表达，不再往 label 里拼 "  ✓"；布尔项用开关而不是「：开/关」文案。
function vvSheetShow(items) {
    try {
        var s = vvGetSheet();
        if (!s) return;
        s.innerHTML = '';
        items.forEach(function (it) {
            if (!it) return;
            if (it.group) { s.appendChild(vvEl('div', 'vv-sheet-group', vvEscape(it.group))); return; }
            var row = vvEl('div', 'vv-sheet-item' + (it.on ? ' on' : '') + (it.off ? ' off' : ''));
            // 图标槽位恒定占位：有的行有图标、有的没有，不留空槽会让标题栏左右参差
            row.innerHTML =
                '<span class="vv-sheet-ico">' + (it.icon ? vvIcon(it.icon, 18) : '') + '</span>' +
                '<span class="vv-sheet-txt">' +
                    '<span class="vv-sheet-label">' + vvEscape(it.label) + '</span>' +
                    (it.sub ? '<span class="vv-sheet-sub">' + vvEscape(it.sub) + '</span>' : '') +
                '</span>' +
                (it.switch
                    ? '<span class="vv-switch" role="switch" aria-checked="' + (it.on ? 'true' : 'false') + '"></span>'
                    : (it.on ? '<span class="vv-sheet-check">' + vvIcon('check', 16) + '</span>' : ''));
            row.addEventListener('click', function (e) {
                e.stopPropagation();
                if (!it.act) return;
                var keep = it.act();
                if (!keep) vvHideSheet();
            });
            s.appendChild(row);
        });
        s.classList.add('open');
        vvShowCS();
    } catch (e) {}
}

function vvSpeedMenu() {
    var opts = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
    var cur = VV.active ? VV.active.speed : 1;
    var items = [{ group: '播放速度' }];
    opts.forEach(function (o) {
        items.push({
            label: o === 1 ? '正常' : o + 'x',
            on: o === cur,
            act: function () {
                vvSetSpeed(o);
                return false;
            }
        });
    });
    vvSheetShow(items);
}

function vvLevelLabel(lv, idx) {
    try {
        var h = lv && lv.height ? lv.height + 'P' : ('线路' + (idx + 1));
        var b = lv && lv.bitrate ? Math.round(lv.bitrate / 1000) + 'kbps' : '';
        return h + (b ? ' · ' + b : '');
    } catch (e) { return '线路' + (idx + 1); }
}

function vvAudioLabel(tr, idx) {
    try {
        var n = tr && (tr.name || tr.lang) || ('音轨' + (idx + 1));
        if (tr && tr.name && tr.lang && tr.name !== tr.lang) n += ' (' + tr.lang + ')';
        return n;
    } catch (e) { return '音轨' + (idx + 1); }
}

// 倍速 chip 只表达倍速本身。以前把画质也拼进来（"1.5x · 自动·200P"），
// 12px 字号下三个信息挤在一枚胶囊里，扫一眼读不出来；画质现在有独立入口。
function vvUpdateSpeedChip() {
    try {
        var a = VV.active;
        var chip = document.getElementById('vv-speed-chip');
        if (!a || !chip) return;
        var fast = !!(a.speed && a.speed !== 1);
        chip.textContent = fast ? (a.speed + 'x') : '倍速';
        chip.classList.toggle('on', fast);
        chip.setAttribute('aria-pressed', fast ? 'true' : 'false');
        vvUpdateQualityChip();
    } catch (e) {}
}

function vvUpdateQualityChip() {
    try {
        var a = VV.active;
        var chip = document.getElementById('vv-quality-chip');
        if (!a || !chip) return;
        var levels = a.levels || [];
        if (levels.length < 2) {
            chip.classList.remove('show', 'on');
            chip.textContent = '';
            return;
        }
        var manual = a.qIndex !== undefined;
        var txt;
        if (!manual) txt = '自动';
        else if (levels[a.qIndex] && levels[a.qIndex].height) txt = levels[a.qIndex].height + 'P';
        else txt = '线路' + (a.qIndex + 1);
        chip.textContent = txt;
        chip.classList.add('show');
        // 自动档不点亮：只有"用户主动选过档位"才算非默认状态
        chip.classList.toggle('on', manual);
    } catch (e) {}
}

function vvSetSpeed(sp) {
    try {
        VV.active.speed = sp;
        VID.playbackRate = sp;
        vvSet('speed', String(sp));
        vvUpdateSpeedChip();
        vvToast('倍速 ' + (sp === 1 ? '正常' : sp + 'x'));
    } catch (e) {}
}

function vvBufAhead() {
    try {
        var t = VID.currentTime || 0;
        var b = VID.buffered;
        if (!b || !b.length) return 0;
        for (var i = 0; i < b.length; i++) {
            if (t >= b.start(i) - 0.5 && t <= b.end(i) + 0.5) return Math.max(0, b.end(i) - t);
        }
        return Math.max(0, b.end(b.length - 1) - t);
    } catch (e) { return 0; }
}

// 生成可复制的播放诊断，用来区分：源/网络慢、解码掉帧、还是 hls.js 策略问题
function vvDiagText() {
    var a = VV.active || {};
    var v = VID || {};
    var lines = [];
    var push = function (s) { lines.push(s); };
    push('Via 视频播放诊断 v' + VV.version + (VV.build ? '  build ' + VV.build : ''));
    try { push('UA: ' + navigator.userAgent); } catch (e0) {}
    push('类型: ' + ((a.item && a.item.type) || '?') + '  倍速: ' + (v.playbackRate || 1) + 'x');
    push('画面: ' + (v.videoWidth || 0) + 'x' + (v.videoHeight || 0) + '  时长: ' + vvFmtTime(v.duration || 0));
    push('状态: ready=' + (v.readyState || 0) + ' network=' + (v.networkState || 0) +
        ' paused=' + !!v.paused + ' seeking=' + !!v.seeking);
    var ahead = vvBufAhead();
    push('缓冲: ' + ahead.toFixed(1) + 's ahead');
    var dropPct = 0;
    try {
        var q = v.getVideoPlaybackQuality && v.getVideoPlaybackQuality();
        if (q && q.totalVideoFrames) {
            dropPct = q.droppedVideoFrames / q.totalVideoFrames * 100;
            push('丢帧: ' + q.droppedVideoFrames + ' / ' + q.totalVideoFrames +
                ' (' + dropPct.toFixed(2) + '%)');
        } else if (typeof v.webkitDroppedFrameCount === 'number') {
            var totalF = v.webkitDecodedFrameCount || 0;
            if (totalF) dropPct = v.webkitDroppedFrameCount / totalF * 100;
            push('丢帧: ' + v.webkitDroppedFrameCount + ' / ' + totalF +
                (totalF ? ' (' + dropPct.toFixed(2) + '%)' : ''));
        }
    } catch (eQ) {}
    var waitMs = (a._waitMs || 0) + (a._waitStart ? Date.now() - a._waitStart : 0);
    push('卡顿: ' + (a._waitCount || 0) + ' 次 / 累计 ' + Math.round(waitMs) + 'ms');
    if (a.hls) {
        var inst = a.hls;
        var lv = inst.levels && inst.currentLevel >= 0 ? inst.levels[inst.currentLevel] : null;
        var lvLoad = inst.levels && inst.loadLevel >= 0 ? inst.levels[inst.loadLevel] : null;
        push('HLS: ' + (inst.autoLevelEnabled ? '自动' : '手动') +
            ' 当前=' + (lv ? ((lv.height || '?') + 'P/' + Math.round((lv.bitrate || 0) / 1000) + 'k') : '?') +
            ' 加载=' + (lvLoad ? ((lvLoad.height || '?') + 'P') : '?'));
        push('码率估计: ' + (inst.bandwidthEstimate ? (inst.bandwidthEstimate / 1000000).toFixed(2) + ' Mbps' : '?'));
        var loads = a._fragLoads || [];
        var avg = 0;
        for (var li = 0; li < loads.length; li++) avg += loads[li];
        if (loads.length) avg = Math.round(avg / loads.length);
        push('分片: 最近 ' + (a._fragMs ? a._fragMs + 'ms' : '?') +
            ' / ' + (a._fragBytes ? Math.round(a._fragBytes / 1024) + 'KB' : '?') +
            '  平均 ' + (avg ? avg + 'ms' : '?'));
        if (a._fragLoadingSince) push('分片加载中: ' + ((Date.now() - a._fragLoadingSince) / 1000).toFixed(1) + 's');
        // 负载率 = 播放消耗速率 ÷ 实际下载速率，不依赖分片时长也能算。
        // ≥100% 表示下载已经追不上播放，必然持续卡顿，换什么播放策略都没用。
        var dlKbs = (a._fragMsSum && a._fragBytesSum)
            ? a._fragBytesSum / a._fragMsSum
            : ((a._fragMs && a._fragBytes) ? a._fragBytes / a._fragMs : 0);
        var needKbs = lv && lv.bitrate ? lv.bitrate / 8000 : 0;
        var loadPct = (dlKbs && needKbs) ? needKbs / dlKbs * 100 : 0;
        if (dlKbs) {
            push('速率: 下载 ' + dlKbs.toFixed(1) + 'KB/s  需要 ' + needKbs.toFixed(1) +
                'KB/s  负载 ' + Math.round(loadPct) + '%');
        }
        // 分片时长只用于参考：不是所有清单都能拿到 details
        var tdur = 0;
        try {
            var ld = inst.latestLevelDetails;
            if (!ld && inst.levels && inst.levels.length) {
                var liD = inst.loadLevel >= 0 ? inst.loadLevel : (inst.currentLevel >= 0 ? inst.currentLevel : 0);
                ld = inst.levels[liD] && inst.levels[liD].details;
            }
            if (!ld) {
                for (var liE = 0; liE < inst.levels.length; liE++) {
                    if (inst.levels[liE].details && inst.levels[liE].details.targetDuration) { ld = inst.levels[liE].details; break; }
                }
            }
            if (ld && ld.targetDuration) tdur = ld.targetDuration;
        } catch (eTd) {}
        if (tdur) push('分片时长: ' + tdur.toFixed(1) + 's' + (loadPct ? '  按分片时长算占用 ' + Math.round(avg / (tdur * 1000) * 100) + '%' : ''));
        var verdict;
        var curH = lv && lv.height ? lv.height + 'P' : '当前档';
        var loadingSec = a._fragLoadingSince ? (Date.now() - a._fragLoadingSince) / 1000 : 0;
        if (loadPct >= 100) {
            verdict = inst.autoLevelEnabled
                ? '源或 CDN 限速：下载 ' + dlKbs.toFixed(0) + 'KB/s，播放要 ' + needKbs.toFixed(0) + 'KB/s，调策略没用'
                : '手动锁了 ' + curH + '：要 ' + needKbs.toFixed(0) + 'KB/s，只有 ' + dlKbs.toFixed(0) + 'KB/s';
        } else if (loadingSec > 6) {
            verdict = '有分片已等 ' + loadingSec.toFixed(0) + 's 未返回：源太慢，或正在硬等';
        } else if (dropPct >= 2) {
            verdict = 'WebView 软解超载：网络够快但丢帧 ' + dropPct.toFixed(1) + '%，先关界面毛玻璃 / 减少并行页签，画质不必降';
        } else if (ahead < 2 && loadPct >= 60) {
            verdict = '策略偏紧：缓冲只剩 ' + ahead.toFixed(1) + 's，负载 ' + Math.round(loadPct) + '% 已到临界';
        } else if (loadPct >= 60) {
            verdict = '网络偏紧：负载 ' + Math.round(loadPct) + '%，还没卡死但缓冲在走低';
        } else if (ahead >= 2) {
            verdict = '网络与解码都正常：卡顿来自 seek、重排或事件抖动';
        } else {
            verdict = '缓冲已空但下载很快：ABR 起播或切档瞬间的抖动';
        }
        push('判定: ' + verdict);
    } else {
        push('内核: 系统原生 / MP4');
        if (dropPct >= 2) push('判定: 解码超载，码率超出设备软解能力');
    }
    try {
        var mem = performance.memory;
        if (mem) push('JS 堆: ' + Math.round(mem.usedJSHeapSize / 1048576) + 'MB / ' + Math.round(mem.jsHeapSizeLimit / 1048576) + 'MB');
    } catch (eM) {}
    push('页面可见: ' + !document.hidden);
    // 独占模式的现场：这一行是"为什么别的页不肯让出解码器"的唯一可靠答案。
    // 三个信号全绿（visible + rAF 在跑 + 有焦点）的页面会一直认为自己在台前，
    // 只有它自己不拆；这时要看别的页面这一行是不是也全绿（那就是多窗口/分屏场景，
    // 靠 hasFocus 区分，需要持续失焦 4 秒才判定）。
    try {
        var visTxt = '';
        try { visTxt = document.visibilityState || '?'; } catch (eV) {}
        var focTxt = '未知';
        try { focTxt = vvHasFocus() ? '有' : '无'; } catch (eF) {}
        push('独占判定: ' + (VV._bg ? '后台（已交出解码器）' : '前台（持有解码器）') +
            '  vis=' + visTxt + ' 焦点=' + focTxt +
            (VV._focusEverTrue ? '' : '(不可用)') +
            (VV._noFocusAt ? ' 已失焦' + Math.round((Date.now() - VV._noFocusAt) / 1000) + 's' : ''));
        push('解码器: 本页管线 ' + vvMediaPipelineCount() + ' 条' +
            '  已交还 ' + (VV._releaseTotal || 0) + ' 条' +
            '  后台巡检 ' + (VV._sweepCount || 0) + ' 轮' +
            '  拦下起播 ' + (VV._gateBlocked || 0) + ' 次' +
            '（其中拦下装源 ' + (VV._gateSrcBlocked || 0) + ' 次）');
        // 声音状态：排查"画面在动却听不到声音"时，这一行就能定性
        // （是我们的临时静音没还原，还是站点自己在 muted）。
        try {
            var _pv = document.querySelector('.vv-player-video');
            push('声音: ' + (_pv ? ('muted=' + _pv.muted + ' vol=' + (Math.round(_pv.volume * 100) / 100)) : '无播放器') +
                '  存储 vol=' + vvGet('vol', 1) + ' mute=' + vvGet('mute', 0));
        } catch (eSnd) {}
        if (VV._lastReleaseAt) {
            push('最近交还: ' + Math.round((Date.now() - VV._lastReleaseAt) / 1000) + 's 前（' + (VV._lastReleaseWhy || '?') + '）');
        }
        // 跨页通道是否真的通。"我看的那页独占"要靠别的页知道该让位，
        // 而 localStorage 按域名隔离——十个不同视频站互相看不见。
        // 这里显示到底走通了哪条通道；两条都没通就说明只能靠"失焦/停帧"各自判定。
        push('跨页通道: ' + (VV._gmBusOk ? 'GM 脚本级（跨站可用）'
            : VV._lsBusOk ? 'localStorage（仅同站）' : '尚未收到过其它页的通知'));
        // 嗅探开销：判断"这站是本来就卡，还是被我们拖卡的"。
        // 丢弃数不为 0 说明页面的 DOM 增速超过了我们的处理速度（瀑布流/弹幕/自动轮播的典型特征）。
        // 省读是"没有去读的响应体次数"，被挡住的是 js/css/html 这类读了也没用的东西。
        try {
            push('嗅探开销: 条目 ' + VV.items.length +
                '  DOM ' + (VV._moNodes || 0) + (VV._moDropped ? '(丢弃' + VV._moDropped + ')' : '') +
                '  省读 ' + (VV._bodySkip || 0) + ' 次/' + Math.round((VV._bodySkipKb || 0) / 102.4) / 10 + 'MB');
        } catch (eCost) {}
    } catch (eX) {}
    return lines.join('\n');
}

try { VV._diagText = vvDiagText; VV._bufAhead = vvBufAhead; } catch (eD) {}

function vvMenuSheet() {
    var act = VV.active;
    if (!act) return;
    var dur = VID.duration || 0;
    var items = [];
    items.push({ group: '播放' });
    items.push({
        label: '标记片头',
        sub: '跳过当前位置之前',
        icon: 'back',
        on: act.skipS > 0,
        act: function () {
            act.skipS = Math.max(0, (VID.currentTime || 0) - 0.2);
            vvSaveProgressField();
            vvToast('已标记片头 ' + vvFmtTime(act.skipS));
            return false;
        }
    });
    if (dur > 0) {
        items.push({
            label: '标记片尾',
            sub: '播到当前位置结束',
            icon: 'next',
            on: act.skipE > 0,
            act: function () {
                act.skipE = Math.max(0, dur - (VID.currentTime || 0) - 0.2);
                vvSaveProgressField();
                vvToast('已标记片尾，距结尾 ' + vvFmtTime(act.skipE));
                return false;
            }
        });
    }
    if (act.skipS > 0 || act.skipE > 0) {
        items.push({
            label: '清除片头片尾标记',
            icon: 'close',
            act: function () {
                act.skipS = 0;
                act.skipE = 0;
                vvSaveProgressField();
                vvToast('已清除');
                return false;
            }
        });
    }
    items.push({
        label: '从头播放',
        icon: 'play',
        act: function () {
            vvSeekTo(0);
            return false;
        }
    });
    items.push({
        label: '选集',
        sub: (function () {
            var d = vvEpisodesScan();
            var n = d.page.length + d.media.length;
            return n ? '本页找到 ' + n + ' 集' : '本页还没认出剧集列表';
        })(),
        icon: 'list',
        act: function () {
            vvEpisodesOpen();
            return false;
        }
    });
    items.push({ group: '设置' });
    // 布尔项改用开关控件：状态由控件本身表达，不再往标题里拼「：开/关」
    items.push({
        label: '多页并行播放',
        sub: '同时播多个页面时只压缩缓冲与内存，码率档位不变',
        switch: true,
        on: !!VV.cfg.multiPlay,
        act: function () {
            vvToggleMultiPlay();
            return false;
        }
    });
    items.push({
        label: '连播（自动下一集）',
        switch: true,
        on: !!VV.cfg.autoplayNext,
        act: function () {
            VV.cfg.autoplayNext = !VV.cfg.autoplayNext;
            vvSet('autoplayNext', VV.cfg.autoplayNext);
            vvToast('连播已' + (VV.cfg.autoplayNext ? '开启' : '关闭'));
            return false;
        }
    });
    // 开关语义是「开 = 有毛玻璃」，配置项是「开 = 低特效」，这里取反
    items.push({
        label: '界面毛玻璃',
        sub: '关掉后播放时菜单不再每帧模糊重算，低性能设备更稳',
        switch: true,
        on: !VV.cfg.lowFx,
        act: function () {
            vvToggleLowFx();
            return false;
        }
    });
    // OPFS 播放缓存：命中缓存的分片不再发网络请求（13-opfs.js）
    items.push({
        label: '播放缓存',
        sub: '下载过的视频分片存到本地，重看和回跳不再重新下载；容量超 512MB 自动清理最久没用的',
        switch: true,
        on: VV.cfg.opfsCache !== false,
        act: function () {
            VV.cfg.opfsCache = VV.cfg.opfsCache === false;
            vvSet('opfsCache', VV.cfg.opfsCache);
            vvToast('播放缓存已' + (VV.cfg.opfsCache !== false ? '开启' : '关闭'));
            return false;
        }
    });
    items.push({
        label: '清空播放缓存',
        sub: (function () {
            try {
                var b = vvOpfs.bytes || 0;
                return vvOpfs.ready && b > 0 ? '已缓存 ' + (b / 1048576).toFixed(1) + 'MB' : '暂无缓存';
            } catch (eSB) { return '暂无缓存'; }
        })(),
        icon: 'close',
        act: function () {
            vvOpfsClear().then(function (r) {
                vvToast(r && r.n ? '已清空 ' + r.n + ' 个分片（' + (r.bytes / 1048576).toFixed(1) + 'MB）' : '暂无缓存可清');
            });
            return false;
        }
    });
    // 开关语义是「开 = 允许网页自动播放」，配置项同名；默认关
    items.push({
        label: '网页视频自动播放',
        sub: '关掉后站点播放器不再一进页面就起播，等你点播放',
        switch: true,
        on: !!VV.cfg.pageAutoplay,
        act: function () {
            VV.cfg.pageAutoplay = !VV.cfg.pageAutoplay;
            vvSet('pageAutoplay', VV.cfg.pageAutoplay);
            if (VV.cfg.pageAutoplay) { try { vvApRestorePreload(); } catch (e0) {} }
            vvToast('网页自动播放已' + (VV.cfg.pageAutoplay ? '开启' : '关闭'));
            return false;
        }
    });
    // 「画面」组按实际内容决定是否出现：直链 mp4 既没有档位也没有音轨，
    // 先推表头会留下一个空分组
    var visual = [];
    if (act.hls && act.levels && act.levels.length > 1) {
        visual.push({
            label: '画质：' + (act.qIndex === undefined ? (act.qAutoHeight ? '自动·' + act.qAutoHeight + 'P' : '自动') : (act.levels[act.qIndex].height ? act.levels[act.qIndex].height + 'P' : ('线路' + (act.qIndex + 1)))),
            icon: 'gear',
            act: function () {
                vvQualityMenu();
                return true;
            }
        });
    }
    if (act.hls && act.audioTracks && act.audioTracks.length > 1) {
        var ai = act.hlsInst && typeof act.hlsInst.audioTrack === 'number' ? act.hlsInst.audioTrack : act.audioIndex;
        visual.push({
            label: '音轨：' + vvAudioLabel(act.audioTracks[ai] || act.audioTracks[0], ai),
            icon: 'gear',
            act: function () {
                vvAudioMenu();
                return true;
            }
        });
    }
    if (act.hls && act.subTracks && act.subTracks.length) {
        var si = act.hlsInst && typeof act.hlsInst.subtitleTrack === 'number' ? act.hlsInst.subtitleTrack : -1;
        visual.push({
            label: '字幕：' + (si >= 0 ? vvSubLabel(act.subTracks[si], si) : '关闭'),
            icon: 'gear',
            act: function () {
                vvSubtitleMenu();
                return true;
            }
        });
    }
    if (act.item && act.item.type === 'HLS') {
        var eng = VV.cfg.hlsEngine || 'auto';
        var engLabel = eng === 'native' ? '系统原生' : (eng === 'hlsjs' ? 'hls.js' : '自动');
        visual.push({
            label: 'HLS 内核：' + engLabel,
            sub: '点按切换',
            icon: 'gear',
            act: function () {
                var next = eng === 'auto' ? 'native' : (eng === 'native' ? 'hlsjs' : 'auto');
                if (next === 'native' && !vvCanNativeHls()) {
                    vvToast('系统 WebView 不支持原生 HLS', true);
                    return false;
                }
                VV.cfg.hlsEngine = next;
                vvSet('hlsEngine', next);
                var t = VID.currentTime || 0;
                vvToast('已切换 HLS 内核，重新加载…', true);
                vvLoadMedia(act.item);
                var onMeta = function () {
                    try { VID.removeEventListener('loadedmetadata', onMeta); } catch (eR) {}
                    try {
                        if (t > 0.5) {
                            if (act.hls) act.hls.startLoad(t);
                            VID.currentTime = t;
                        }
                    } catch (eS) {}
                };
                try { VID.addEventListener('loadedmetadata', onMeta); } catch (eA) {}
                return false;
            }
        });
    }
    if (visual.length) {
        items.push({ group: '画面' });
        items = items.concat(visual);
    }
    items.push({ group: '工具' });
    items.push({
        label: VV._mini ? '退出页内小窗' : '页内小窗（悬浮播放）',
        sub: '系统画中画不可用时也能边看边刷页面，可拖动',
        icon: 'pip',
        act: function () {
            vvMiniWindow(!VV._mini, 'direct');
            return false;
        }
    });
    items.push({
        label: '复制链接',
        icon: 'link',
        act: function () {
            if (act.item) { vvCopy(act.item.url); vvToast('已复制链接'); }
            return false;
        }
    });
    items.push({
        label: '下载此视频',
        icon: 'dl',
        act: function () {
            vvDownloadItem(act.item);
            return false;
        }
    });
    items.push({
        label: '导出 / 复制链接',
        sub: '生成带 Referer 的 .m3u，外部播放器可直接打开',
        icon: 'link',
        act: function () {
            vvShareOpen(act.item);
            return false;
        }
    });
    items.push({
        label: '用外部播放器播放',
        sub: '独立进程解码，可和多页播放并行',
        icon: 'play',
        act: function () {
            var ok = vvOpenExternal(act.item);
            vvToast(ok ? '已唤起系统选择器，选 VLC / MX 等即可' : '无法唤起外部应用，请用「导出 / 复制链接」导出 .m3u', true);
            return false;
        }
    });
    items.push({
        label: '复制播放诊断',
        icon: 'gear',
        act: function () {
            var txt = vvDiagText();
            vvCopy(txt);
            var q = null;
            try { q = VID.getVideoPlaybackQuality && VID.getVideoPlaybackQuality(); } catch (eQ) {}
            var drop = q && q.totalVideoFrames ? (q.droppedVideoFrames / q.totalVideoFrames * 100).toFixed(1) + '%' : '?';
            vvToast('诊断已复制 · 缓冲 ' + vvBufAhead().toFixed(1) + 's · 丢帧 ' + drop, true);
            return false;
        }
    });
    items.push({
        label: '重建播放实例',
        sub: '解码失败或卡死时重建，进度保留',
        icon: 'gear',
        act: function () {
            vvRebuildMedia();
            return false;
        }
    });
    vvSheetShow(items);
}

function vvSaveProgressField() {
    try {
        var m = vvGetProgressMap();
        m[VV.active.key] = {
            t: (m[VV.active.key] && m[VV.active.key].t) || (VID.currentTime || 0),
            d: VID.duration || 0,
            s: VV.active.skipS,
            e: VV.active.skipE,
            u: Date.now()
        };
        vvSaveProgressMap(m);
    } catch (e) {}
}

function vvBuildQualityMenu(levels, hlsInst) {
    if (!VV.active) return;
    VV.active.levels = levels;
    VV.active.hlsInst = hlsInst;
    try {
        if (hlsInst && hlsInst.currentLevel >= 0 && levels[hlsInst.currentLevel] && levels[hlsInst.currentLevel].height) {
            VV.active.qAutoHeight = levels[hlsInst.currentLevel].height;
        }
    } catch (eL) {}
    vvUpdateSpeedChip();
}

function vvQualityMenu() {
    try {
        var act = VV.active;
        if (!act || !act.levels) return;
        var items = [{
            label: '自动（自适应）',
            sub: '按带宽在档位间平滑切换',
            on: act.qIndex === undefined,
            act: function () {
                // 用 nextLevel 而不是 currentLevel：后者会立刻 flush 缓冲重拉，
                // 弱网下切档瞬间必卡 2~5 秒；nextLevel 等到下个分片边界平滑切。
                try { act.hlsInst.nextLevel = -1; } catch (e) {}
                act.qIndex = undefined;
                act.qAutoHeight = 0;
                vvToast('画质 自动');
                vvBuildQualityMenu(act.levels, act.hlsInst);
                return false;
            }
        }];
        act.levels.forEach(function (lv, idx) {
            items.push({
                label: vvLevelLabel(lv, idx),
                on: act.qIndex === idx,
                act: function () {
                    try { act.hlsInst.nextLevel = idx; } catch (e2) {}
                    act.qIndex = idx;
                    act.qAutoHeight = lv.height || 0;
                    vvToast('画质 ' + vvLevelLabel(lv, idx) + '（下一段生效）');
                    vvBuildQualityMenu(act.levels, act.hlsInst);
                    return false;
                }
            });
        });
        vvSheetShow(items);
    } catch (e) {}
}

function vvAudioMenu() {
    try {
        var act = VV.active;
        if (!act || !act.audioTracks || act.audioTracks.length < 2) return;
        var cur = act.hlsInst && typeof act.hlsInst.audioTrack === 'number' ? act.hlsInst.audioTrack : act.audioIndex;
        var items = act.audioTracks.map(function (tr, idx) {
            return {
                label: vvAudioLabel(tr, idx),
                on: cur === idx,
                act: function () {
                    try { act.hlsInst.audioTrack = idx; } catch (eA) {}
                    act.audioIndex = idx;
                    vvToast('音轨 ' + vvAudioLabel(tr, idx));
                    return false;
                }
            };
        });
        vvSheetShow(items);
    } catch (e) {}
}

function vvSubLabel(tr, idx) {
    var nm = tr && (tr.name || tr.lang) ? (tr.name || tr.lang) : ('字幕 ' + (idx + 1));
    return String(nm).slice(0, 24);
}

// 选轨统一入口：标记用户已明确选过（之后清单再发 SUBTITLE_TRACKS_UPDATED 不再压回关闭）；
// 关闭时 hls.js 的 subtitleTrack=-1 并不会把 TextTrack 的 mode 从 showing 摘下来
// （原生渲染只管自己选中的那轨），这里手动把所有轨置回 disabled。
function vvSubPick(idx) {
    try {
        var act = VV.active;
        if (!act || !act.hlsInst) return;
        act._subUserPick = true;
        try { act.hlsInst.subtitleTrack = idx; } catch (e0) {}
        if (idx < 0 && typeof VID !== 'undefined' && VID) {
            try {
                var tts = VID.textTracks;
                for (var i = 0; i < tts.length; i++) tts[i].mode = 'disabled';
            } catch (e1) {}
        }
    } catch (e2) {}
}

// 字幕选轨：hls.js 原生渲染（renderTextTracksNatively 默认开）——选中轨的
// TextTrack.mode 会变成 showing，WebView 直接把 cue 画在视频上，我们不做自绘层。
// 默认关闭（-1）；只对 hls.js 内核生效，原生 HLS 内核的字幕由系统接管。
function vvSubtitleMenu() {
    try {
        var act = VV.active;
        if (!act || !act.subTracks || !act.subTracks.length) return;
        var cur = act.hlsInst && typeof act.hlsInst.subtitleTrack === 'number' ? act.hlsInst.subtitleTrack : -1;
        var items = [{
            label: '关闭字幕',
            on: cur < 0,
            act: function () {
                vvSubPick(-1);
                vvToast('字幕 已关闭');
                return false;
            }
        }];
        act.subTracks.forEach(function (tr, idx) {
            items.push({
                label: vvSubLabel(tr, idx),
                on: cur === idx,
                act: function () {
                    vvSubPick(idx);
                    vvToast('字幕 ' + vvSubLabel(tr, idx));
                    return false;
                }
            });
        });
        vvSheetShow(items);
    } catch (e) {}
}
