# dsh-qqmusic-player

QQ 音乐悬浮播放器插件,为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) 打造:
扫码登录、歌单浏览、歌曲本地缓存、宿主音频流代理、顺序循环播放,一个悬浮球即开即用。

已发布 npm: [`dsh-qqmusic-player`](https://www.npmjs.com/package/dsh-qqmusic-player)

![预览截图](assets/screenshot.png)

## 功能特性

- 🎵 **扫码登录** QQ 音乐(xui.ptlogin2 协议,登录态持久化,重启 DSH 免重新扫码)
- 📀 **歌单浏览**:创建的歌单 + "我喜欢",歌曲列表支持点播与"播放全部"
- ⚡ **歌单本地缓存**:打开过的歌单秒开(24h 有效、上限 20 个 LRU、落盘持久),歌曲列表头部 `↻` 一键强制刷新
- 🔊 **完整播放控制**:上一首/下一首、播放暂停、进度条拖动、音量滑块(0~100%)与静音
- 🖱️ **悬浮球交互**:悬停展开面板(纯 hover 语义,带 180ms 宽限防误收起)、可拖拽到任意位置(自动钳制视口内,窗口缩放/全屏切换不丢失)
- 🚫 **无版权/会员歌曲**自动跳过并提示
- 🍃 **零依赖零构建**:宿主半 + 浏览器半均为手写纯 JS,无任何第三方运行时依赖

## 安装

> ⚠️ **安装完成后必须重启 DeepSeek Harness 才生效**(配置树在启动时组合,运行中不会热加载)。
>
> 💡 **若安装输出 `Already up to date` 且 `downloaded 0, added 0`,说明包没装上**:
> 较新版本的 pnpm 带供应链防护(最短发布年龄策略),会静默跳过刚发布不久的包。
> 解决:在 profile 目录(`~/.dsh/profiles/web`)手动执行一次
> `pnpm add dsh-qqmusic-player`,pnpm 会提示将其加入 `minimumReleaseAgeExclude`
> 白名单并完成安装;数日冷却期过后 `npx` 安装即可直接生效。

### 方式一:npx 按包名安装(推荐)

```sh
npx @deepseek-ai/dsh plugin --profile web add dsh-qqmusic-player
```

### 方式二:GitHub 直装

```sh
npx @deepseek-ai/dsh plugin --profile web add github:roberts9012062/dsh-qqmusic-player
```

### 方式三:tarball 离线安装

从本仓库 `dist/` 目录下载 tgz 后:

```sh
npx @deepseek-ai/dsh plugin --profile web add ./dsh-qqmusic-player-<版本>.tgz
```

## 更新与卸载

```sh
# 更新到最新版
npx @deepseek-ai/dsh plugin --profile web update dsh-qqmusic-player

# 卸载
npx @deepseek-ai/dsh plugin --profile web remove dsh-qqmusic-player

# 验证插件层已挂载(应出现 "# == dsh-qqmusic-player" 层)
npx @deepseek-ai/dsh --profile web --dump-config
```

## 使用方法

1. 安装并重启 DSH 后,页面右上角出现**绿色音符悬浮球**
2. 鼠标悬停到球上,面板展开;移开鼠标面板自动收起
3. 首次使用点击**「扫码登录 QQ 音乐」**,手机 QQ 扫码并在手机上确认
4. 点开歌单 → 点击任意歌曲从该首开始**顺序循环播放**,或点「▶ 播放全部」
5. 面板底部为正在播放区:封面、进度条、上一首/播放暂停/下一首、音量
6. 点击音量图标弹出滑块,拖动调节音量,或一键静音
7. 悬浮球可按住拖到屏幕任意位置;歌单有更新时点歌曲列表头部 `↻` 强制刷新

## 架构简述

```
浏览器(Client)                     DSH Node 进程(Host)
─────────────                      ─────────────────────
悬浮播放器 UI  ──fetch POST──▶   /qqp/rpc/<method> 路由(8 个方法)
<audio> ◀── /qqp/stream?mid=…  webServer 路由: vkey 取直链 → spawn curl → 实时转发音频
                                  扫码登录: xui.ptlogin2.qq.com(走 curl + cookie 罐)
                                  数据: c.y.qq.com / u.y.qq.com 官方接口(不走第三方)
```

- 宿主半 `lib/index.js`:Cordis 插件(name/inject/apply),注册 `/qqp/rpc` 与 `/qqp/stream` 两个前缀路由
- 浏览器半 `lib/client.js`:`window.__ModuleLoader__.load` 形态,React 悬浮球注入 `shell.overlay` 槽位
- 运行时数据(登录态、接口缓冲、歌单缓存)存放于 DSH 数据目录,卸载插件不影响

## 开源协议

[MIT License](./LICENSE) —— 任何人都可以自由使用、复制、修改、合并、发布、分发、再许可及销售本软件,**任何人都可以修改使用**,仅需保留版权声明与许可声明。

## 社区

本项目已链接认可 [LINUX DO](https://linux.do/) 社区。

> [LINUX DO](https://linux.do/) —— 真实、友善、纯粹的交流社区
