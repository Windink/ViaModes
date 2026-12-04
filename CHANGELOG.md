# 变更记录

本文件记录每个版本改了什么。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，  
版本号遵循语义化版本控制（SemVer，`主.次.修订`）：主版本号 = 破坏性变更、次版本号 = 向后兼容的新功能、修订号 = 修复/重构/文档。`@version` 由 `build.mjs` 在构建时按产物哈希与 CHANGELOG「未发布」段自动递增（Via 的更新判断依赖 `@version`，所以产物一变版本必变）。`node build.mjs` 可用 `--major/--minor/--patch` 显式定档、`--dry-run` 预演。

## 记录规则

1. **每次改动先在下面「未发布」段写一条**，说清「改了什么、为什么改」，不要只写「优化」「修复」。
2. 分类用 `### 新增 / ### 变更 / ### 修复 / ### 移除 / ### 测试`，按需选用。
3. **一条记录 = 一件事，不是一个版本号**：几次改动可以合并成一条，跨过的版本号自动写成区间  
   `## v0.1.53–v0.1.55 — 日期`。区间内的版本都算已记录。
4. **开发一个功能过程中，因自己改错、真机验证不通过而反复构建产生的版本递增，一律不单独成条**。  
   这类版本只是同一件事的返工，把最终结论合并写进这条记录即可；不要在条目里写「承接上一版」  
   「构建多走了一版」这种过程性说明——它对人没用，只会让记录看起来像流水账。  
   只有**功能本身不同**（哪怕同一天发），才拆成两条。记录写的是「最后交付了什么」，  
   不是「我改了几次」；过程中想记的坑写进 README 或 `scripts/` 注释，那里才是给后来人的地方。
5. 跑 `node build.mjs` 时，「未发布」段会被**自动定版**为 `## v当前版本 — 日期`（跨版则写成区间），  
   并在顶部补一个空的「未发布」段。定版不看本次构建有没有升版本，所以「先 build 后补记」也能自愈。  
   升哪位（major / minor / patch）由「未发布」段内容与 `--major/--minor/--patch` 开关决定：  
   `### 新增` → minor（新功能），`### 移除` 或含 `BREAKING`/`破坏性` → major（破坏性），其余 → patch（修复/重构/文档）。
6. 「未发布」为空、当前版本又没有条目覆盖时，`build.mjs` 会打印 `!!! CHANGELOG 漏记 !!!`，  
   而且每次构建都提醒，直到补上——这就是漏记。
7. 只改文档、注释、测试断言也算改动，同样要记一行。

## 未发布

## v1.0.7 — 2026-12-04

### 测试
- 起播看门狗的 403 断言改为「近期 4xx 且没有字节到账才判死」，并补一条「近期 4xx 但仍有字节
  到账照常续命」：旧断言把看门狗按粘性状态码直接判死的行为写死了，而那正是弱网下 12s 误弹
  「这个视频源播不了」的根因。
- 选集验证改为断言「媒体直链优先于页面跳页」（原地换源更快），并补一条「只有页面组认出当前集
  时仍记下一集跳页地址」，避免换优先级后页面取页这条路径失去覆盖。
- `scripts/mumu-timeout-fallback.mjs` 补上 dist / 页面版本一致性校验与非零退出码，失败时不再被
  自动化当成通过；用法注释改回正式脚本路径。
- 跨页取页链路在 `VV._nextDiag` 留滚动诊断（取页 / 解析 / 探测 / 换源各一步），片尾连播测试台
  在失败时上报：原来只给一条 toast，真机上判不出断在哪一环。
- 片尾连播测试台的第 3 集片源路径从 `/e2e/media/flower.mp4` 改成实际存在的 `/e2e/flower.mp4`：
  原路径取页能解析出地址，但探测 404，会伪装成「原地换集没生效」。

## v1.0.6 — 2026-12-04

### 修复
- 「下一集」的媒体兜底不再把扩展名里的数字当集号：原来用 `vvNumInfo` 取路径里最后一段数字，
  `ep1.mp4` 读成 4、`x.m3u8` 读成 8，探测的是 `ep1.mp5` / `x.m3u9`，必然 404、按钮永远不出现。
  现在与选集表共用同一套三档解析（query 白名单 → 文件名主干 → 纯数字路径段），并在该位置 +1、
  保留零填充宽度。
- 选集模板不再按「路径段长度 ≥ 8」把同一部剧劈成两组：`ep1.mp4` 与 `ep10.mp4` 原来落在两个模板，
  12 集剧只显示 1-9 或 10-12 其中一组，播到第 9 集「下一集」就消失。现在同时算「ID 模板」与
  「数字模板」取成员更多的那组，央视网式随机 VID 仍归一组。
- 「下一集」候选按优先级逐个试到成功（原来只试第一条，后两条是死代码）；页面兜底必须判方向
  （`li.num === pi.num + 1`），末集不会再挑出上一集；认出当前集且表里没有更大集号时直接收手，
  不再往下猜出「上一集」或一条不存在的地址。
- 认出当前集后优先用嗅探直链换源：原来 page 恒优先于 media 且命中不到时不回退，白白丢掉能
  原地换集、不用取回那一页 HTML 的机会。
- 原地换集不再泄漏 hls.js 实例：`openPlayer` 原来先换掉 `VV.active` 再调 `vvKillMedia`，而它读的是
  新对象（`hls` 还是 null），旧实例既不 `stopLoad` 也不 `detachMedia`/`destroy`——继续后台拉分片、
  Worker 不释放，两个实例还会同时监听同一个 `<video>`。现在在换引用之前先销毁。
- 原地换集的重扫定时器挂到 `VV._epGoTimer` 并带世代令牌：`openPlayer` / `closePlayer` / 关选集面板
  都会收掉它，窗口内用户关掉播放器后不会再被它把播放器弹回来，连点多个集也不会叠加定时器。
- 换集候选判据从「URL 不在切集前的快照里」改成「不是当前正在播的那条」：站点预载了全部集地址、
  或 A→B→A 回看上一集时原来恒报「页面没吐出新的视频地址」；认不出集号时至少跑满两轮，
  避免第一轮扫到的广告 / 预览 mp4（rank 优先于 HLS）抢先。
- GM 兜底在「请求超时」这条路上原本是死代码：vendor 的 `loadtimeout` 先 `abortInternal()` 再回调
  `onTimeout`，而 `abortInternal` 会把 `stats.aborted` 置成 true，包装层拿它当「用户主动中止」的
  判据必然短路，只有 HTTP 错误 / CORS 才会兜底——而超时正是「一直转圈」最典型的形态。
  现在改用独立的中止标志。
- loader 的 `stats.aborted` 改成只升不降：原来内层回调会把 `abort()` 刚置的标志覆盖回 false，
  迟到的 GM 响应会通过守卫，给已中止的加载发 `onSuccess`，hls.js 状态机错乱。
- loader 的时间基统一成 `performance.now()`：GM 路径与 OPFS 命中路径原来写 `Date.now()`，与 hls.js
  差 8 个数量级——直播清单的刷新调度（`requestScheduled = stats.loading.start + …`）会被钳到约
  24.8 天再也不刷新，我们自己的 ETA 也会算出负数。
- 分片加载期间把内层 stats 轮询抄回 wrapper：vendor 的 XhrLoader 下载中只改自己的 stats、从不回调
  `onProgress`，而 `frag.stats` 指向 wrapper，飞行期间 `loading.start` / `loaded` 恒为 0——hls.js 的
  放弃规则会把「已下 0 字节、已耗时 = performance.now()」当真而提前放弃分片，ETA 与速度统计也全废
  （桌面慢资源场景那 2 项 ETA 断言失败就是它）。关掉播放缓存的早退分支同样包上这一层。
- OPFS 缓存 key 只按参数名丢一次性凭证：原来按值判（长度 ≥32 / 16 位以上十六进制 / 10~13 位数字）
  会把资源 id 与集号 id 一起丢掉（`?vid=<16 位 hex>`、`?id=<13 位数字>`、`?res=<40 位 base64>`），
  两段不同内容共用一个 key 就是串片；query 超过 24 个参数或 URL 解析失败时改为整条放弃缓存，
  不再静默丢一部分参数。
- GM 兜底不再吞掉真实状态码（原来报的是原始 XHR 错误，跨域被挡时多半是 code=0，失败卡片与看门狗
  判不出「源站拒绝」）；超时时间改跟 hls.js 自己的 loadPolicy；对 Range 响应做长度校验——
  否则服务端忽略 `Range` 返回整文件时会把整文件写进带 `@start-end` 的 key，持久化污染缓存。
- 起播看门狗不再把一次 4xx 当成整条流已死：`_lastHttpCode` 是粘性值、只在非致命错误里写且成功后
  不清零，原来起播阶段任意一个 4xx（变体探测、加密 key、某个分片）就会强制 `flow=0` 并弹
  「这个视频源播不了」。现在要求 3 秒内出现过 4xx 且期间没有任何字节到账；音轨 / 字幕清单的 4xx
  不再连坐，fatal 的状态码也会落账。
- 嗅探不再收录 4xx/5xx 的死地址（站点换集时并发探测多条线路，404/403 原来照样进列表并按 URL
  去重占位）；`vvResolve` 提到 responseType 守卫之前，站点用 arraybuffer / blob 拉走的 m3u8 现在能
  登记；播放态挂起时跳过 body 读取与正文扫描，把 CPU 让给解码。
- 接口直接返回清单文本、URL 不带 `.m3u8` 且 Content-Type 是 text/plain / application/json 的源现在
  能认出来：靠 body 魔数 `#EXTM3U` / `#EXT-X-` 前缀确证（放宽扩展名或 Content-Type 一定误报）。
- `vvScanText` 预检改成大小写不敏感的单趟匹配，并先解开 `https:\/\/…` 的转义斜杠；`vvResolve` 的
  地址长度上限 2048 → 8192（多参数 token / 嵌套签名地址原来整条被丢）；`VV.items` 满 60 条时改为
  淘汰 rank 最差里最旧的一条（原来新条目插到末尾会立刻被自己 pop 掉）；`vvLooksLikeAudioHls`
  不再把 `aac` 段与 `audio-video` 合流段判成纯音轨。

### 变更
- 片尾自动连播改走与手动「下一集」同一条路（`vvNextFromPage` 原地换集 / 替点 JS 切集元素），
  不再 `location.href` 跳页；`nextEp.kind === 'el'` 原来完全不处理，现在也会自动接。
  `scripts/mumu-autonext.mjs` 与 `e2e/autonext-android.html` 的断言同步改成「地址栏不变 +
  片源换成下一集 + `_curEp` 正确」。
- OPFS 缓存 key 改用 `host`（含端口，原来用 `hostname` 会把不同端口归成一个 key）；同名重复参数
  不再排序归一（顺序敏感的服务端会拿到不同内容）；key 超 512 字符时截断并补整条 URL 的哈希防碰撞。

### 测试
- 新增 `scripts/mumu-timeout-fallback.mjs`：对带 `Sec-Fetch-Mode` 的浏览器 XHR 挂住不回，逼 hls.js
  走超时路径，验证 GM 兜底在超时下生效（原有 A/B 只覆盖 CORS 快速失败）。

## v1.0.4–v1.0.5 — 2026-12-04

### 变更
- README 项目简介明确 ViaModes 是面向 Via 浏览器（Android）的插件集合，并补充当前视频嗅探播放器插件的用途与适用场景，便于从仓库定位实际能力；仅调整说明文档，不涉及功能代码。

### 修复
- 「下一集」不再跨集残留旧状态：按钮是全局单例，以前只在找到下一集时显示、失败路径从不收起，
  换到最后一集时按钮还挂着、点了只弹「没有检测到下一集」。现在换源时先收起、每次重算都从
  「没有下一集」开始，探测失败也会收起；异步探测（最长 9s）带令牌，**旧一集的探测结果晚回来
  不再写进新一集**——那正是「点下一集播出来是错的集」的直接原因。
- 选集表缺号时（第 3 集被下架，只有 1/2/4/5）「下一集」不再消失：取「比当前集大的最小集号」；
  站点用 JS 原地切集、元素上没有可跳地址的选集，现在也能作为「下一集」（替用户点一下再重嗅）。
- 原地换集后重新嗅探不再被播放态挂起：播放中 MutationObserver / 资源计时 / drain 三条路全是停的，
  原来只等 1.5s 扫一次 DOM，站点用 XHR 拉出来的新 m3u8 根本扫不到（真机表现「页面没吐出新的视频地址」）。
  现在开一个几秒的嗅探窗口并分多轮重扫，窗口一过立刻恢复挂起。
- 媒体分集不再按嗅探到达顺序编号：原来集号取不到就编成 `k + 1`，而嗅探是异步的，
  到达顺序和集号无关，「下一集」会指到随机一条。现在集号在 query 里（`?ep=3`）的地址能认出来，
  认不出就整条不收。
- OPFS 分片缓存 key 不再整条丢掉 query：原来假设「同一 host+path 的分片内容永远不变」，
  CDN 复用同一路径、只换 query 里的集号时，换集会命中上一集的分片（轻则「下一集播出来还是上一集」，
  重则分片序列对不上直接解码失败）。现在只丢一次性 token / 签名 / 时间戳，集号、清晰度这类
  决定内容的参数原样进 key——宁可少命中也不能喂错内容。key 格式变了，旧缓存条目不再命中，
  由 LRU 自然淘汰。
- 少数站点 m3u8 一直加载不出来：清单（主清单 / 子清单 / 音轨字幕清单）与加密 key 改走带 GM 兜底的
  loader——默认 XHR 先试（绝大多数站点行为不变），被 CORS / 防盗链挡掉再用 `GM_xmlhttpRequest`
  重试一次；分片未命中缓存时同样兜底。
- 换集后标题栏不再丢掉剧名：直链换源拿不到新一集的页面标题时，退回当前页面标题并剥掉旧集号，
  不会从「剧名 第2集」突然变成光秃秃的「第 6 集」。
- OPFS 分片 loader 的 `onError` 回调参数顺序按 hls.js 1.x 实际签名（error, context, networkDetails, stats）
  修正；原来把 context 当 stats 同步，出错后诊断里的下载速率与字节数会被清成 0。

## v1.0.1–v1.0.3 — 2026-11-17

### 修复
- 「下一集」不再整页跳转：以前只要下一集是独立页面，按钮就 `location.href` 跳到那一集，
  站点要整个重载一遍（广告、首屏脚本、播放器重建），用户的观感是"点一下视频就没了，等半天才回来"。
  现在三条路都不离开当前页：已嗅到下一集直链 → 直接换源；同文档锚点/JS 切集 → 交给站点换片后重新嗅探；
  跨页选集 → `GM_xmlhttpRequest`（无脚本管理器时退 `fetch`）取回那一页 HTML，
  解析出 m3u8/mp4（含 `\u002F`/`\/` 转义与相对路径，过滤广告与 HLS 分片），逐个探测可用后换源；
  页面里没有直链时再往下钻一层 `<iframe>`。取不到片源只提示、绝不偷偷跳页。
  换集后标题栏同步成「第 N 集 · 页面标题」，选集面板高亮也跟着走（原地换集时地址和 DOM 选中态都还停在原来那一集，
  新增 `VV._curEp` 记录播放器实际在播的集号，关播放器清空）。连点有 `_nextBusy` 保护，不会叠出多次换源。

### 测试
- 新增 `scripts/next-inplace-verify.mjs` + `e2e/nextpage/ep1~3.html`：跨页选集下点「下一集」，
  断言地址不变、页面未重载、无任何页面导航、播放器换到下一集片源并自动开播、标题与高亮同步，
  连续两次换集，以及取页失败时仍留在原页。
- 新增 `scripts/mumu-next.mjs` + `e2e/nextpage-android.html`：同一条链路在 MuMu + Via 真机跑
  （Via 里取页走 `GM_xmlhttpRequest`，和桌面 `fetch` 是两条实现），19 项全过；
  驱动顺带把 dist 直接写进 Via 脚本库（`CAST(readfile(...) AS TEXT)`）省掉手动更新。

## v1.0.0 — 2026-11-11

### 变更
- **版本号方案升级为语义化版本控制（SemVer）并重置基线为 `1.0.0`**（前身 `0.1.111`，整合 OPFS 缓存、字幕、选集、网页铺满、页内小窗等能力）。主版本号标记破坏性变更、次版本号标记向后兼容的新功能、修订号标记修复/重构/文档；`@version` 仍由 `build.mjs` 在构建时按产物哈希与 CHANGELOG「未发布」段自动递增，Via 的更新判断不受影响（`1.0.0 > 0.1.111`）。`node build.mjs` 支持 `--major/--minor/--patch` 显式定档与 `--dry-run` 预演；不带开关时升哪位由「未发布」段内容推导（`### 新增`→minor，`### 移除`/含 `BREAKING`/`破坏性`→major，其余→patch），显式开关可覆盖推导。README「构建」章节新增版本号递增规则表，列出上述映射与「无源码改动不要强行 `--patch`」的假更新警示。

## v0.1.105–v0.1.111 — 2026-11-11

### 新增
- OPFS 播放缓存：hls.js 的媒体分片下载进 Origin Private File System，同 URL 再播
  （重复观看、回看、跨页面回播）直接从磁盘读、不发网络请求。只缓存分片不缓存清单
  （直播轮换/防盗链地址变更不受缓存干扰）；key = host+path（去 query：分片 URL 的
  query 常是一次性 token，留着永远命不中），byte-range 分片（fMP4 的
  EXT-X-BYTERANGE）再拼区间；AES 加密流缓存密文、hls.js 命中后照常解密。
  「更多」菜单加「播放缓存」开关（默认开）与「清空播放缓存」（显示已缓存量）；
  WebView 不支持 OPFS 时静默禁用、走原网络加载。
  实现上踩掉的六个坑：① hls.js 在 load() 时就把 `frag.stats` 指到 loader 实例的
  stats（`e.stats=h.stats`），包装 loader 必须把内部 XHR loader 的网络计时同步回来，
  否则诊断面板的下载速率统计和 ABR 的带宽估计拿到全 0（e2e 的速率行断言揪出来的，
  真产品 bug）；② 命中缓存时 stats 用磁盘读的真实耗时（给 0ms 会让诊断输出 NaN，
  也给 ABR 一个失真的带宽样本）；③ `resp.data` 的 ArrayBuffer 会被 hls.js transfer
  给 transmux worker（detach 后 byteLength=0），异步写 OPFS 前必须在同步栈里先
  `slice(0)` 复制，否则写出去 0 字节文件、读回 size 校验失败、删条目重下死循环；
  ④ init 有重入保护——并发的第二个 init 会在索引未读入的空 Map 上跑对账，把已落盘
  的分片当孤儿删光；⑤ 索引只在确认读过 index.json 时才删孤儿文件（读失败不该毁掉
  还能用的缓存）；⑥ put 成功后立即提交索引（createWritable 是临时文件+原子提交，
  页面在防抖窗口内被关掉的话提交随页面被掐，index.json 从未落地、缓存全作废），
  另加 pagehide/visibilitychange flush 兜底。总量超 512MB 按「最久未命中」驱逐到
  80%；索引存目录内 index.json，启动时与实际文件对账。

### 测试
- 新增桌面预检 `scripts/opfs-verify.mjs`（11 项）+ 真机套件 `scripts/mumu-opfs.mjs`
  + `e2e/opfs-android.html`（16 项）：full 轮（先清缓存保起点干净——OPFS 真持久，
  上一轮套件留下的缓存会让第一轮直接全命中）验证第一轮全 MISS 写缓存、第二轮同
  URL 命中、命中后正常出画；persist 轮（force-stop Via 后重开）验证索引从磁盘恢复
  且命中——确认 WebView 110 的 OPFS 真持久化。桌面 11/11、真机 v0.1.111 16/16。
- e2e-verify 每轮开头清一次播放缓存：慢网/诊断段要的是真实网络行为，上一轮跑过的
  测试流分片留在 OPFS 里（同一台机器跨浏览器进程也命中）会把慢网断言架空。

### 测试
- e2e 测试页（subs-android / autonext-android）的自启守卫从 `readyState==='loading'` 改为
  显式 `driver=desktop` 参数排除：内联脚本在 HTML 解析期执行时 readyState 恒为 'loading'，
  区分不了注入方——桌面 subs-verify 注入 dist 后，页面 main 的 waitVV 仍会等到 `__vv` 并
  二次 open。两个 hls 实例先后 attach 同一个 video，后者把前者的 MSE 会话静默顶掉
  （连 MEDIA_DETACHING 都不触发），而 `VV.active.hlsInst` 仍指向前者，字幕选轨全部落在
  僵尸实例上（桌面表现为「选轨后 TextTrack 永不渲染」）。排查用 hook 已证实双实例
  （两个 NEW-INSTANCE + 第二个 attachMedia 抢占），修正后桌面 subs-verify 11/11 全过。

## v0.1.101–v0.1.104 — 2026-11-11

### 新增
- 内置播放器支持字幕：多码率 HLS 清单里带 WebVTT 字幕轨（`#EXT-X-MEDIA TYPE=SUBTITLES`）时，
  「更多 → 字幕」列出所有轨（中文 / English 等）供选轨或关闭。渲染走 hls.js 原生管道
  （`renderTextTracksNatively` 默认开，选中轨的 TextTrack.mode=showing，WebView 直接画 cue），
  脚本只补了一条 `::cue` 样式（黑底白字 + 描边），不做自绘层。默认关闭，选轨后立即生效、
  不持久化；只对 hls.js 内核生效，原生 HLS 内核与直链 mp4 的内嵌字幕由系统接管。
  默认关闭在「轨道列表更新事件」里落实：全量构建的轨道列表在 MANIFEST_PARSED 之后才由
  switchLevel 填充，清单标了 AUTOSELECT/DEFAULT 的流起播就会自动亮字幕，所以在
  SUBTITLE_TRACKS_UPDATED 里把没被用户选过的实例（`_subUserPick` 未置位）压回
  `subtitleTrack=-1`；用户关闭时除置 -1 外还要手动把 TextTrack 全部 mode='disabled'
  （hls.js 的 `subtitleTrack=-1` 不会清掉已 showing 的轨）。
- 内联的 hls.js 从 light 构建换成**全量 hls.min.js**（vendor 386KB → 620KB，dist 实际字节
  784KB → 1069KB）：light 的字幕/音轨控制器是空壳——getter、事件常量都在，SUBTITLES 组也
  会进 MANIFEST_PARSED 载荷，但 SubtitleTrackController/AudioTrackController 从不填充轨道列表
  （SUBTITLE_TRACKS_UPDATED 永不触发，`hls.subtitleTracks` 恒为空），字幕功能在 light 上无从
  实现。换全量后顺带把一直死着的「音轨」菜单救活（此前 `audioTracks` 恒为空，菜单永不出现）。
  桌面实测全量构建加载同一 master 清单 subtitleTracks=2、选中轨 cue 立即渲染；每页预解析
  开销按此前量化外推约 +6ms，仍远低于两帧门槛。
- `__vv` 调试句柄补 `subs`（轨道/选中/TextTrack 模式/cue 数）、`subSet`（切轨）、
  `menuSheet`（打开更多菜单，真机走真实 UI 验证用）。

### 测试
- 新增桌面预检 `scripts/subs-verify.mjs`（11 项）与真机套件 `scripts/mumu-subs.mjs` +
  `e2e/subs-android.html`（11 项）：菜单真实 UI 点「更多 → 字幕 → 中文」→ 断言 TextTrack
  showing 与 cue 文本 → 切 English → 关闭后无 showing 轨。真机 v0.1.104（MuMu + Via
  7.3.3 / WebView 110）11/11 通过。
- 内核更换回归：smoke 427/427、e2e-verify 48/48、真机画质红线 `mumu-quality` 17/17
  （全量内核下 `capLevel*` 仍 false、`startLevel=-1`、`autoLevelCapping=-1`，ABR 自动档、
  实际解码 480p 高于最低档）、`mumu-open-ab` A/B 对照与既有基线一致（mp4 直链不走
  hls.js，无新增回归）。

## v0.1.100 — 2026-11-11

### 变更
- 连播「下一集」优先查选集表：原来 `vvFindNext` 只会「媒体 URL 数字 +1」和「页面链接集号 ±1」，
  随机 ID 剧集页（每集地址无集号，如央视网 VID 页）两条路都认不出下一集，播完只能「播放结束」。
  现在先查选集网格的扫描结果——「当前集 + 1」命中本页剧集 → 记跳页地址（复用 `vvNavNext`
  的 autoNextLast 通道，新页面自动续播）；命中嗅探分集 → 直接换源不跳页；都没命中再走原逻辑。
- `__vv` 调试句柄补 `findNext`（自动化验证连播解析的现场用）。

### 测试
- 桌面 `scripts/episodes-verify.mjs` 补 4 条断言：选集表命中 → 记下一集跳页地址 /
  不再走媒体 bump / 「下一集」按钮点亮；随机 ID 页退化为嗅探分集 → 直接换源下一集。
- 新增真机套件 `scripts/mumu-autonext.mjs` + `e2e/autonext-android.html`（18 项，三段自驱跳页）：
  part1 验证 findNext 选集表解析 + vvEpGo 写标记跳页；part2 无手势验证选集跳页通道端到端
  （boot 的 vvConsumeAutoNext 自动续播）；part3 无手势验证连播通道（vvNavNext → 自动续播）
  及末集「播放结束」自动关播放器。顺带把「autoNextLast 跨页自动播放」这条遗留未验项验掉了：
  两条通道真机都能无人手势自动起播。

## v0.1.99 — 2026-11-11

### 变更
- 回看缓冲从 20s 改为**全留**（`backBufferLength: Infinity`，即 hls.js 默认值）：跳到远处再跳回
  任意已看位置直接命中缓冲、不重新下载，与桌面播放器行为一致。代价是已播压缩分片常驻内存
  （SourceBuffer ≈ 码率 × 已看时长，1080P 长视频可达几百 MB）；多实例并发内存上限仍由
  maxBufferSize 预算与默认单实例模式兜底。

### 测试
- 新增真机套件 `scripts/mumu-seekbuf.mjs` + `e2e/seekbuf-android.html`：600s 本地 HLS
  （seg0/seg1 加 discontinuity 拼接）跳到 480s 再回跳 8s，断言回跳目标仍在 buffered、
  hlsFragLoaded 计数不涨、回跳立即续播，并采集 Via 进程 meminfo。20s 回看缓冲基线实测
  fragN +5、8s 已被裁剪，作为修复对照。

## v0.1.98 — 2026-11-11

### 修复

- 插件播放器开着时，站点视频在 1.2 秒手势窗内「迟到起播」不再被放行。m3u8 页面加载慢时，
  站点播放器常在用户点开插件播放器之后才加载完并调 `play()`——那一刻还在手势窗内，
  自动播放拦截直接放行，之后没有任何巡检会再暂停它，结果就是原页面和插件播放器
  一起播、一起拉分片。现在手势会记录落点（我们的浮层容器 id 都以 `vv-` 开头）：
  播放器开着时，落在角标/面板/播放器/分享/选集上的手势不再给站点视频放行；
  点在页面本身（如小窗模式下点站点播放键）仍按普通手势放行。
- `scripts/smoke.mjs` 补对应断言（播放器开着+手势在我们 UI 仍拦截 / 手势在页面仍放行）。
- 测试：新增 `e2e/aplate-android.html` + `scripts/mumu-aplate.mjs` 真机套件 4 场景
  （角标手势开播放器后站点迟到起播被拦 / 页面手势放行 / 无播放器回归 / 无手势拦截回归）；
  `e2e/mumu-tab.html` 补 `tap=1` 手势起播参数与 `playErr` 上报，新增 `e2e/player-bg.html`
  内置播放器后台释放复现台，`scripts/serve.mjs` 补 `aplate-android-*`、`player-bg-*` 别名。

## v0.1.96–v0.1.97 — 2026-11-10

### 修复

- 跨页面选集：真实站点常用随机 ID 当每集地址（央视网点播页是
  `/2020/05/28/VIDE30h8zPNlq5WoButIy45J200528.shtml`），`vvEpTemplate` 原来把 ID 里的每一位
  数字都换成 `#`，每集换出来一个不同的模板，31 集被拆成 31 组、每组只剩 1 条全被丢弃，
  选集网格整页空白。改成按路径段归一：纯数字段换 `#`，短的 `ep1.mp4` 照旧换数字，
  长的字母数字混合段整体当 ID（保留字母前缀和扩展名做区分）。当前集另补两级判据——
  站点 DOM 上的选中态、页面标题里的「第 N 集」（「第7集」和带空格的「第 7 集」都认）；
  URL 猜数字降到最后兜底且只认 `?ep=3` / `#ep=3` / `/play/3.html` 这类明确的集号位置，
  不再拿整条 URL 的最后一个数字当集号（`/e2e/` 里的 2、CDN 主机名、随机 ID 都会误命中）
- 网页铺满：站点给播放器外层设 `position:relative;z-index:2`（央视网 `video_box`）会新建
  层叠上下文，把 video 自身的 `z-index:2147483001` 锁在里面；黑底遮罩挂在 `<html>` 下、
  在根上下文里是 `2147483000`，反而把整块视频压住，真机表现是「开了铺满一片黑」。
  现在给这类祖先临时挂 `vv-pagefs-front-anc` 抬到遮罩之上，并清掉 `opacity/isolation/
  mix-blend-mode` 这些其它层叠来源，退出时连同作用域类一起摘干净

### 测试

- `scripts/pagefs-probe.mjs` 的遮挡判据改成测真实绘制层级：遮罩平时是 `pointer-events:none`，
  直接 `elementFromPoint` 会穿透它，所以原来「遮罩没盖住视频」这条永远通过、真机全黑却测不出来。
  测量时临时让它参与命中测试、测完还原；已有低 z-index 场景补一条「祖先被抬到遮罩之上」断言
- `scripts/episodes-verify.mjs` 补随机 VID 模板归一、普通分页 / 不同路径 / 媒体分片不误伤、
  「URL 无集号时靠标题认当前集」，以及「URL 兜底不把路径里的无关数字当集号」共六条断言

## v0.1.95 — 2026-11-10

### 变更

- 角标数字改成 400ms 防抖刷新：资源是陆续嗅探到的，主清单合并 / 去重还会让条数回落，
  原来每次 `vvShowBadgeNew` 都直接写数字，会看到「3 → 5 → 4 → 6」来回跳。现在首次显示
  立即写（避免闪一个空红点），之后连续变化只重置定时器，安静 400ms 才一次刷到最终值；
  写入从 `innerHTML` 换成 `textContent`，值没变时干脆不写。角标收起时清掉待落地的写入，
  下次露面立即反映当前条数。`__vv` 调试句柄补只读 `badgeNum()` 与 `showBadgeNew()`，
  `mumu-quality` 真机套件加三条断言验「首次写 / 期间不跳 / 稳定后到位」

### 测试

- 给「3 秒预载补扫到底贵不贵」补真机量化：`scripts/mumu-preload.mjs` +
  `e2e/preload-android.html` 在 0/10/50/200 个页面媒体元素下量稳态单次耗时（50 次循环取均值、
  5 组中位），另造「站点把 src 反复装回」的最坏情况覆盖 `vvPreHeldIndexOf` 线性查找，再用两对
  rAF A/B 看 3 秒一跳有没有可观测掉帧。门槛写死在驱动里（半帧 8ms / 占空比 0.5% / 长帧 >25ms）。
  结论是不改：最大规模最坏热扫 0.138ms、占空比 0.005%、长帧增量 0；冷扫 15.1ms 是站点批量
  建元素的一次性成本，换补扫策略省不掉。真机 20/20，`serve.mjs` 补 `preload-android-*` 别名
- `skills/mumu-harness` 补一条驱动保活坑：开完页后不再碰 adb 会让 daemon 被回收、reverse 清空，
  页面后续上报全丢只剩 `boot` 一行；`assets/driver-template.mjs` 现在每 2 秒重建一次映射
- 给「产品配置会不会把 ABR 选档带偏」补真机多档对照：`scripts/mumu-abr.mjs` +
  `e2e/abr-android.html` 现生成 4 档主清单（分片走限速服务），在 80/400 KB/s 两档带宽下交替跑
  「页面自己用裸 hls.js」与「内置播放器」，量起播档 / 最终档 / 爬档轨迹 / 画质红线四项，
  `serve.mjs` 补 `abr-android-*` 别名。结论是不改：低带宽两臂都收敛到 240k、高带宽都收敛到
  1500k，均随带宽升 2 档；`autoLevelCapping` 恒 -1、`capLevelToPlayerSize` /
  `capLevelOnFPSDrop` 为 false、`startLevel` 为 -1。差别只在起播路径（产品按 2Mbps 起估从
  1500k 起步、低速降一次，裸臂从最低档爬、高速升两次），最终选档一致。真机 17/17。
  测试台为此踩了两条真机坑：Via 会挡页面自建 video 的自动播放且解锁有时效（每个裸臂前要
  一次真实点击），以及产品播放器可能在 12s 观察窗内播完自关（运行时快照必须在采样中抓）

## v0.1.94 — 2026-11-10

### 测试

- 给「直播不落位」补真机验证：`scripts/mumu-live.mjs` 现生成一份无 `#EXT-X-ENDLIST` 的直播清单，
  配套 `e2e/live-android.html` 在真机上确认 hls.js 把 `details.live` 判成 true、`vvIsLive()` 跟着成立，
  并且带着「旧续播 120s + 跳过片头 90s」的极端输入时 `vvStartTarget` 仍返回 0；
  再用点播 mp4 对照，确认守卫没把点播的落位一起挡掉。桌面单测只能验分支，验不了真机 hls.js
  到底把直播判成什么。为此在 `vvdebug=1` 的调试句柄里加了只读 `liveProbe()`，
  `serve.mjs` 补了 `live-android-*` 测试页别名
- 同步 `scripts/ui-verify.mjs` 的切后台断言：原来验「一进后台就摘 src / 清 hls 池 / 标记已释放」，
  与新的 1.2 秒宽限直接冲突。现在先验「宽限内只挂起、管线还在」，等过宽限再验彻底交还，
  两条行为都覆盖
- `e2e/pip-share-android.html` 打开播放器后设 `video.loop = true`：素材只有 21.6s，
  整套断言跑完前就播到尾会触发 `vvOnEnded`，弹「播放结束」占住唯一的 toast 并在 1.6s 后
  关掉播放器，后面「点复制/导出给出明确提示」读到的是旧文案——测试台自己的假 FAIL

## v0.1.91–v0.1.93 — 2026-11-10

### 修复

- 短暂后台不再把播放实例整条重建：点「导出 .m3u」「复制链接」时 Via 会弹系统界面，页面隐藏
  一两秒又回来，原来一进后台就 `vvReleaseDecoder()` 摘 src + 销毁 hls，回前台只能
  `vvRebuildMedia()`，用户会看到「正在重建播放实例…」和一次播放中断，导出提示也被这条 toast 顶掉。
  现在进后台只挂起（pause + stopLoad），解码器留 1.2 秒宽限，超时才彻底交还；
  「非当前页不持有解码器」这条约束不变。同时修正 `vvResumePlayback` 的判据：原来用「有没有 hls
  实例」判断管线是否拆过，mp4 直链本来就没有 hls，哪怕 src 和 video 都还在也会掉进重建分支，
  改成只看 `_mediaReleased`

## v0.1.90 — 2026-11-10

### 修复

- 直播不再按「上次看到哪儿 / 跳过片头」落位：`vvStartTarget` 入口先判 `vvIsLive()`，是直播就直接
  从 0 起播。原来直播会拿续播记录（`vvSaveNow` 早就拦下了新写入，但升级前存过、或 `vvIsLive`
  当时判不出的平台仍有记录）和跳过片头秒数去 `startLoad(t)` / `currentTime = t`，而直播窗口是
  滑动的——落点滑出窗口后 hls.js 会退到窗口里最早的可用分片重拉（一下落后十几秒到几分钟），
  原生 HLS 直接起不来。跳过片头对直播本来也没有意义

### 测试

- `scripts/mumu-loading.mjs` 的等待段改成边跑边打进度：每跑完一个场景打一行（场景名 + 已上报条数），
  每 10s 打一次心跳。原来是收到 `done` 才一次性打印全部结果，中间 1.5~3 分钟完全静默，
  慢网场景（`eta-slow`/`eta-hls`）单场景就要等十几秒，看的人会以为进程卡死。
  只改打印，断言逻辑与轮询上限（360×500ms）都没动

## v0.1.89 — 2026-11-10

### 新增

- 新增 `skills/` 真机技能库：把 MuMu + Via 的真机操作拆成 `mumu-device`（连接/自检/端口映射/
  拉起页面）、`mumu-deploy`（换版与 BLOB 防护）、`mumu-harness`（测试台上报协议与驱动骨架）、
  `mumu-verify`（按改动面选套件）、`mumu-measure`（基线与定量方法）、`mumu-diagnose`（结论失真排查）
  六个独立模块，每块写明用途/输入/输出/触发/依赖与踩过的坑。这些知识原先散在 README 各章、
  `scripts/mumu-*.mjs` 头部注释和 daily 记录里，要拼出一次完整真机验证得读八个驱动；现在按
  「设备接入 → 换版 → 测试台协议 → 套件选择 → 测量 → 排查」分层，可单独调用也可组合。
  只增文档，不影响脚本产物

### 变更

- 变更记录的粒度改成「一条记录 = 一件事」：开发同一功能时因改错、真机验证不过而反复构建
  产生的版本递增，不再各写一条，最终结论并进同一条区间记录。据此把「起播封面 + 加载 ETA」
  的 v0.1.79~v0.1.88 四段合并成一条，并合并了重复记录 v0.1.75 的两段（同一批改动记过两次，
  导致该版本被重复覆盖）

### 修复

- 修复「加载中切到别的页签，切回来之后永久不再加载」：挂起后只有一条恢复路径——`vvLeaveBackground`
  在 `bg:1→0` 那一瞬调一次 `vvResumePlayback()`，而它内部还要再判一次 `vvTabHidden()`；判据里的
  rAF 间隔（>2.6s 才算切走）和邻居「我在台前」心跳（12s 有效、2s 缓存）都带滞后，刚切回来的一两秒里
  仍会被判成后台 → 那一次被挡掉，之后没有任何路径会再试（`vvLeaseTick` 只恢复
  `_suspendReason==='other'` 的）。真机实测（MuMu + Via 7.3.3 / WebView 110）：6.9s 切走时
  `bg/suspended/mediaReleased` 全部置位、hls 实例销毁；18s 切回后 `bg` 翻 0，但 `suspended`
  一直冻到 73s 观测窗口结束，`readyState` 恒 0。现在 `vvVisibilityTick` 的「可见」分支每轮检查：
  只要 `_suspended` 还没清、挂起原因不是 `'other'`，就重试一次恢复（`'other'` 仍交给 `vvLeaseTick`
  仲裁，避免两页抢解码器）。同时给 `vvResumePlayback` 加 `_resumeBlock`/`_resumeAt` 留痕，
  测试台快照同步记录 `document.hidden`、rAF 间隔与「上次被谁挡的」——下次能一眼区分
  「判据挡掉了」和「压根没人再调」

### 测试

- 新增 `scripts/mumu-real-ab.mjs` + `e2e/ab-probe.user.js`：在真实站点上做「有脚本 / 无脚本」
  对照，回答「装了脚本页面会不会变慢」。探针两臂都装、都用它取数，唯一变量是主脚本的
  `enabled`。真机实测（CCTV 视频页，5 对交替取中位）：FCP 203→234ms（+31ms）、
  DOMContentLoaded 297→309ms（+12ms）、DOM 可交互 224→239ms（+15ms），与「内联 hls.js
  冷执行 24.8ms」的量级一致——代价约 1~2 帧，不影响使用
- 这个对照踩到的五个真机坑（都写进 README）：https 页面里 `GM_xmlhttpRequest` 打
  `http://127.0.0.1` 会被 WebView 明文策略拦掉（status=0），改走 `GM_setValue` + adb 读库；
  `GM_setValue` 权限只认脚本头 `@grant`，抄数据库 `grant` 列不够；Via 会把写入的字符串再
  序列化一层，读库要二次 `JSON.parse`；真实站点重定向会丢掉 `?vvmab=1`，不能靠 URL 参数武装；
  重站点 20s 都不触发 `load`，只能按 `DOMContentLoaded` + 600ms 固定窗口采

- 新增 `scripts/mumu-hlsperf.mjs` + `e2e/hlsperf-android.html`：真机量化「内联的 hls.js
  每打开一个页面要花多少时间」。hls.js 曾在 c34207d 改成按需编译、又在 c384204 整体回退，
  但当时没有量化数据说明值不值得做。实测（MuMu + Via 7.3.3 / Chrome 110）：冷执行中位
  **24.8ms**（五轮 23.8~26.5，离散度 <10%）、只建函数 1.5ms、整份 838KB dist 预解析 20.6ms，
  即每页可省约 23ms ≈ 1.4 帧——不到两帧门槛，结论是不重做按需编译，不为 23ms 再引入一条
  会坏的加载路径（CSP 禁 eval / AMD loader / UMD 分支都是上一版踩过的坑）
- 该量化台同时守住三条口径：读到的 vendor 字节必须与仓库文件一致（`typeof` 与长度都要对）、
  `hls.js` 版本必须是 1.7.3（量的确实是产品里那份）、执行耗时必须 > 0（执行没发生的话计时没意义）

## v0.1.79–v0.1.88 — 2026-11-10

> 这一条覆盖 v0.1.79~v0.1.88：整件事在真机验证中返工过十次（hls.js 没有
> `FRAG_LOAD_PROGRESS` 事件、ETA 口径错两次、明细前缀多余等），按「一件事一条」只记最终结论。

### 新增

- 起播等待期用封面顶替纯黑：`vvPickPoster` 三级来源（条目自带 `poster` → 页面里面积最大的
  `video[poster]` → `og:image`），拿不到就不显示（不自己造色块）。`playing` 时摘掉、出错时也摘；
  低特效模式（`vv-lowfx`）下封面不走 `blur`——那是一层全屏重采样，在慢机上比「黑屏 200ms」更亏
- 加载明细给出 ETA「约 Ns」：慢网下「数字在涨」不足以判断要不要继续等，得给个时间。
  起播阶段 HLS 按**当前分片剩余字节 ÷ 实时吞吐**算（分片没 append 前一帧都画不出来，
  按「够 1.5s 缓冲」换算会给出 2s 这种远小于真实的假数）；直链有总大小与时长时按「够播所需字节」算；
  其余退回缓冲增长速度。算不准就不写，`>180s` 也不写
- `e2e/loading-android.html` + `mumu-loading.mjs`：封面与 ETA 的真机套件（6 场景 16 项）。这类东西是
  「看得见但桌面量不到」——Via 的 WebView 里 `background-image` 滤镜路径、封面解码时机都和
  桌面 Chromium 对不上。ETA 的真机场景专门用 HLS 首片限速 16KB/s（约 15s），
  这是它唯一有实际意义的场合

### 修复

- HLS 分片进度改用轮询 `frag.stats`：这一版 hls.js 里根本没有 `FRAG_LOAD_PROGRESS` 事件
  （`vendor/hls.light.min.js` 里连事件名都搜不到），按事件挂监听在真机上永远不触发
  （实测 nProg=0、明细起播 18s 内一直是空的）。改成 `FRAG_LOADING` 时留住当前分片，
  借加载层已有的 300ms 轮询读 `frag.stats.loaded/total`——真机实测 XHR 侧进度是全的
  （300 次增量回调、`lengthComputable=1`、`total=245528`），缺的只是事件通知
- ETA 改用最近一个采样窗口的瞬时速度：全程平均会把慢启动那几百毫秒摊进去，数字一直偏大
  （真机首片实际 15s，平均速度算出「约 32s」，起播那一刻还写着「约 13s」）
- 首片下完之后不再用「本片剩余」算 ETA：那时正在下的是第二片，拿它算会让用户以为还要等
  很久（真机实测首片 15s 下完、转码期间写着「约 10s」，而真实只剩 1.3s）。改成一有分片
  下完就切回「吞吐 ÷ 码率」换算，同场景变成「约 2s」
- 明细开头不再出现孤零零的「 · 约 Ns」：ETA 先于速度/字节数算出来时，detail 还是空的

### 测试

- `e2e/loading-android.html` 加 `xhr-progress` 探针 + ETA 诊断：ETA 不出现时要能分清
  是「事件没来」「总大小拿不到」还是「算出来是 0」，否则只能靠猜。探针直接量 Via 的
  XHR 增量进度能力，这是所有「下到几成」类估算的地基

## v0.1.78 — 2026-11-10

### 新增

- `mumu-slow.mjs` + `e2e/slow-android.html`：把这五项慢资源判据搬到真机（MuMu + Via）跑。  
  桌面量的是页面脚本与 hls.js 的逻辑，量不到 Via 的 WebView 里首字节更晚、分片解码更慢、  
  `networkState` 抖动这些差异，而看门狗正是靠证据档位决定「续命还是判死」，边界得真机确认。  
  页面自己按场景 drive `__vv.open`、采样式断言后上报；驱动负责起静态 serve + 限速 slow-serve、  
  映射两个端口（页面与限速资源不同源）、换别名路径避开 Via 按 URL 命中的缓存
- `mumu-resume.mjs` + `e2e/resume-android.html`：续播起播耗时的真机量法。先播到设定秒数关掉  
  （写下续播位置），再打开同一个已缓存文件，记录 metadata / seeking / seeked / playing 的时间点，  
  重复 N 轮取中位数；`SAVE=1` 存基线，之后直接打印「基线 → 现在」的差值。  
  量的时候两处坑：同一场景的 URL 必须跨轮稳定（续播记录按 URL 存），量一轮后要把位置摆回  
  预置点（否则 currentTime 每轮往后走，几轮就漂进「快看完了」的尾巴区，续播被主动放弃）
- `slow-serve.mjs` 加 CORS（含 `OPTIONS` 与 `Expose-Headers`）：限速资源与测试台不同源，  
  hls.js 用 XHR 取清单/分片，没有这几个头会把「慢」当「源坏了」，测出来是错的东西
- `serve.mjs` 加 `/e2e/slow-android-<别名>.html` 映射，理由同上（Via 缓存按路径命中）
- `serve.mjs` 加 `/e2e/resume-android-<别名>.html` 映射；诊断面板加 `early`（早落位的目标位）  
  与 `srcFrag`（直连是否用了 `#t=`），否则"续播到底有没有提前落位"只能靠猜

### 变更

- **续播不再「先播 0s 附近、拿到元数据再 seek 过去」**，改成起播阶段就把位置带上：  
  直连 mp4 用媒体片段 `#t=<秒>`（浏览器第一个 Range 就从目标位置取数据），  
  HLS 在 `MANIFEST_PARSED` 时 `startLoad(t)`（直接拉目标位置的分片）。  
  真机上这一步省的是「先下一片、再 flush 重下」的成本
- 续播位置与「跳过片头」合成一个起播目标（`vvStartTarget`）：以前是 seek 到续播位置之后  
  再判断要不要跳片头，一次打开连做两次 seek；现在取更靠后的那个位，一次落位
- 起点靠媒体片段带过去有个前提是源支持 Range：万一被当成打不开（还没出过画面），  
  退回不带片段的地址重来一次；已经出过画面的不这么重试——那会把用户丢回片头

### 测试

- 真机（MuMu / Via 7.3.3 / WebView 110）`node scripts/mumu-resume.mjs`，3 轮中位数，  
  同素材、同预置位置，只换脚本版本：
  - 直连 mp4（10s / 720p，已缓存，续播 6.5s）：首帧 **1303ms → 993/1041ms**，  
    metadata 之后那次 seeked 从 +1203ms 降到 +917ms
  - HLS（20s，续播 8s）：首帧 **1011ms → 762/937ms**（波动较大，机制上是同一笔账）
  - 残留的 ~0.9s 是这台模拟器起解码管线 + 跳到非关键帧位置的固有成本，不是 seek 逻辑的问题
- `smoke.mjs` 380 → 397 项：新增 `vvStartTarget` 10 项（续播与片头取更靠后、已看完不落位、  
  片头超片长夹到末尾、元数据未到时用记录时长判尾巴）与 `vvWithStartFragment` 6 项  
  （无片段 / 带 query / 已有 `#t=` 替换 / 混写指令只换 t / 小数两位）
- 真机（MuMu / Via 7.3.3 / WebView 110，v0.1.77）：`node scripts/mumu-slow.mjs` 19 项全过。  
  steady 续命 3 次、证据档 2；stall 卡 18s 不弹卡片、不重建、恢复后出画；dead 47.2s 才给  
  「这个视频源播不了」（弱证据上限 45s，没有无限等）；hls-manifest / hls-frag 各续命 1 次后出画
- 桌面 `slow-media-verify.mjs` 的 HLS 两条在加 CORS 后复跑仍全过（原先是靠同源巧合）

## v0.1.77 — 2026-11-10

### 新增

- `e2e/media/hls/seg0.ts` / `seg1.ts`（各 10s，共 20s）：本地 HLS 分片素材。慢网回归原来  
  只覆盖 mp4，HLS 的清单阶段与首片阶段只有 Node 侧断言——改判据时等于裸奔
- `slow-media-verify.mjs` 加 `hls-manifest` / `hls-frag` 两个场景：  
  `hls-manifest`（清单 stall 13s、分片很快，验 MANIFEST_LOADING 在飞信号）、  
  `hls-frag`（清单很快、首片 16KB/s 约 15s，验 FRAG_LOADING 在飞信号）。  
  清单在 `.tmp/hls-gen/` 按本轮端口现生成：分片必须写成**绝对地址**，才能给清单和  
  分片分别挂不同的限速参数（相对地址只会继承清单自己的 query，挂不到分片上）
- `slow-serve.mjs` 按扩展名给 MIME（`.m3u8` / `.ts` / `.m4s`），不再一律 `video/mp4`
- 场景失败时打印「判据时间线」（只打状态变化）：只看最终数字分不清是「证据没建立」  
  还是「证据建立了但续命没生效」，这一行能直接指出来

### 修复

- 起播看门狗把 hls.js 的**重试次数**当成源站死了：`_netFail >= 3` 直接判死，绕过所有证据。  
  而弱网下一次卡顿就能让 hls 按 TTFB 超时自己重试、刷出 3 次以上 NETWORK_ERROR，请求  
  其实还挂着、数据也还在来。真机复现：清单 stall 13 秒 → 12.0s 弹「这个视频源播不了」，  
  13s hls 自己恢复、16.4s 正常出画，用户在中间 4 秒只看到一张错误卡片。  
  现在 `dead` 只看 `_lastHttpCode >= 400`；真拉不动由 hls 的 fatal 分支处理，  
  看门狗这边还有弱证据 45s / 100s 与总上限 120s 兜底，不会无限等

### 测试

- smoke 380→381：`netFail=5` + 清单在飞时仍要续命（重试次数不等于源站死了）
- `slow-media-verify.mjs` 五个场景全过：steady 续命 3 次、stall 续命 2 次恢复播放、  
  dead 47.2s 给结论、hls-manifest 续命 1 次后出画、hls-frag 续命 2 次后出画

## v0.1.75–v0.1.76 — 2026-11-10

### 新增

- `scripts/slow-serve.mjs`：带背压的限速静态服务（`kbps=` 限速、`stallAfter`+`stallMs`  
  模拟 CDN 传输中途卡住、`VERBOSE=1` 每秒打实际吞吐）。慢资源现场在单测里造不出来，  
  必须真的让服务"慢慢发"和"发一半停住"；限速实现若没背压会一次性灌满缓冲区，  
  VERBOSE 那行就是为了当场发现这个假象
- `scripts/slow-media-verify.mjs`：慢资源起播回归，起 `serve.mjs` + `slow-serve.mjs`  
  后在真实 Chrome 里逐 250ms 采样判据/续命/自救/DOM 文案，三个场景各自断言：  
  `steady`（8KB/s 慢但在下：不报错、续命、加载环改「网络较慢」）、`stall`（60KB 处停  
  18s：不报错、不重建、恢复后能播）、`dead`（只发 1 字节：35s 前不误报、最终仍给结论）。  
  `dead` 是反向保险——续命不能变成"永远等下去"
- `test-all.mjs` 加第 ⑪ 阶段（约 2 分钟，`SCENARIOS=stall` 可只跑判死边界）；  
  README 补「慢资源起播回归」一节与两个脚本的用法

### 修复

- 起播续命预算拆成两档：**一个字节都没来过**（`readyState=0`、没任何字节/元数据）  
  仍按 45s 判死，避免对「连接挂着但没数据」的假活无限等；**已经来过字节或元数据**  
  的按 100s 等（总上限仍 120s）。实测 4KB/s 拉 1MB mp4 一次 `progress` 都不发、  
  元数据 40 秒才到、41 秒出画，用单一 45s 上限会把卡片正好弹在它马上要出画的时候

### 变更

- 错误卡片的触发条件在 README 改成按证据分档的写法：旧描述只写「12s 看门狗兜底」，  
  容易让人以为是固定 12 秒判死；实际现在是强证据等 120s、弱证据 45s/100s 两档
- `startDiag()` 补 `httpCode` / `netFail`：判死走的是 dead 分支（HTTP>=400 / 连续失败）  
  还是证据分支，光看 `flow` 分不出来，这两个字段就是给「为什么 12s 就弹了卡片」用的

## v0.1.74 — 2026-11-10

### 新增

- `serve.mjs` 加 `/__hls?u=<远程地址>` 镜像代理：清单与分片按 URL 缓存到 `.tmp/hlscache`，  
  清单里的相对地址改写成同样的代理地址。公网测试流（mux / test-videos）从国内拉一个  
  1080p 分片要 20s+，两臂都卡在网络上，量出来的只是 CDN 速度；镜像之后第一次慢、  
  之后两臂都走 loopback，比的才是播放器本身
- `e2e/open-ab-hls-android.html` + `mumu-open-ab.mjs` 的 `MODE=hls`：网页臂用  
  **插件内联的同一份 hls.js**（同一构建，本地服务提供）挂裸 `<video>`，插件臂走  
  `__vv.open(type=HLS)`，比同一个 m3u8 的起播与出画后帧间隔；`PHASE=churn` 时播放器  
  底下叠一层一直在动的元素（CSS 动画 + 每帧重绘的 canvas），模拟真实站点的弹幕/广告
- 报告加里程碑拆解（`rs1/rs4`、`loadedmetadata/loadeddata/canplay/playing/waiting`），  
  一个 TTFF 数字分不出「卡在引擎缓冲」还是「卡在合成出画」

### 修复

- 起播看门狗不再把「只是慢」判成「这个视频源播不了」。旧版 12 秒一到就下结论，  
  判据里「数据还在走」只有 hls 的 `_fragLoadingSince`/`_fragLoadedAt` 两条，  
  **直连 mp4 永远拿不到**，于是慢一点就被当成解码器被占满而销毁重建、从 0 重下。  
  新增 `vvNetFlow()` 统一判据：最近 6s 有字节到账算强证据（分片/清单下载完成、  
  mp4 的 progress 增长），请求还在飞（分片 <45s、清单 <30s、`networkState===2` 且无 error）  
  算弱证据；命中就续命，不销毁、不报错
- 续命期间保留加载进度环，文案改「网络较慢，仍在加载…」，没总长度时补「已下载 x」  
  让用户看到数字在涨；旧行为是 `vvShowErr` 顺手 `vvHideLoading()`，进度环被错误卡顶掉
- 预算改成「首判 12s + 每次续命 5~6s」：弱证据最多等 45s（连接挂着但一个字节不来  
  不能无限等），强证据一路等到总上限 120s；源站明说不行（`_lastHttpCode>=400` /  
  `_netFail>=3`）立刻判死，不等
- 解码器自救收紧：只有「数据确实不流了、且已拿到元数据」才走 `vvCodecRescue`；  
  慢资源不会再被当解码器故障自毁。真正的解码器问题仍由帧看门狗兜（它要求  
  `readyState>=3` 且 `totalVideoFrames===0`，不受慢网影响）
- HLS 补「清单在飞」信号：监听 `MANIFEST_LOADING` / `LEVEL_LOADING` / `AUDIO_TRACK_LOADING`  
  与对应的 LOADED/ERROR，弱网下主清单跳子清单磨十几秒的时段也算数据在走；`vvHlsNudge`  
  在清单在飞时不再 `startLoad`（会打断在飞的清单请求）
- 播放中 20s 卡顿提示也用同一套证据：mp4 慢速下载时 `readyState` 会在 2 停很久，  
  那不是在卡，是在下，不该每 20s 弹一次「播放卡住」

### 测试

- smoke 加 16 项：强/弱/无证据三档判定、慢资源续命不自救、无动静直接判死、  
  弱证据 45s 上限、强证据 120s 总上限、403 有字节也不等、数据不流时仍走自救
- 真机 HLS 对照（MuMu + Via 7.3.3 / WebView 110，v0.1.73，480p 单档、分片已预热）：  
  页面静止 5 轮中位数——起播 网页 1249ms / 内置 1004ms，出画后帧间隔 17.1ms vs 17.3ms，  
  长帧率 2.3% vs 3.5%；页面在动 5 轮中位数——起播 1006ms vs 1162ms，帧间隔 17.6 vs 17.3ms，  
  长帧率 4.1% vs 3.5%。两臂都在同一档噪声里，**内置播放器在 HLS 链路上也没有额外开销**
- 里程碑拆解说明差异在哪：内置臂 `loadedmetadata`→`loadeddata` 比网页臂多 100–200ms  
  （多一次布局/合成），`waiting` 两者都在 20–60ms，引擎侧没有差别

## v0.1.72–v0.1.73 — 2026-11-10

### 修复

- 上次看到结尾附近的视频，再点开会「闪一下就没了」：续播把 `currentTime` 跳到距结尾 0.1s 处，  
  立刻触发 `ended`，`vvOnEnded` 再 1.6s 后自己 `closePlayer()`。用户看到的是播放器打开又  
  自己关掉，很容易当成播放器坏了。新增 `vvResumeTarget(d, duration)` 统一算续播位置：  
  短片段（<60s）留最后 10%（至少 3s）、长片留最后 15s，落在这段里就当作看完了、从 0 开始
- `vvSaveNow` 不再记录「已播完」的位置：`vvOnEnded` 虽然把记录清零了，但紧接着的 `pause`  
  与 `closePlayer` 又会把 9.9s 写回去，上面那条于是能反复复现。加 `VID.ended` 判断，播完不记
- 真机起播对照探针自身的两个测量 bug（量出来的 8~28 秒全是探针自己的错）：  
  ① 拿到 `.vv-player-video` 后没有立刻开始等首帧，而是空转到 500 次轮询结束（≈8s）才注册  
  `requestVideoFrameCallback`；② `close()` 之后残留的游离节点也会被 `querySelector` 命中，  
  它的 `loadeddata` 正常触发但永远不出帧（不在渲染树里），必须限定「在文档内且属于  
  `#vv-player-root`」

### 新增

- `e2e/open-ab-android.html` + `scripts/mumu-open-ab.mjs`：同一路 mp4，页面原生 `<video>`  
  与内置播放器各播一遍，对比「点下去到出第一帧」和出画后 3s 的 rAF 帧间隔。每个臂用独立  
  URL 保证冷起播（顺带避开续播位置），两轮交替顺序抵消下载先后偏差。加 `MODE=resume`  
  只跑「看完再打开同一个视频」的复核
- smoke 新增 9 条断言：续播位置该不该跳（长片/短片/无记录/时长未知），以及播完不再把  
  结尾位置写回记录

### 测试

- 真机（MuMu + Via 7.3.3 / WebView 110，v0.1.72）：1080p 5MB 素材、每臂冷起播，  
  起播首帧原生 1656ms / 内置播放器 1364ms，两者解出同为 1920×1080，出画后帧间隔  
  17.3ms vs 17.1ms、长帧率 3.3% vs 2.6%——**内置播放器在这条链路上没有额外开销**
- 真机复核续播修复（v0.1.73）：同一 URL 连开两次，第一遍播完播放器自己关掉；  
  第二遍 3.2s 后仍在播放、位置 2.96s / 时长 10s，从头开始

## v0.1.69–v0.1.71 — 2026-11-10

### 修复

- 收起页面媒体改用自己的清单 `VV_PRELOAD_HELD`，不再往 `VV._pageMedia` 里塞。上一版借用  
  续播清单导致同一元素被重复记账：`vvPausePageMedia` 的去重判断看到"已有记录"就跳过，  
  于是播放器打开时页面正在播的视频**根本没被暂停**，关闭后也不会自动续播（UI 矩阵两条  
  断言直接挂掉）。两条链路语义本就不同：`_pageMedia` 是"我暂停的、关掉要续播"，  
  `VV_PRELOAD_HELD` 是"我收起来省带宽的、关掉只装回 src 不自动播"
- 「是不是在播」的判定改成 `paused === false`：个别壳里 `paused` 可能是 undefined，  
  用 `!el.paused` 会把没在播的媒体误判成在播、整条跳过（这次 self-check 就是这么漏的）
- 装回被收起的媒体用 `setAttribute('src', …)` 而不是 `el.src = …`，和站点自己写 src 的  
  方式一致；同时清掉 `__vvUsMuted/__vvMuted/__vvVol` 三个临时标记，避免声音自愈巡检  
  把已经装回去的媒体再当成"我们压下的静音"处理

### 测试

- `ui-verify` 段 O（关闭播放器 / 恢复页面媒体）先关掉上一段遗留的播放器再播页面视频：  
  播放器开着时页面媒体是被有意收起的（没有 src），此时 `play()` 不会有结果，  
  原用例会挂在 `await v.play()` 上，表现为 CDP protocol timeout、看不出是哪一步。  
  另外给这一步的 `play()` 加了 3s 超时兜底，并输出 `preO` 现场（src / readyState / paused）

## v0.1.67–v0.1.68 — 2026-11-10

### 修复

- 上一版只压 `preload="none"` 解决不了「页面播放器暂停后还在预载」：属性改完浏览器仍会  
  重新发起一次元数据请求，缓冲还在继续长（真浏览器实测 `networkState` 又回到 2 LOADING）。  
  改成对非 blob 的页面媒体整条收起（`vvDetachMedia`：pause + 摘 src + `load()`），  
  位置/静音/暂停态记进 `VV._pageMedia`，关闭播放器时由 `vvResumePageMedia` 按原样装回去，  
  且记成 paused 不会被自动起播。实测 `networkState` 由 2 LOADING 变 0 EMPTY，下载真的停了
- `blob:`/MSE 的页面媒体不能摘：摘了站点那条 MediaSource 就 closed，关掉播放器也装不回来。  
  这类仍然只压 `preload`
- `vvDetachMedia` 调用次数计入 `__vv.preloadState().aborts`，便于真机确认到底收起了几条

## v0.1.66 — 2026-11-10

### 修复

- 用内置播放器播放时，页面自己的播放器只「暂停」不再等于「停掉」：`<video>` 暂停后  
  `preload` 仍然有效，站点普遍写 `preload="auto"`，暂停只是停了解码、分片还在继续下载，  
  弱网/移动数据下等于跟我们的首片抢带宽。新增 `vvStopPagePreload`：打开播放器时把页面  
  媒体的 `preload` 按成 `none`，还没播过的（`currentTime≈0`）再 `load()` 把在飞的下载  
  直接中止（后续版本发现这样仍会重发请求，改为整条收起，见「未发布」）
- 播放期间每 3s 补扫一次：站点会在播放时新建广告位、预载下一集，只在打开那一刻扫一遍  
  会漏。关播放器时停扫并把 `preload` 原样还回去（`vvRestorePagePreload`）
- `12-autoplay.js` 的手势还原不再在播放器开着时执行：用户点一下页面就把 `preload`  
  还原成 `auto`，等于刚按住又被放开。改成播放器关闭时强制还原（`vvApRestorePreload(true)`）

### 新增

- `__vv.preloadState()` / `__vv.stopPagePreload()`：按住几条页面媒体、守卫是否在跑、  
  当前还有几条在拉流，真机上排查「谁在偷偷下载」看这几个数

## v0.1.65 — 2026-11-10

### 修复

- 起播看门狗不再把「网络慢但数据在走」误判成「解码器抢不到」：1080P 站点一片常见  
  2～6MB，弱网下 12s 拿不到完整首片很常见，原来一律按解码器不足处理——销毁 hls 再从零  
  重下，用户看到的是空转十几秒，而且每轮重下都从头开始，表现就是「插件起播比网页慢一大截」。  
  现在分片正在下载、或 10s 内刚下到过分片时，看门狗只放宽时限（最多两次，合计约 36s），  
  真正没有数据流动时才走解码器自救
- 帧看门狗的判据收紧：原来「3.2s 没有 advance 且 `readyState>=2`」就重建，而  
  `HAVE_CURRENT_DATA` 时解码器可能还在初始化，一重建就把刚拿到的分片丢掉。现在要求  
  `readyState>=3` 且 `getVideoPlaybackQuality().totalVideoFrames === 0`（真的一帧都没解出来）  
  才判定解码器没拿到；已经解出帧但 `currentTime` 还没跨过阈值的，交给起播看门狗兜底


### 测试

- 新增起播耗时对照台 `e2e/open-latency.html` + `scripts/perf-open.mjs`：同一台机器、同一条流、
  同一档限速下，把「站点自己用 hls.js」和「内置播放器」的里程碑（引擎就绪 / 清单解析 /
  有元数据 / 有当前数据 / 出画面）分开量。实测结论：内置播放器相对裸 hls.js 只多 20～100ms，
  起播差异不在播放器自身代码；单档流下两者都是百毫秒级，主清单下我们起播档位反而更保守
  （836kbps vs 2149kbps）
- `__vv.startDiag()`：给出看门狗放宽次数、解码器自救次数、最近一次拿到分片的时间，真机上
  「起播慢」到底慢在网络还是慢在重建循环，看这几个数就够

## v0.1.64 — 2026-11-09

### 新增

- 网页原生视频自动播放拦截（`12-autoplay.js`）：很多站点一进页面就自动起播，在 Android
  WebView 里会立刻占住一条硬件解码器（MediaCodec）并开始拉流——用户还没打算看，既白费
  流量，又让随后打开的内置播放器抢不到解码。现在在 document-start 包住
  `HTMLMediaElement.prototype.play`：对页面自己的 `<video>`，没有真实用户手势时直接返回
  `NotAllowedError`（和浏览器自动播放策略表现一致，站点播放器会退回收起/待点播）；另加
  `play` 事件兜底，拦住带 `autoplay` 属性、不经过 `play()` 的起播，并摘掉 `autoplay` 防重试。
  页面视频显式写了 `preload="auto"` 的降到 `metadata`（能拿时长/首帧，不整段预载），
  用户一碰页面就还原。只治页面 video，不碰音频与内置播放器；跨域 iframe 内的视频不在
  本脚本作用域（脚本本来只跑顶层帧）
- 更多菜单「网页视频自动播放」开关（配置项 `pageAutoplay`，默认关 = 拦截）。关着时站点
  不再自动起播；想恢复站点行为可直接打开。`vvAttachMedia` / `vvResumePageMediaNow` 的
  恢复链路走一次性放行，不会把自己恢复的页面视频又拦掉
- `__vv.apState()` / `__vv.apRestorePreload()` 两个排查入口：看拦了几次、钩子状态与当前
  是否放行

## v0.1.63 — 2026-11-09

### 修复

- 全套第 ④ 阶段连续两轮报 4 项画质菜单失败：上一版把「多页并行播放」的说明改成「只压缩缓冲，画质不变」后，说明文案里出现「画质」二字，UI 矩阵与真实站点测试都用 `/画质/` 宽松匹配菜单行，第一个命中的变成并行播放开关，点开的是错误菜单（档位列表为空、`qIndex=undefined`）。说明改为「只压缩缓冲与内存，码率档位不变」避开关键词；同时把 `scripts/ui-verify.mjs`、`scripts/real-site-test.mjs` 的选择器锚定为行首 `画质：` label，避免别的功能项说明再次污染匹配

## v0.1.62 — 2026-11-09

### 变更

- 补两处与画质红线矛盾的遗留文案：更多菜单「多页并行播放」的说明从「自动压低档位与缓冲」改为「只压缩缓冲，画质不变」，`33-multiplayer.js` 文件头注释删掉「压缩分辨率」。全套第 ④ 阶段把菜单全文打印出来才暴露这处说法，功能逻辑本身在上一版已改完

## v0.1.61 — 2026-11-09

### 变更

- 按「不牺牲视频原来的画质」重排 HLS 档位策略：`vvHlsConfig` 不再按播放器 DOM 尺寸封顶（手机 WebView 里播放器常被 CSS 缩到 360×203，会把 720P/1080P 档直接排除，网页铺满后尺寸还会变）、不再因掉帧降码率（UI 毛玻璃引起的合成掉帧跟视频解码无关，以前打开菜单画面会悄悄变糊）、起播改 `startLevel: -1` 交给 ABR 按 2Mbps 估计自动选档。掉帧改由上一版的 `lowFx` 在 UI 层解决；ABR 按实测带宽自适应保留，那是网络能力而非画质压制
- 解码器自救（`vvCodecRescue` / `MANIFEST_PARSED`）不再设 `autoLevelCapping = 0`，`_forceLow` 只留作诊断标记；三次重试仍做让位与管线重建，toast 不再宣称「已降到最低清晰度」
- 多页并行预算（`vvApplyParallelBudget`）只压缩缓冲与内存，删掉并发 2 页 ≤480P / ≥3 页 ≤360P 的档位压制，保持 `autoLevelCapping = -1`；并发解码器压力由默认的单实例模式兜底。开关 toast、自检面板「软解超载」结论与 `README` 的流畅度说明 / 并行预算表 / 两处测试结论同步改为「画质不封顶」，唯一降档入口是用户在画质菜单手选

### 测试

- `scripts/smoke.mjs` 补 3 项断言锁死 `capLevelToPlayerSize=false` / `capLevelOnFPSDrop=false` / `startLevel=-1`，总数 331 → 334；自救断言标题改为「保留诊断标记（不再据此压画质）」
- `scripts/e2e-verify.mjs` 并行模式两项断言由「限制清晰度上限」改为「画质不封顶」（并发 2 与回到单页都要求 `autoLevelCapping === -1`），缓冲 20s/24MB 与恢复 36s 的断言保留

## v0.1.60 — 2026-11-09

### 新增

- 播放态低特效 `lowFx`（默认开）：播放器根层挂 `.vv-lowfx` 后，菜单 / 加载框 / 错误卡片的大面积 `backdrop-filter` 关闭、背景改实，顶栏 8px 小胶囊保留。MuMu + Via 7.3.3 / WebView 110 实测「播放器 + 更多菜单展开」时半屏 `blur(20px)` 让平均帧间隔 16.7 → 22.34ms、P95 16.67 → 41.66ms、>25ms 长帧率 0.21% → 29.87%；关掉模糊回到稳定 60fps。桌面 headless 走 SwiftShader 两轮结果从 +67% 漂到 +12%，给不了结论，所以以真机数据为准
- 更多菜单「设置」与脚本菜单各加一枚「界面毛玻璃 / 播放界面毛玻璃」开关：想保留观感可一键关掉低特效，切换时立即同步到已打开的播放器，不用等下次重开；配置写进 GM 存储
- 新增 `scripts/perf-playback.mjs`（桌面播放态帧间隔基准：解除 headless 60Hz 节流 + 垫一层只走 transform 的动态像素，逼模糊层每帧重采样）、`e2e/perf-play-android.html` + `scripts/mumu-perf-play.mjs`（MuMu + Via 真机探针，60Hz 下用 >25ms 判跳帧）；`scripts/serve.mjs` 补测试台路径别名。三个场景分别是无菜单 / 默认低特效 / 强制加回毛玻璃，既复现代价也验证降级生效

### 变更

- `vvOnTime` 的当前时间文案改为按秒缓存并写 `textContent`，同秒内多次 timeupdate 不再重建文本节点；时长元素引用缓存，直播分支不再每轮 `getElementById('vv-dur')`；进度条 / 圆点 / 缓冲条的百分比量化到 0.1%（360px 屏上一步 <0.5px，肉眼无差）且相同值跳过 inline style 写入，长视频里能省掉绝大多数无意义写入
- `vvEnsurePlayerRoot` 创建或重挂 ROOT 时都同步 `lowFx` class；关播放器时清掉时间文案缓存，避免下次开播放器沿用旧值；`31-player-x.js` 的 seek 失败恢复路径改走同一套写入函数，两处进度条逻辑不再分叉

### 测试

- `scripts/smoke.mjs` 补 20 项：低特效开关状态机与持久化、时间文案按秒缓存（含小时格式）、进度条量化与跳过写入（含 0%/100% 边界、空元素），总数 311 → 331
- 桌面 / 真机探针的 `glass` 场景改用 `.vv-player-root.vv-lowfx .vv-sheet.vv-sheet` 重复一个 class 顶高优先级：产品低特效规则带 `!important` 且是三段选择器，探针原先注入的 `.vv-sheet` 压不过，computed 值仍是 `none`，强制毛玻璃根本没生效
- 真机回归：v0.1.60 写入 MuMu 的 Via 脚本库后，帧率探针复验 `glass` 长帧率 39.33% / 平均帧间隔 23.47ms，`lowfx`（默认）7.16% / 18.14ms；选集 35/35、小窗与导出浮层 40/40 全过
- README 补「播放态掉帧：毛玻璃的每帧重算」与「播放态模糊层帧率验证」两节、功能列表与脚本菜单/脚本清单两处入口；产物体积说明从过期的 ~490KB 改为 ~780KB（当前 796,387 字节 ≈ 778KB）
- 全套 10 阶段跑两轮：首轮 UI 矩阵偶发 2 项失败（「回前台：播放管线重建 / 自动继续播放」，`srcLen=-1` 是后台恢复时序抖动，单独重跑 98/98 通过），第二轮 10/10 全绿；smoke 331 项、选集 29 项、UI 98 项、网页铺满 41 项均通过，测试重写的 e2e 截图已还原

## v0.1.59 — 2026-11-09

### 修复

- 分享 / 选集浮层开着时，`vvShowBadgeNew` 与 `vvToggleBadge(true)` 仍会把 46px 角标重新置顶到 `<html>` 末尾（同为 `z-index:2147483647`）。本轮真机 40/40 时 `lastElementChild` 就是 `vv-badge show`：角标此刻靠 `display:none` 藏住、没挡住按钮，但 DOM 顺序噪声留着早晚还会抢顶。现在这两处遇到更高优先级浮层直接跳过

### 测试

- 真机断言收紧成「浮层没被面板 / 播放器 / 角标挪到身后」，把三条抢顶路径一起锁住

## v0.1.58 — 2026-11-09

### 修复

- 补上抢顶问题的第二条路径：开着播放器从「更多 → 导出 / 复制链接」打开浮层时，`vvKeepPlayerTop` 每 2.5 秒也会把播放器重新 append 到 `<html>` 末尾，把浮层压到身后（真机 39/40 时抓到，`elementFromPoint` 命中 `vv-player-video`）。播放器巡检现在和面板巡检一样，遇到分享 / 选集浮层就让位；这条同时修好了「从播放器打开选集，2.5 秒后选集浮层被盖住」

### 变更

- 真机测试台把「导出 .m3u」的断言延后到 1.6 秒再上报：Via 会为下载弹系统界面，页面短暂进入后台时未完成的 `fetch` 会被取消，原来两条断言会凭空丢包

### 测试

- `scripts/mumu-pip-share.mjs` 补一条「浮层没被面板或播放器挪到身后」断言，覆盖开着播放器的场景

## v0.1.57 — 2026-11-09

### 修复

- 「画中画」点了没反应：MuMu + Via（WebView 110）实测 `document.pictureInPictureEnabled=false`，`requestPictureInPicture()` 抛 `NotSupportedError: Picture-in-Picture is not available`，系统级画中画在这套 WebView 里根本不提供，旧实现只弹「小窗启动失败」。改为系统画中画不可用/被拒时自动降级成页内悬浮小窗；顺带补 `leavepictureinpicture` 时把 `ROOT.style.display` 还原——原先只藏不还原，即便系统小窗可用，从小窗返回也是一片黑
- 从嗅探面板点「导出」打开的外链浮层约 2 秒后被整块盖住，看着像界面自动关闭：面板与浮层同为 `z-index:2147483647`，面板的定时置顶巡检 `vvKeepPanelTop` 会把自己重新 append 到 `<html>` 末尾，实测 `elementFromPoint` 从命中浮层按钮变成命中面板头部。现在打开分享浮层时先收起嗅探面板，巡检遇到分享/选集浮层或页内小窗时不再抢顶；点「导出 .m3u」触发 Via 系统下载界面、页面恢复可见时也会把浮层重新置顶

### 新增

- 页内悬浮小窗：顶栏「画中画」按钮与更多菜单「页内小窗（悬浮播放）」都能进/出；小窗按视口 46%（封顶 240px）缩成 16:9 的 fixed 窗口，带「还原全屏 / 关闭」按钮，可拖动、轻点还原；小窗里隐藏全屏控制栏并让亮度/音量/seek 手势让位给拖动手势，页面解除冻结可以继续刷

### 测试

- `scripts/smoke.mjs` 补 19 项（292 → 311）：小窗进入/退出的尺寸、定位、冻结状态与幂等性，`pictureInPictureEnabled=false` 与 promise 被拒两条降级路径，面板巡检对分享浮层/选集浮层/小窗的避让
- 新增 `e2e/pip-share-android.html` + `scripts/mumu-pip-share.mjs`：在 MuMu + Via 里验小窗真能开、视频继续播、还原不残留，以及从面板点导出后跨过 2.5 秒巡检浮层仍可点、`只复制链接`/`复制 curl` 后浮层不消失；`scripts/serve.mjs` 补测试台别名路径，README 补对应说明

## v0.1.56 — 2026-11-09

### 新增

- `__vv` 调试句柄补一个只读 `get(key, def)`：Via 里 `vvSet` 优先走 `GM_setValue`（脚本私有存储），页面 JS 读 `localStorage` 永远看不到 `autoNextLast` 这类跨页标记，真机上没法验证「选集跳页后自动续播」到底写没写。只在 `?vvdebug=1` 时挂载，正式运行零开销
- `e2e/episodes-android.html`（MuMu + Via 自驱动真机测试台，页面自己跑断言并 POST 上报）与 `scripts/mumu-episodes.mjs`（adb 连接、端口映射、拉起页面、抓浮层截图、汇总上报）：桌面 Chromium 测不出 Via 的 360×520 WebView 视口、工具栏占位和 GM 私有存储，这一层只能在真实 Via 里验
- `scripts/serve.mjs` 增加 `/e2e/episodes-android-<任意>.html` 别名映射：Via 按 URL 路径缓存页面，每轮换新路径名才不会跑旧测试台

### 测试

- 真机测试台修两个只有 Via 才暴露的问题：剧集链接的 query 跟随当前页（原来固定 `?vvdebug=1`，真机 URL 带 `&expect=<版本>` 时点集数会丢 query，Via 当成整页导航重载，测试跑两遍、当前集从 3 漂到 5）；每轮上报带唯一 `runId`，驱动只统计本轮，避免旧标签串数据
- 真机驱动的系统截图改到 `.tmp/` 留档：`adb screencap` 抓的是 SurfaceFlinger 合成帧，拍不到 Via WebView 里挂在 `documentElement` 下的 fixed 浮层，放 `e2e/` 会被误读成「选集没做出来」；结论以页内 DOM 断言为准
- README 补「选集真机验证（MuMu + Via）」一节：35 项结果、GM 私有存储与整页重载两个坑、截图限制，并把新测试台与驱动写进脚本清单

## v0.1.55 — 2026-11-09

### 修复

- 只换 URL 锚点的选集（SPA 常见的 `#/play/5`）点了没反应：原来按「去掉 # 后地址是否相同」判断，会把所有锚点式分集都误判成「已经在当前集」。现在同文档不同锚点走原地切集路径——先改 hash 交给站点 hashchange，再重新嗅探拿新一集的视频地址；地址完全一样才提示「已经在当前集」

## v0.1.54 — 2026-11-09

### 修复

- 选集的「嗅探到的视频」组一开始一条都出不来：集号复用了连播用的 `vvNumInfo`（取 URL 里最后一个数字），`ep1.mp4` / `ep2.mp4` 会被扩展名里的 `4` 一律读成第 4 集，去重后只剩一条。改成只从文件名主干（去掉扩展名）里取最后一段数字，smoke 里「直链集号来自 URL」这条断言就是抓这个 bug 的

## v0.1.53 — 2026-11-09

### 新增

- 新增「选集」功能（`src/46-episodes.js`）：从页面 `a[href]` / `data-*` 元素里按集数文本 + URL 数字模板认出本剧的剧集列表，做成网格浮层，当前集高亮、最多 200 集。两类来源分开摆：页面链接点开会跳页并自动续播，已嗅探到的同模板媒体直链点开不跳页、直接换源
- 四个入口：播放器顶栏胶囊最左的「选集」按钮、播放器「更多 → 选集」、嗅探面板头部「选集」、脚本菜单「选集（打开剧集列表）」；另加「选集 诊断」和「选集跳页后自动播放」开关（默认开）
- 站点用 JS 原地切集（元素没有可跳转 href）时，选集替用户点一下该元素并在 1.5 秒后重新嗅探，吐出新地址就换源；没跳页时清掉自动续播标记，避免下次刷新页面莫名自动播
- `e2e/episodes.html` 选集测试台：24 集同模板链接 + 外域推荐位 / 预告 / 年份 / 分页导航等干扰链接

### 变更

- 「连播」的 `autoNextLast` 通道现在带 `why:'ep'` 与集号：选集跳页后的自动播放提示改成「选集：自动播放第 N 集」，并受新增的 `epAutoPlay` 配置控制
- `vvShowCS()` 在选集浮层打开期间不启动控制栏自动收起（与底部菜单同一规则）；关闭播放器时一并收起选集浮层，避免这个挂在 `<html>` 上的独立层落单留在页面上
- 「关于」补上选集功能与其限制说明；README 补功能章节、目录、测试脚本与命令

### 修复

- 关闭播放器时残留的「控制栏自动收起」定时器会在 4.5 秒后对已置空的 `ROOT` 抛空指针：现在关播放器时清掉计时器，定时器回调也加空值兜底（选集跳页会新触发一次关播放器，这条路径更容易撞到）

### 测试

- smoke 新增 21 条选集断言（集数文本识别 / 集号排序 / 外域与预告排除 / 分页导航误判 / 当前页模板加权 / 直链分组 / 诊断字段），271 → 292 项
- 新增 `scripts/episodes-verify.mjs`：真实 Chrome 验证 29 项（真实 DOM 识别、网格渲染、当前集高亮、浮层层级、360px 窄屏、跳页续播标记、直链换源、收尾无残留）
- `pagefs-verify.mjs` 顶栏按钮顺序断言改为五枚（`episodes,pip,fs,webfs,download`）；`test-all.mjs` 纳入第 ⑩ 阶段选集验证

## v0.1.52 — 2026-11-09

### 新增

- 新增本文件：逐版本记录改了什么，格式参考 Keep a Changelog，并补全 0.1.3 → 0.1.51 的历史脉络
- `build.mjs` 增加变更记录联动：只要「未发布」段有内容、且当前版本还没有条目，就自动定版为
  `## v当前版本 — 日期` 并补一个空的「未发布」段；「未发布」为空又查不到当前版本条目时打印醒目警告。
  定版条件不看本次构建有没有升版本，所以「先 build 后补记」也能自愈；只提醒、不阻断构建

### 变更

- 项目约定：每次改动（含只改文档、注释、测试断言）都要先在「未发布」段写清改了什么、为什么改
- 支持「几个版本合并成一条」：条目可写成区间 `## v0.1.53–v0.1.55 — 日期`。
  定版时从「已记录的最高版本 + 1」自动算起点，跨了几版就写区间，中间那些过渡版本不必单独成条；
  校验也按区间判断，落在区间内的版本都算已记录
- README「开发」章节补上变更记录的用法与 `CHANGELOG.md` 的目录说明

## v0.1.51 — 2026-11-09

### 变更

- 文档与注释收尾：README 全面改为「网页铺满」口径，源码与测试脚本里残留的旧名一并清理

## v0.1.50 — 2026-11-09

### 变更

- 改名：「页面全屏」→「网页铺满」。实测确认我们的代码从不触碰浏览器栏，栏的显隐只由 Via 手势决定，
  因此去掉「保留状态栏」这一说法，改为如实描述「把站点播放器放大到可视区」
- 删除 `vvPageFsRevealBars` / `vvPageFsRevealSoon` / `VV_PAGEFS_NUDGE` 及其调用点：
  真机上 `window.scrollTo` 唤不回 Via 的地址栏（`innerHeight` 始终停在隐藏态的 616），纯属无效逻辑

### 移除

- 移除 `html.vv-pagefs-lock` 滚动锁（`overflow:hidden`）：既叫不回栏，又让用户无法上滑唤回，属于负优化

### 测试

- smoke 271 项、pagefs-verify 41 项（新增「铺满不锁页面滚动」断言）

## v0.1.47 — 2026-11-06

### 修复

- 退出铺满后祖先元素仍残留 `vv-pagefs-inner-anc` 类（桌面环境测不出，MuMu 真机对比 class 时发现）

### 测试

- pagefs-probe 27 项（新增「退出后祖先 class 零残留」断言）
- MuMu + Via 真机三场景验证：普通 video / transform 包裹 / iframe 播放器

## v0.1.46 — 2026-11-06

### 修复

- **点了完全没反应**的三种页面结构：
  - `<video>` 位于 open shadow root 内：外层样式表穿不进 shadow root，改为把规则注入 root 内部再挂 class
  - `<video>` 位于 iframe 内：iframe 本身拉满，同源时再往内注入样式让内层视频跟着满（否则只是空框变大）
  - 画面画在 `<canvas>` 上、`<video>` 只是 0 尺寸解码器：video 与 iframe 都挑不出时才用 canvas 兜底
- 顶层小广告 video 会顶掉 iframe 里的大播放器：改为按「面积 + 是否在播」比较取大者

### 新增

- 脚本菜单「网页铺满 诊断（点了没反应时用）」：报出 video / shadow video / iframe / canvas 数量与最终选中目标
- `scripts/pagefs-probe.mjs`：10 种真实站点布局的复现探针

### 测试

- smoke 267 项

## v0.1.39 — 2026-11-06

### 新增

- 播放器顶栏「沉浸全屏」右侧新增「页面全屏」按钮，两枚全屏双向互斥，点亮态与 `aria-pressed` 由同一状态源驱动

### 变更

- 播放器打开时网页层右上角的退出胶囊自动隐藏，避免顶栏出现两个出口

### 测试

- smoke 259 项、pagefs-verify 40 项（含顶栏按钮顺序、360px 窄屏不溢出）

## v0.1.38 — 2026-11-06

### 新增

- 「页面全屏」：纯 CSS 把网页主视频铺满 WebView 可视区，**不调用 `requestFullscreen()`**，
  Via 地址栏与底部工具栏不受影响；只加 class 不写 inline style、不搬动 video 节点，退出时摘 class 即零残留
- 新模块 `src/45-pagefs.js`、脚本菜单开关、右上角常驻「退出页面全屏」胶囊
- 祖先 `transform / filter / perspective` 会破坏 `position:fixed`，按需临时清理并还原
- `scripts/pagefs-verify.mjs`：真实 Chrome 验证

### 测试

- smoke 234 → 255 项

## v0.1.36–0.1.37 — 2026-11-06

- 页面全屏功能开发过程中的中间构建，无独立功能变更

## v0.1.35 — 2026-11-06

### 变更

- 站点信息全面匿名化，实测清单与产物移出仓库

## v0.1.34 — 2026-11-06

### 修复

- 补回内联 hls.js 的 Apache-2.0 声明与版权 banner

### 变更

- 公开文案去掉具体平台名

## v0.1.33 — 2026-11-04

### 变更

- 重做播放窗口的视觉与交互

### 修复

- 站点样式泄漏进播放器

## v0.1.22 — 2026-11-04

### 变更

- 增强多播放器支持与嗅探能力，完善构建与端到端测试

## v0.1.3 — 2026-11-02

- 初始版本：视频嗅探、悬浮角标、mp4 / m3u8 播放、手势调节、倍速、进度记忆、连播、下载
