// OPFS 播放缓存：把 hls.js 下载过的媒体分片存进 Origin Private File System，
// 同 URL 再播直接命中缓存、不发网络请求。重复观看 / 弱网回看 / 换页面回播
// 都是直接从磁盘读，起播与 seek 的网络等待直接消失。
//
// 设计要点：
// - 只缓存媒体分片（fLoader 只接 fragment 加载），清单每次照常拉——直播轮换、
//   防盗链地址轮换、码率表变更都不受缓存干扰。
// - key = host + path + 「决定内容的 query 参数」（刻意丢掉一次性 token / 签名 /
//   时间戳：分片 URL 的 query 常带这些，留着它们缓存永远命不中）；byte-range 分片
//   （fMP4 常见的 EXT-X-BYTERANGE）再拼上 range 区间，同一个 m4s 文件的不同段各存各的。
//   注意不能用 vvVideoKey（那是续播进度的语义归并 key，会把整个视频的所有
//   分片归并成一个 key）。
//   **整条 query 全丢掉是错的**（v1.0.3 及以前就是这么写的）：那等于假设「同一
//   host+path 的分片内容永远不变」。CDN 复用同一路径、只换 query 里的集号 / 资源 id
//   时，换集会命中上一集的分片——轻则「下一集播出来还是上一集」，重则分片序列对不上
//   直接解码失败。现在只丢「看起来是一次性凭证」的参数，其余原样进 key：
//   宁可少命中，也不能把错的内容喂给播放器。
// - AES-128/SAMPLE-AES 加密流照样缓存：loader 拿到的本来就是密文分片，
//   hls.js 命中后照常解密，key 请求走 manifest loader 不受影响。
// - 写缓存 fire-and-forget：绝不阻塞播放链路，写失败静默（配额满了就走驱逐）。
// - LRU 驱逐：总量超上限后按最近命中时间删到 80%。索引存目录内 index.json，
//   启动时与目录实际文件对账，孤儿/悬空条目互删，进程被杀也不留脏数据。

var VV_OPFS_DIR = 'vv-cache';
var VV_OPFS_INDEX = 'index.json';
var VV_OPFS_MAX = 512 * 1024 * 1024;   // 容量上限，超出 LRU 删到 80%
var VV_OPFS_EVICT_TO = 0.8;

var vvOpfs = {
    supported: false,   // 环境支持 OPFS（探测过）
    ready: false,       // root 与索引已就绪
    root: null,
    index: null,        // Map(key -> {f, k, size, at})
    bytes: 0,
    hits: 0,
    misses: 0,
    writes: 0,
    errors: 0,
    _saving: null,      // index.json 的防抖定时器
    _inner: null        // hls.js 默认 loader 构造器（vvLoadHls 里注入）
};

function vvOpfsEnabled() {
    return vvOpfs.supported && VV.cfg.opfsCache !== false;
}

// djb2 变体：文件名要落在合法字符里，碰撞由索引里的 key 原文校验兜底
function vvOpfsHash(str) {
    var h = 5381;
    for (var i = str.length - 1; i >= 0; i--) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
    return h.toString(36) + '_' + str.length.toString(36);
}

// 哪些 query 参数是「一次性凭证」：token / 签名 / 时间戳 / 会话。
// **只按参数名判**。v1.0.5 曾加过一层「按值判」（长串 / 十六进制 / 10~13 位数字），
// 方向是反的：大量站点的资源 id / 集号 id 本身就长这样（`?vid=<16 位 hex>`、
// `?id=<13 位数字>`、`?res=<40 位 base64>`），把它们当凭证丢掉，两段不同内容就会
// 共用一个 key —— 换集命中上一集的分片，正是这次改动要消灭的事故。
// 判错方向只有一种代价：多留一个参数 → 缓存少命中（安全）。拿不准就保留。
var VV_OPFS_VOLATILE_KEY = /^(?:token|access_token|auth|authorization|sign|signature|sig|expires?|exp|timestamp|ts|_t|_ts|_|rnd|random|nonce|md5|hmac|hash|secret|session|sid|clientip|ip|spm|from|share)$/i;

function vvOpfsVolatile(name, val) {
    if (VV_OPFS_VOLATILE_KEY.test(String(name || ''))) return true;
    var v = String(val === undefined || val === null ? '' : val);
    return !v;                                 // 空值不带信息
}

// 返回 null = 这个地址不适合缓存（上层当 MISS，且不写缓存）。
// 宁可整条放弃，也绝不「静默丢掉一部分参数」——那会让两个只在该参数上不同的地址
// 算出同一个 key，直接串片。
function vvOpfsKey(url, rangeStart, rangeEnd) {
    var k;
    try {
        var u = new URL(url);
        // host（含端口）：hostname 会把 :8080 / :9090 的两个站点归成一个 key
        k = u.host.replace(/^www\./, '') + (u.pathname || '');
        var search = u.search ? u.search.slice(1) : '';
        if (search) {
            var parts = search.split('&');
            if (parts.length > 24) return null;      // 参数太多：不猜，放弃缓存
            var keep = [], names = {}, dup = false;
            for (var i = 0; i < parts.length; i++) {
                if (!parts[i]) continue;
                var eq = parts[i].indexOf('=');
                var nm = eq < 0 ? parts[i] : parts[i].slice(0, eq);
                var vl = eq < 0 ? '' : parts[i].slice(eq + 1);
                if (vvOpfsVolatile(nm, vl)) continue;
                if (names[nm]) dup = true;           // 同名重复参数：顺序敏感，不能排序归一
                names[nm] = 1;
                keep.push(nm + '=' + vl);
            }
            if (keep.length) k += '?' + (dup ? keep.join('&') : keep.sort().join('&'));
        }
    } catch (e) {
        // 解析失败（相对地址等）：原来的兜底是 split('?')[0]，等于整条 query 全丢，
        // 正是文件头判定为「v1.0.3 错写法」的行为，再叠 200 字符截断还会撞 key。
        return null;
    }
    if (rangeEnd > 0) k += '@' + rangeStart + '-' + rangeEnd;
    // 索引里每条都存完整 key（index.json），超长会撑大它；截断后补一个整条 URL 的哈希防碰撞
    if (k.length > 512) {
        var tail = '';
        try { tail = vvOpfsHash(String(url || '')); } catch (e2) { tail = String(k.length); }
        k = k.slice(0, 400) + '~' + tail;
    }
    return k;
}

function vvOpfsInit() {
    if (vvOpfs.ready) return Promise.resolve(true);
    // 重入保护：boot 时模块顶层已发起 init，cacheWait/__vv.cache 再调一次时
    // 若并发重跑，两个 init 会在「索引还没读进来」的空 Map 上跑对账，
    // 把已落盘的分片文件当孤儿删光（真修过：桌面验证里新页面 entries=0 就是它）。
    if (vvOpfs._initing) return vvOpfs._initing;
    if (!self.navigator || !self.navigator.storage || !self.navigator.storage.getDirectory) {
        vvOpfs.supported = false;
        return Promise.resolve(false);
    }
    vvOpfs._initing = self.navigator.storage.getDirectory().then(function (root) {
        var dir = null;
        return root.getDirectoryHandle(VV_OPFS_DIR, { create: true }).then(function (d) {
            dir = d;
            vvOpfs.root = dir;
            return vvOpfsLoadIndex(dir);
        }).then(function (hasIndex) {
            return vvOpfsReconcile(dir, hasIndex);
        }).then(function () {
            vvOpfs.supported = true;
            vvOpfs.ready = true;
            // 尽量申请持久化存储：best-effort，WebView 上多半拿不到，拿到就更稳
            try { self.navigator.storage.persist && self.navigator.storage.persist(); } catch (eP) {}
            return true;
        });
    }).catch(function (e) {
        vvOpfs.errors++;
        vvOpfs.supported = false;
        vvOpfs.ready = false;
        return false;
    }).then(function (r) {
        vvOpfs._initing = null;
        return r;
    });
    return vvOpfs._initing;
}

function vvOpfsLoadIndex(dir) {
    return dir.getFileHandle(VV_OPFS_INDEX).then(function (fh) {
        return fh.getFile().then(function (f) {
            if (!f.size) { vvOpfs.index = new Map(); return true; }
            return f.arrayBuffer().then(function (buf) {
                try {
                    var arr = JSON.parse(new TextDecoder().decode(buf));
                    vvOpfs.index = new Map(arr);
                    var n = 0;
                    arr.forEach(function (en) { n += en.size || 0; });
                    vvOpfs.bytes = n;
                } catch (eJ) { vvOpfs.index = new Map(); }
                return true;
            });
        });
    }).catch(function (e) {
        // 没有 index.json（首次）或读不了：空索引起步；
        // hasIndex=false 让对账【不删孤儿】——读到失败不该毁掉磁盘上还能用的缓存
        vvOpfs.index = new Map();
        return false;
    });
}

// 索引与目录对账：目录里不在索引的文件、索引里指向不存在文件的条目，都清掉。
// onlyIfIndexed=true（index.json 确实读到了）才删孤儿文件；
// 索引读失败时只修索引不删文件，等下次保存索引后自然对齐。
function vvOpfsReconcile(dir, onlyIfIndexed) {
    var seen = new Map();   // fileName -> size
    return new Promise(function (resolve) {
        var iter = dir.entries();
        var step = function () {
            iter.next().then(function (r) {
                if (r.done) return resolve(seen);
                var name = r.value[0];
                if (name !== VV_OPFS_INDEX) {
                    r.value[1].getFile().then(function (f) {
                        seen.set(name, f.size);
                    }).catch(function () {}).then(step, step);
                } else {
                    step();
                }
            }).catch(function () { resolve(seen); });
        };
        step();
    }).then(function (seen) {
        var idx = vvOpfs.index;
        var dropFiles = [];
        idx.forEach(function (en, key) {
            if (seen.has(en.f)) { en.size = seen.get(en.f); seen.delete(en.f); }
            else dropFiles.push(key);
        });
        dropFiles.forEach(function (key) { idx.delete(key); });
        // 目录里的孤儿文件（索引丢了但文件还在）：只在索引可信时删，别占配额
        var kills = [];
        if (onlyIfIndexed) {
            seen.forEach(function (_sz, name) { kills.push(dir.removeEntry(name).catch(function (e) {})); });
        }
        // 对账后重算总量
        var total = 0;
        idx.forEach(function (en) { total += en.size || 0; });
        vvOpfs.bytes = total;
        return Promise.all(kills).then(function () {
            if (dropFiles.length || kills.length) vvOpfsSaveIndex(0);
        });
    });
}

function vvOpfsSaveIndex(delayMs) {
    if (!vvOpfs.root || !vvOpfs.index) return;
    if (vvOpfs._saving) { clearTimeout(vvOpfs._saving); vvOpfs._saving = null; }
    vvOpfs._saving = setTimeout(function () {
        vvOpfs._saving = null;
        try {
            var arr = [];
            vvOpfs.index.forEach(function (en, key) { arr.push([key, en]); });
            vvOpfs.root.getFileHandle(VV_OPFS_INDEX, { create: true }).then(function (fh) {
                return fh.createWritable().then(function (w) {
                    return w.write(new TextEncoder().encode(JSON.stringify(arr))).then(function () {
                        return w.close();
                    });
                });
            }).catch(function (e) { vvOpfs.errors++; });
        } catch (eS) { vvOpfs.errors++; }
    }, delayMs === 0 ? 0 : 2000);
}

function vvOpfsGet(key) {
    var en = vvOpfs.index.get(key);
    if (!en) return Promise.resolve(null);
    return vvOpfs.root.getFileHandle(en.f).then(function (fh) {
        return fh.getFile();
    }).then(function (f) {
        if (f.size !== en.size) throw new Error('size-mismatch');
        return f.arrayBuffer();
    }).then(function (buf) {
        en.at = Date.now();          // 命中即刷新 LRU 时间
        vvOpfsSaveIndex(2000);
        return buf;
    }).catch(function (e) {
        // 悬空条目：文件被系统清了或对账没跑到，删条目当 MISS
        vvOpfs.index.delete(key);
        vvOpfs.bytes -= en.size || 0;
        return null;
    });
}

function vvOpfsPut(key, data) {
    if (!vvOpfsEnabled() || !vvOpfs.ready || !data || !data.byteLength) return;
    if (data.byteLength > VV_OPFS_MAX) return;   // 单片超过总上限的流不值得缓存
    try {
        var en = vvOpfs.index.get(key);
        if (en) { vvOpfs.bytes -= en.size || 0; } // 同 key 重下（token 换了之类），覆盖旧份
        var f = vvOpfsHash(key);
        vvOpfs.root.getFileHandle(f, { create: true }).then(function (fh) {
            return fh.createWritable().then(function (w) {
                return w.write(data).then(function () { return w.close(); });
            });
        }).then(function () {
            vvOpfs.index.set(key, { f: f, k: key, size: data.byteLength, at: Date.now() });
            vvOpfs.bytes += data.byteLength;
            vvOpfs.writes++;
            vvOpfsEvict();
            // put 是缓存的命脉：索引丢了磁盘上的分片就全废了，立即提交不等防抖
            // （页面在防抖窗口内被关掉的话，createWritable 的原子提交会随页面一起
            // 被掐断，index.json 从未落地——分片文件还在但索引空了，缓存全作废。
            // 桌面验证里「新页面 entries=0」就是这个时序压出来的）。
            vvOpfsSaveIndex(0);
        }).catch(function (e) { vvOpfs.errors++; });
    } catch (eP) { vvOpfs.errors++; }
}

function vvOpfsEvict() {
    if (vvOpfs.bytes <= VV_OPFS_MAX) return;
    var list = [];
    vvOpfs.index.forEach(function (en, key) { list.push([key, en]); });
    list.sort(function (a, b) { return a[1].at - b[1].at; });   // 最久未命中在前
    var target = VV_OPFS_MAX * VV_OPFS_EVICT_TO;
    var kills = [];
    for (var i = 0; i < list.length && vvOpfs.bytes > target; i++) {
        var key = list[i][0], en = list[i][1];
        vvOpfs.bytes -= en.size || 0;
        vvOpfs.index.delete(key);
        kills.push(vvOpfs.root.removeEntry(en.f).catch(function (e) {}));
    }
    if (kills.length) vvOpfsSaveIndex(0);
}

function vvOpfsClear() {
    var n = vvOpfs.index ? vvOpfs.index.size : 0;
    var bytes = vvOpfs.bytes;
    if (!vvOpfs.ready) return Promise.resolve({ n: 0, bytes: 0 });
    var kills = [];
    vvOpfs.index.forEach(function (en) { kills.push(vvOpfs.root.removeEntry(en.f).catch(function (e) {})); });
    vvOpfs.index = new Map();
    vvOpfs.bytes = 0;
    vvOpfsSaveIndex(0);
    return Promise.all(kills).then(function () { return { n: n, bytes: bytes }; });
}

// ---- GM 兜底 loader ----
// 少数站点的 m3u8 清单 / 加密 key 带防盗链或跨域：页面里能播（站点自己的播放器走自家
// 后端或带 Referer 的请求），插件里 hls.js 默认的 XHR 会被 CORS 挡掉，表现就是
// 「一直转圈 / 一直显示 m3u8 加载中」。Via 的 GM_xmlhttpRequest 不受 CORS 限制、还能
// 显式带 Referer，正好补这个缺口。
//
// 做法刻意保守：**先照旧、失败再兜底**。第一次仍走 hls.js 默认 loader（绝大多数站点
// 行为完全不变），只有它把自身重试用完、最终 onError / onTimeout 时，才用 GM 通道再试
// 一次；没有脚本管理器（GM_xmlhttpRequest 不存在）或 GM 也失败，就原样把错误交回去。
//
// hls.js 1.x 的 loader 回调签名（与 vendor 一致，别照着旧文档写）：
//   onSuccess(response, stats, context, networkDetails)   response = {url, data, code}
//   onError(error, context, networkDetails, stats)
//   onTimeout(stats, context, networkDetails) / onAbort(stats, context, networkDetails)
//   onProgress(stats, context, data, networkDetails)
// hls.js 全链路的 stats 时间基是 performance.now()（清单刷新调度 `requestScheduled =
// stats.loading.start + …` 直接拿它和 performance.now() 比）。写 Date.now() 会差 8 个
// 数量级：直播清单的 setTimeout 被钳到约 24.8 天，再也不刷新；我们自己的 ETA 也会算出负数。
function vvNowP() {
    try { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }
    catch (e) { return Date.now(); }
}

var vvHlsBaseLoader = null;   // hls.js 默认 loader 构造器（vvOpfsSetInner 记下）

function vvGmFallbackLoader(cfg) {
    this._cfg = cfg;
    this._i = null;
    this._gm = null;
    this._dead = false;
    this._userAborted = false;   // 「用户/上层主动中止」，与内层 stats.aborted 不是一回事
    this._poll = 0;
    this.stats = {
        aborted: false, loaded: 0, retry: 0, total: 0, chunkCount: 0, bwEstimate: 0,
        loading: { start: 0, first: 0, end: 0 }, parsing: { start: 0, end: 0 }, buffering: { start: 0, first: 0, end: 0 }
    };
}

vvGmFallbackLoader.prototype._sync = function (stats) {
    if (!stats || this._dead) return;
    try {
        // 只升不降：abort() 刚置的 true 不能被内层「已终态 → aborted=false」覆盖回去，
        // 否则迟到的 GM onload 会通过守卫，给已中止的 load 发 onSuccess。
        if (stats.aborted) this.stats.aborted = true;
        this.stats.loaded = stats.loaded || 0;
        this.stats.total = stats.total || 0;
        this.stats.retry = stats.retry || 0;
        this.stats.bwEstimate = stats.bwEstimate || 0;
        this.stats.loading = stats.loading || this.stats.loading;
        this.stats.parsing = stats.parsing || this.stats.parsing;
        this.stats.buffering = stats.buffering || this.stats.buffering;
    } catch (e) {}
};

// 穿透两层 wrapper 拿最内层（真正的 XhrLoader）的 stats
vvGmFallbackLoader.prototype._deepStats = function () {
    var s = null, g = this._i, i = 0;
    while (g && i < 4) { if (g.stats) s = g.stats; g = g._i; i++; }
    return s;
};

// vendor 的 XhrLoader 下载过程中只改自己的 stats、从不回调 onProgress（onProgress 只在
// readyState 4 调一次），而 hls.js 把 frag.stats 指向我们这层 wrapper。不轮询抄回来，
// 飞行期间 loading.start / loaded 全是 0：hls.js 的放弃规则会把「已下 0 字节、已耗时 =
// performance.now()」当真（提前放弃分片、乱降档），我们自己的 ETA 也永远出不来。
vvGmFallbackLoader.prototype._startPoll = function () {
    var self = this;
    self._stopPoll();
    if (!self._i) return;
    self._poll = setInterval(function () {
        var s = self._deepStats();
        if (s) self._sync(s);
    }, 200);
};
vvGmFallbackLoader.prototype._stopPoll = function () {
    if (this._poll) { try { clearInterval(this._poll); } catch (e) {} this._poll = 0; }
};

vvGmFallbackLoader.prototype.load = function (context, lcfg, callbacks) {
    var self = this;
    // base loader 一次实例只能 load 一次（vendor 里 stats.loading.start 已置就 throw
    // "Loader can only be used once."）。hls.js 每次 load 都新建 loader 实例，正常不会二次
    // load；万一被复用，销毁旧内层重建，别让整条加载链断掉。
    if (self._i && self._i.stats && self._i.stats.loading && self._i.stats.loading.start) {
        try { self._i.destroy(); } catch (eD) {}
        self._i = null;
    }
    if (!self._i && vvHlsBaseLoader) {
        try { self._i = new vvHlsBaseLoader(self._cfg); } catch (e) { self._i = null; }
    }
    if (!self._i) { self._gmLoad(context, lcfg, callbacks, null); return; }
    self.stats.loading = { start: vvNowP(), first: 0, end: 0 };
    self._startPoll();
    try {
        self._i.load(context, lcfg, {
            onSuccess: function (resp, stats, ctx, nd) {
                self._stopPoll();
                self._sync(stats);
                if (callbacks.onSuccess) callbacks.onSuccess(resp, self.stats, ctx, nd);
            },
            onError: function (err, ctx, nd, stats) {
                self._stopPoll();
                self._sync(stats);
                // 判据必须是「上层主动中止」而不是内层 stats.aborted：vendor 的 readystatechange
                // 报错路径不调 abortInternal（aborted 保持 false，可以兜底），但 loadtimeout 是
                // **先 abortInternal 再 onTimeout**，超时必然把 aborted 置成 true —— 拿它当判据
                // 会让超时路径的兜底变成死代码（v1.0.5 的 bug，超时站点照样一直转圈）。
                if (self._dead || self._userAborted) {
                    if (callbacks.onError) callbacks.onError(err, ctx, nd, self.stats);
                    return;
                }
                self._gmLoad(context, lcfg, callbacks, err);
            },
            onTimeout: function (stats, ctx, nd) {
                self._stopPoll();
                self._sync(stats);
                if (self._dead || self._userAborted) {
                    if (callbacks.onTimeout) callbacks.onTimeout(self.stats, ctx, nd);
                    return;
                }
                self._gmLoad(context, lcfg, callbacks, null);
            },
            onAbort: function (stats, ctx, nd) {
                self._stopPoll();
                self._sync(stats);
                if (callbacks.onAbort) callbacks.onAbort(self.stats, ctx, nd);
            },
            onProgress: function (stats, ctx, data, nd) {
                self._sync(stats);
                if (callbacks.onProgress) callbacks.onProgress(self.stats, ctx, data, nd);
            }
        });
    } catch (eL) {
        // 内层 loader 直接抛（例如配置不合法）也照样走兜底，别把整条加载链打断
        self._stopPoll();
        try { if (self._i) self._i.destroy(); } catch (eD2) {}
        self._i = null;
        self._gmLoad(context, lcfg, callbacks, null);
    }
};

vvGmFallbackLoader.prototype._gmLoad = function (context, lcfg, callbacks, prevErr) {
    var self = this;
    var err = prevErr;
    function fail() {
        if (self._dead || self._userAborted) return;
        if (err && callbacks.onError) { callbacks.onError(err, context, null, self.stats); return; }
        if (!err && callbacks.onTimeout) { callbacks.onTimeout(self.stats, context, null); return; }
        if (callbacks.onError) callbacks.onError({ code: 0, text: 'gm-fallback-failed' }, context, null, self.stats);
    }
    if (typeof GM_xmlhttpRequest !== 'function' || !context || !context.url) { fail(); return; }
    var rt = context.responseType;
    // 'json'（content-steering 清单）不兜底：GM 通道拿不到可靠的已解析对象，乱喂会污染解析器
    if (rt && rt !== 'text' && rt !== 'arraybuffer') { fail(); return; }
    var headers = {};
    try {
        if (context.headers && typeof context.headers === 'object') {
            for (var hk in context.headers) {
                if (Object.prototype.hasOwnProperty.call(context.headers, hk)) headers[hk] = context.headers[hk];
            }
        }
    } catch (eH) {}
    if (!headers.Referer && !headers.referer) headers.Referer = location.href;
    if (context.rangeEnd > 0) headers.Range = 'bytes=' + (context.rangeStart || 0) + '-' + (context.rangeEnd - 1);
    var isBin = rt === 'arraybuffer';
    var t0 = vvNowP();
    self.stats.loading = { start: t0, first: 0, end: 0 };
    var opt = {
        method: 'GET',
        url: context.url,
        headers: headers,
        // 跟着 hls.js 自己的策略走（fragLoadPolicy / manifestLoadPolicy / keyLoadPolicy，
        // seek 期间还会放宽）；写死 20s 会让兜底路径的失败节奏和主路径对不上，
        // 看门狗与 _manifLoadingSince 的判据全被拉长。
        timeout: (lcfg && lcfg.timeout) || 20000,
        onload: function (r) {
            self._gm = null;
            if (self._dead || self._userAborted) return;
            var st = r && r.status;
            // 与 hls.js 默认 loader 保持一致：只认 2xx
            if (!(st >= 200 && st < 300)) {
                // GM 拿到了真实状态码：盖掉原始 XHR 错误（跨域被挡时多半是 code=0），
                // 否则失败卡片与看门狗永远只看到 0，判不出「源站拒绝（403）」。
                if (st) err = { code: st, text: (r && r.statusText) || 'gm-fallback' };
                fail();
                return;
            }
            var data = isBin ? r.response : (r.responseText !== undefined ? r.responseText : r.response);
            if (isBin ? !(data && data.byteLength) : (typeof data !== 'string')) { fail(); return; }
            var len = isBin ? data.byteLength : data.length;
            // Range 请求必须校验长度：服务端忽略 Range 返回整文件时，base XhrLoader 至少会
            // warn，我们不校验就会把整文件写进带 @start-end 后缀的缓存 key —— 持久化污染，
            // 之后每次命中都分片错位。
            if (isBin && context.rangeEnd > 0 && len !== context.rangeEnd - (context.rangeStart || 0)) { fail(); return; }
            var t1 = vvNowP();
            if (t1 <= t0) t1 = t0 + 1;
            self.stats.loaded = self.stats.total = len;
            self.stats.loading = { start: t0, first: t0, end: t1 };
            self.stats.bwEstimate = Math.round(8000 * len / (t1 - t0));
            try {
                callbacks.onSuccess({ url: (r && r.finalUrl) || context.url, data: data, code: st }, self.stats, context, null);
            } catch (eS) {}
        },
        onerror: function () { self._gm = null; fail(); },
        ontimeout: function () { self._gm = null; fail(); },
        onabort: function () { self._gm = null; }
    };
    if (isBin) opt.responseType = 'arraybuffer';
    try { self._gm = GM_xmlhttpRequest(opt); } catch (eG) { self._gm = null; fail(); }
};

vvGmFallbackLoader.prototype.abort = function () {
    this._userAborted = true;
    this.stats.aborted = true;
    this._stopPoll();
    if (this._i) { try { this._i.abort(); } catch (e) {} }
    if (this._gm) { try { this._gm.abort(); } catch (e2) {} this._gm = null; }
};

vvGmFallbackLoader.prototype.destroy = function () {
    this._dead = true;
    this._stopPoll();
    if (this._i) { try { this._i.destroy(); } catch (e) {} }
    if (this._gm) { try { this._gm.abort(); } catch (e2) {} this._gm = null; }
};

// hls.js 会用（都有 typeof / && 守卫，不补也不崩，但直播 ageHeader 恒 0 会让 CDN tune-in 失效）
vvGmFallbackLoader.prototype.getResponseHeader = function (name) {
    try { return this._i && this._i.getResponseHeader ? this._i.getResponseHeader(name) : null; } catch (e) { return null; }
};
vvGmFallbackLoader.prototype.getCacheAge = function () {
    try { return this._i && this._i.getCacheAge ? this._i.getCacheAge() : null; } catch (e) { return null; }
};

// ---- hls.js fragment loader 包装 ----
// 接口对齐 hls.js 1.7：实例必须有 stats（frag.stats 直接引用 loader 实例的 stats），
// load(context, config, callbacks)，abort()/destroy()。命中缓存时手工构造 stats
// （loading.start=first=end=命中时刻），回调走 setTimeout 异步化，保持与网络加载
// 相同的事件顺序（FRAG_LOADED 等看门狗字段照常翻转）。
function vvOpfsSetInner(hlsCtor) {
    try {
        var base = hlsCtor && hlsCtor.DefaultConfig && hlsCtor.DefaultConfig.loader;
        if (!base) return;
        vvHlsBaseLoader = base;
        // 分片未命中缓存时也要能走 GM 兜底（防盗链站点的分片同样会被 CORS 挡掉），
        // 所以内层不再是裸 XHR，而是带兜底的 wrapper
        vvOpfs._inner = vvGmFallbackLoader;
    } catch (e) {}
}

function vvOpfsFragLoader(cfg) {
    if (vvOpfs._inner) this._i = new vvOpfs._inner(cfg);
    this._dead = false;
    this._userAborted = false;
    this._poll = 0;
    this.stats = {
        aborted: false, loaded: 0, retry: 0, total: 0, chunkCount: 0, bwEstimate: 0,
        loading: { start: 0, first: 0, end: 0 }, parsing: { start: 0, end: 0 }, buffering: { start: 0, first: 0, end: 0 }
    };
}

vvOpfsFragLoader.prototype._syncStats = function (stats) {
    if (!stats || this._dead) return;
    try {
        if (stats.aborted) this.stats.aborted = true;   // 只升不降，别把 abort() 刚置的标志覆盖回去
        this.stats.loaded = stats.loaded || 0;
        this.stats.total = stats.total || 0;
        this.stats.retry = stats.retry || 0;
        this.stats.bwEstimate = stats.bwEstimate || 0;
        this.stats.loading = stats.loading || this.stats.loading;
        this.stats.parsing = stats.parsing || this.stats.parsing;
    } catch (eS) {}
};
vvOpfsFragLoader.prototype._deepStats = function () {
    var s = null, g = this._i, i = 0;
    while (g && i < 4) { if (g.stats) s = g.stats; g = g._i; i++; }
    return s;
};
vvOpfsFragLoader.prototype._startPoll = function () {
    var self = this;
    self._stopPoll();
    if (!self._i) return;
    self._poll = setInterval(function () {
        var s = self._deepStats();
        if (s) self._syncStats(s);
    }, 200);
};
vvOpfsFragLoader.prototype._stopPoll = function () {
    if (this._poll) { try { clearInterval(this._poll); } catch (e) {} this._poll = 0; }
};

vvOpfsFragLoader.prototype.load = function (context, lcfg, callbacks) {
    var self = this;
    var started = false;
    // 内层加载只允许发起一次：OPFS 读盘的 .then 与 .catch 都会走到这里，二次 load 会让 base
    // 抛 "Loader can only be used once."；而且异常发生在 .catch 回调里会变成 unhandled
    // rejection —— hls.js 收不到任何回调，分片 promise 永不 settle，看门狗只能等总超时。
    function startInner(wrap) {
        if (started) return;
        started = true;
        try {
            self._i.load(context, lcfg, wrap);
        } catch (eL) {
            self._stopPoll();
            if (callbacks && callbacks.onError) {
                try { callbacks.onError({ code: 0, text: 'loader-throw' }, context, null, self.stats); } catch (e2) {}
            }
        }
    }
    // 包一层回调：把内层的实时 stats 同步回 wrapper。hls.js 在 load() 时就把 frag.stats 指到
    // wrapper 的 stats（e.stats=h.stats），inner 回调参数里的 stats 只是参考值——不同步的话
    // 诊断的下载速率、ABR 的带宽估计和我们自己的 ETA 拿到的全是 0。
    function wrapCallbacks(putKey) {
        return {
            onSuccess: function (resp, stats, ctx, nd) {
                self._stopPoll();
                self._syncStats(stats);
                if (putKey) {
                    try {
                        var d = resp && resp.data;
                        // 写缓存前再校验一次 Range 长度（GM 通道已校验过一道，这里是双保险）：
                        // 整文件写进带 @start-end 的 key 会持久化污染缓存。
                        var lenOk = !(context.rangeEnd > 0) || !d || d.byteLength === context.rangeEnd - (context.rangeStart || 0);
                        // resp.data 的 ArrayBuffer 在 hls.js 开 worker 时会被 transfer 给 transmux
                        // worker（detach 后 byteLength=0）——异步写 OPFS 前必须在本同步栈里先复制
                        // 一份，否则写出去的是 0 字节文件，读回 size 校验失败、删条目重下，死循环。
                        if (lenOk && d && d.byteLength) vvOpfsPut(putKey, d.slice(0));
                    } catch (eP) {}
                }
                if (callbacks.onSuccess) callbacks.onSuccess(resp, self.stats, ctx, nd);
            },
            // hls.js 1.x 的签名是 (error, context, networkDetails, stats)，
            // 写成 (err, stats, ctx, nd) 会把 context 当 stats 同步，错误后诊断里的
            // 下载速率 / 字节数会被清成 0
            onError: function (err, ctx, nd, stats) { self._stopPoll(); self._syncStats(stats); if (callbacks.onError) callbacks.onError(err, ctx, nd, self.stats); },
            onTimeout: function (stats, ctx, nd) { self._stopPoll(); self._syncStats(stats); if (callbacks.onTimeout) callbacks.onTimeout(self.stats, ctx, nd); },
            onAbort: function (stats, ctx, nd) { self._stopPoll(); self._syncStats(stats); if (callbacks.onAbort) callbacks.onAbort(self.stats, ctx, nd); },
            onProgress: function (stats, ctx, data, nd) { if (stats) self._syncStats(stats); if (callbacks.onProgress) callbacks.onProgress(stats, ctx, data, nd); }
        };
    }
    // 不走缓存的四种情况：没有内层 loader / 关掉缓存或未就绪 / 非 arraybuffer / key 认不出。
    // 注意**仍然要包一层同步 stats**：frag.stats 指向的是我们这层，裸透传 callbacks 会让
    // ETA 与速度统计恒为 0（用户关掉播放缓存后必然发生）。
    var noCache = !self._i || !vvOpfsEnabled() || !vvOpfs.ready || !context || context.responseType !== 'arraybuffer';
    var key = noCache ? null : vvOpfsKey(context.url, context.rangeStart, context.rangeEnd);
    if (noCache || !key) {
        if (!self._i) {
            if (callbacks && callbacks.onError) callbacks.onError({ code: 0, text: 'loader-missing' }, context, null, self.stats);
            return;
        }
        self.stats.loading = { start: vvNowP(), first: 0, end: 0 };
        self._startPoll();
        startInner(wrapCallbacks(null));
        return;
    }
    // 磁盘读取的真实耗时直接喂给 stats：诊断面板的「下载速率」按分片字节/耗时算，
    // 命中缓存时耗时应计入磁盘读——给 0ms 会让诊断输出 NaN，也给 ABR 一个
    // 如实（命中即快）的带宽样本。时间基必须是 performance.now()，与 hls.js 一致。
    var t0 = vvNowP();
    vvOpfsGet(key).then(function (buf) {
        if (self._dead || self._userAborted) return;
        if (buf) {
            vvOpfs.hits++;
            var t1 = vvNowP();
            if (t1 <= t0) t1 = t0 + 1;
            self.stats.loaded = self.stats.total = buf.byteLength;
            self.stats.loading = { start: t0, first: t0, end: t1 };
            setTimeout(function () {
                if (self._dead || self._userAborted) return;
                try { callbacks.onSuccess({ url: context.url, data: buf }, self.stats, context, null); } catch (eH) {}
            }, 0);
        } else {
            vvOpfs.misses++;
            self.stats.loading = { start: vvNowP(), first: 0, end: 0 };
            self._startPoll();
            startInner(wrapCallbacks(key));
        }
    }).catch(function (e) {
        vvOpfs.errors++;
        if (self._dead || self._userAborted) return;
        self.stats.loading = { start: vvNowP(), first: 0, end: 0 };
        self._startPoll();
        startInner(wrapCallbacks(key));
    });
};
vvOpfsFragLoader.prototype.abort = function () {
    this._userAborted = true;
    this.stats.aborted = true;
    this._stopPoll();
    if (this._i) { try { this._i.abort(); } catch (e) {} }
};
vvOpfsFragLoader.prototype.destroy = function () {
    this._dead = true;
    this._stopPoll();
    if (this._i) { try { this._i.destroy(); } catch (e) {} }
};
vvOpfsFragLoader.prototype.getResponseHeader = function (name) {
    try { return this._i && this._i.getResponseHeader ? this._i.getResponseHeader(name) : null; } catch (e) { return null; }
};
vvOpfsFragLoader.prototype.getCacheAge = function () {
    try { return this._i && this._i.getCacheAge ? this._i.getCacheAge() : null; } catch (e) { return null; }
};

try { vvOpfsInit(); } catch (eOI) {}

// 页面隐藏/关闭前把还没落盘的索引刷出去（防抖窗口内被掐的兜底）
try {
    self.addEventListener('pagehide', function () { try { vvOpfsSaveIndex(0); } catch (ePH) {} });
    self.addEventListener('visibilitychange', function () {
        if (self.document && self.document.visibilityState === 'hidden') {
            try { vvOpfsSaveIndex(0); } catch (eVC) {}
        }
    });
} catch (eLS) {}
