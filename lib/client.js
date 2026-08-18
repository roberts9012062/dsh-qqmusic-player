/**
 * ============================================================================
 * dsh-qqmusic-player 浏览器半侧(client half)—— QQ 音乐悬浮播放器的"前端"
 * ============================================================================
 *
 * 【来源】动态插件 qqmu-2 (pkg-19) 的 client.js 移植为正式落盘插件。
 *   - 以官方客户端 bundle 形态注册: window.__ModuleLoader__.load({ id, factory })
 *   - factory 里 require('react') 取 React(不能自己打包, 由 DSH 外壳提供)
 *   - 原 host.call RPC 通道改为 fetch POST /qqp/rpc/<method>
 *   - 原 timer 服务改为原生 setInterval
 *
 * 【交互】
 *   - 纯 hover 交互(v1.0.4): 鼠标在悬浮球或面板热区内→面板显示;
 *     移出热区→宽限 180ms 后消失(宽限防穿越球与面板间空隙时闪没);
 *     点击球不作为面板开关(未移动的点击为无操作)
 *   - 拖拽: 指针捕获 + 直接 DOM 移动(拖动过程零 React 渲染, 不影响手)
 *     · pkg-19 修复①: dragRef 必须组件外单例, 否则每渲染重建导致拖拽中断
 *     · pkg-19 修复②: 拖动即钳制视口内 + resize 监听拉回, 全屏↔窗口切换不消失
 *   - 面板: 未登录→扫码登录; 已登录→歌单列表 → 歌曲列表(点播/播放全部)
 *   - 播放: <audio> 经由 /qqp/stream 同源代理, 顺序循环(onEnded→下一首)
 *   - 音量(v1.1.1): 点击音量图标弹出滑块(0~100%)+静音按钮; 拖动实时生效,
 *     从 0 拖起自动解除静音, 静音保留原音量值
 * ============================================================================
 */
window.__ModuleLoader__.load({
	// 插件唯一 ID, 必须与 package.json 的 name 一致
	id: 'dsh-qqmusic-player',

	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;

		// ---- 从 DSH 外壳拿 React ----
		var React = require('react');
		var h = React.createElement;

		// ============================================================================
		// 内联 CSS —— 注入一次(官方插件标准做法)
		// ============================================================================
		var css = [
			'.qqp-root{position:fixed;top:96px;right:12px;z-index:2147483000;font-family:-apple-system,\'Segoe UI\',\'Microsoft YaHei\',sans-serif;color-scheme:dark;will-change:left,top}',
			'.qqp-btn{width:46px;height:46px;border-radius:50%;background:linear-gradient(135deg,#36d483,#1f9d5e);border:none;color:#fff;display:flex;align-items:center;justify-content:center;cursor:grab;box-shadow:0 4px 16px rgba(0,0,0,.4);position:relative;font-size:20px;user-select:none;-webkit-user-select:none;-webkit-user-drag:none;user-drag:none;touch-action:none}',
			'.qqp-btn:active{cursor:grabbing}',
			'.qqp-badge{position:absolute;top:0;right:0;width:11px;height:11px;border-radius:50%;background:#ff4d4f;border:2px solid #fff}',
			'.qqp-eq{display:flex;gap:2px;align-items:flex-end;height:18px}',
			'.qqp-eq i{width:3px;background:#fff;border-radius:2px;animation:qqpB 1s ease-in-out infinite}',
			'.qqp-eq i:nth-child(2){animation-delay:.18s}.qqp-eq i:nth-child(3){animation-delay:.36s}.qqp-eq i:nth-child(4){animation-delay:.54s}',
			'@keyframes qqpB{0%,100%{height:4px}50%{height:18px}}',
			'.qqp-panel{position:fixed;top:96px;right:58px;width:330px;max-width:calc(100vw - 90px);max-height:74vh;background:rgba(24,26,31,.95);backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,.12);border-radius:16px;box-shadow:0 14px 44px rgba(0,0,0,.55);display:flex;flex-direction:column;overflow:hidden;color:#e8eaed}',
			'.qqp-phead{padding:10px 12px;border-bottom:1px solid rgba(255,255,255,.08);display:flex;align-items:center;justify-content:space-between;gap:8px}',
			'.qqp-plist{overflow-y:auto;flex:1;padding:6px;min-height:80px;max-height:44vh}',
			'.qqp-pl{display:flex;gap:10px;align-items:center;padding:7px 8px;border-radius:10px;cursor:pointer}',
			'.qqp-pl:hover{background:rgba(255,255,255,.08)}',
			'.qqp-pl img{width:38px;height:38px;border-radius:8px;object-fit:cover;background:#2a2d33;flex:none}',
			'.qqp-pl .qqp-t{flex:1;min-width:0}',
			'.qqp-n{font-size:13px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
			'.qqp-s{font-size:11px;color:#9aa0a8;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
			'.qqp-songrow{display:flex;gap:8px;align-items:center;padding:6px 8px;border-radius:8px;cursor:pointer}',
			'.qqp-songrow:hover{background:rgba(255,255,255,.08)}',
			'.qqp-songrow .qqp-idx{width:20px;text-align:center;color:#9aa0a8;font-size:11px;flex:none}',
			'.qqp-songrow .qqp-t{flex:1;min-width:0}',
			'.qqp-songrow.qqp-on{background:rgba(54,212,131,.14)}',
			'.qqp-songrow.qqp-on .qqp-idx{color:#36d483}',
			'.qqp-vhead{display:flex;align-items:center;gap:8px;padding:8px 10px 4px;border-bottom:1px solid rgba(255,255,255,.06);margin-bottom:4px}',
			'.qqp-back{background:none;border:none;color:#9aa0a8;font-size:15px;cursor:pointer;padding:2px 4px;line-height:1}',
			'.qqp-back:hover{color:#fff}',
			'.qqp-vtitle{flex:1;font-size:13px;font-weight:600;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
			'.qqp-playall{background:rgba(54,212,131,.18);border:1px solid rgba(54,212,131,.5);color:#36d483;border-radius:8px;padding:4px 10px;font-size:12px;cursor:pointer;flex:none}',
			'.qqp-playall:hover{background:rgba(54,212,131,.3)}',
			'.qqp-empty{padding:24px 12px;text-align:center;color:#9aa0a8;font-size:12px}',
			'.qqp-now{padding:10px 12px;border-top:1px solid rgba(255,255,255,.08);display:flex;flex-direction:column;gap:6px}',
			'.qqp-now1{display:flex;gap:10px;align-items:center}',
			'.qqp-now1 img{width:42px;height:42px;border-radius:8px;object-fit:cover;flex:none}',
			'.qqp-songname{font-size:12.5px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
			'.qqp-songmeta{font-size:11px;color:#9aa0a8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
			'.qqp-ctrl{display:flex;align-items:center;gap:14px;justify-content:center;position:relative}',
			'.qqp-cbtn{background:none;border:none;color:#e8eaed;cursor:pointer;font-size:16px;padding:2px;line-height:1}',
			'.qqp-cbtn:hover{color:#36d483}',
			'.qqp-cbtn.qqp-main{font-size:22px}',
			'.qqp-volpop{position:absolute;bottom:36px;left:50%;transform:translateX(-50%);background:rgba(32,34,40,.98);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:8px 10px;display:flex;align-items:center;gap:8px;box-shadow:0 8px 24px rgba(0,0,0,.4);z-index:10}',
			'.qqp-volpop input{width:110px;accent-color:#36d483;height:4px;cursor:pointer}',
			'.qqp-volnum{font-size:10.5px;color:#9aa0a8;width:32px;text-align:right;flex:none}',
			'.qqp-prog{display:flex;align-items:center;gap:8px;font-size:10.5px;color:#9aa0a8}',
			'.qqp-prog input{flex:1;accent-color:#36d483;height:4px;cursor:pointer}',
			'.qqp-modal{position:fixed;inset:0;z-index:2147483002;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center}',
			'.qqp-card{width:300px;background:rgba(24,26,31,.98);border-radius:16px;padding:20px;text-align:center;box-shadow:0 18px 60px rgba(0,0,0,.6);position:relative}',
			'.qqp-card .qqp-close{position:absolute;top:8px;right:12px;background:none;border:none;color:#9aa0a8;font-size:18px;cursor:pointer}',
			'.qqp-qr{width:208px;height:208px;border-radius:10px;margin:12px auto;object-fit:contain;background:#fff;padding:6px}',
			'.qqp-msg{font-size:13px;color:#cfd3d8;min-height:20px;margin:6px 0;word-break:break-all}',
			'.qqp-mini{background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.16);color:#fff;border-radius:8px;padding:6px 14px;font-size:13px;cursor:pointer}',
			'.qqp-mini:hover{background:rgba(255,255,255,.2)}',
			'.qqp-error{margin:6px 0;font-size:11px;color:#ff7875;word-break:break-all;max-height:60px;overflow:auto}',
			'.qqp-logbtn{background:none;border:none;color:#9aa0a8;font-size:11px;cursor:pointer;padding:2px 6px}',
			'.qqp-logbtn:hover{color:#ff7875}',
			'.qqp-loading{color:#9aa0a8;font-size:12px;padding:16px;text-align:center}',
			'.qqp-pin{color:#36d483}',
		].join('\n');
		var styleEl = document.createElement('style');
		styleEl.textContent = css;
		document.head.appendChild(styleEl);

		// ---- RPC: fetch 替代原动态插件的 host.call ----
		function rpc(method, args) {
			return fetch('/qqp/rpc/' + method, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(args || {}),
			}).then(function (r) { return r.json() })
				.catch(function (e) { return { error: String(e && e.message || e) } });
		}

		// 拖拽上下文必须组件外单例: 若声明在 Player 组件内, 每次渲染都会重建
		// 一个全新的 { current: null }, 拖动一旦触发 setState 重渲染,
		// 新绑定的事件闭包读到的就是空上下文, 拖拽立即中断(pkg-19 修复①的根因)。
		// 拖拽上下文必须组件外单例: 若声明在 Player 组件内, 每次渲染都会重建
		// 一个全新的 { current: null }, 拖动一旦触发 setState 重渲染,
		// 新绑定的事件闭包读到的就是空上下文, 拖拽立即中断(pkg-19 修复①的根因)。
		var dragRef = { current: null };

		// <audio> 与悬浮球根节点的引用也必须组件外单例: 声明在组件内时每次渲染
		// 都会重建, React 重挂 ref 会先把"旧 holder".current 清成 null 再挂到新
		// holder 上; 而进度定时器(useEffect)闭包捕获的是创建时那次渲染的旧
		// holder —— 播放触发 onPlay→setPlaying 重渲染后, 定时器里读到的
		// elHolder.current 已经是 null, 进度条从此不再走(v1.0.2 根因)。
		var elHolder = { current: null };
		var rootHolder = { current: null };

		// 面板收起宽限定时器(组件外单例, 道理同 dragRef): 鼠标从悬浮球移向面板要
		// 穿过两者之间的空隙, 若 mouseleave 立即收起, 面板会在途中被卸载, 表现为
		// "鼠标快速移过去面板就消失"。改为离开热区后宽限 180ms 再收起, 期间回到
		// 球或面板任意一侧即取消(v1.0.4 恢复: 纯 hover 交互下该机制必需)。
		var hoverTimer = { id: null };

		function Player() {
			const [session, setSession] = React.useState('loading');
			const [qr, setQr] = React.useState('');
			const [qrMsg, setQrMsg] = React.useState('');
			const [loginId, setLoginId] = React.useState('');
			const [uin, setUin] = React.useState('');
			const [modal, setModal] = React.useState(false);
			// 纯 hover 交互(v1.0.4): 鼠标在球或面板热区内→面板显示, 移出→消失;
			// 点击球不作为面板开关(拖拽判定照常, 未移动的点击为无操作)
			const [hovered, setHovered] = React.useState(false);
			const [updating, setUpdating] = React.useState(false);
			const [playlists, setPlaylists] = React.useState([]);
			const [view, setView] = React.useState(null);
			const [songs, setSongs] = React.useState([]);
			const [cur, setCur] = React.useState(-1);
			const [playing, setPlaying] = React.useState(false);
			const [prog, setProg] = React.useState({ cur: 0, dur: 0 });
			const [muted, setMuted] = React.useState(false);
			// 音量(0~1)与音量弹层开关(v1.1.1): 点击音量图标弹出滑块调节
			const [volume, setVolumeState] = React.useState(1);
			const [volOpen, setVolOpen] = React.useState(false);
			const [err, setErr] = React.useState('');
			const [pos, setPos] = React.useState(null);
			const [plName, setPlName] = React.useState('');
			const panelOpen = hovered;

			// —— hover 宽限收起: 穿越球与面板之间的空隙时面板不闪没 ——
			function scheduleHide() {
				if (hoverTimer.id) clearTimeout(hoverTimer.id);
				hoverTimer.id = setTimeout(function () { hoverTimer.id = null; setHovered(false); setVolOpen(false) }, 180);
			}
			function cancelHide() {
				if (hoverTimer.id) { clearTimeout(hoverTimer.id); hoverTimer.id = null }
			}

			function loadPlaylists() {
				setUpdating(true);
				rpc('playlists').then(function (r) {
					if (r && r.playlists) setPlaylists(r.playlists);
					else if (r && r.error) setErr(r.error);
					setUpdating(false);
				}).catch(function (e) { setErr(String(e && e.message || e)); setUpdating(false) });
			}

			React.useEffect(function () {
				rpc('session').then(function (r) {
					if (r && r.ok) { setUin(r.uin); setSession('ok'); loadPlaylists() }
					else setSession('anon');
				}).catch(function () { setSession('anon') });
			}, []);

			function startLogin() {
				setModal(true); setQrMsg('正在生成二维码...'); setQr(''); setErr(''); setSession('qr');
				rpc('login/init').then(function (r) {
					if (r && r.qr) { setQr(r.qr); setQrMsg('请使用手机QQ扫码登录'); setLoginId(r.id || '') }
					else if (r && r.error) { setQrMsg('生成失败: ' + r.error); setSession('anon') }
					else { setQrMsg('生成失败: 未返回二维码'); setSession('anon') }
				}).catch(function (e) { setQrMsg('生成失败: ' + String(e && e.message || e)); setSession('anon') });
			}

			function doLogout() {
				rpc('login/logout').then(function () {
					setSession('anon'); setUin(''); setPlaylists([]); setSongs([]); setCur(-1); setPlName(''); setView(null); setHovered(false);
					var el = elHolder.current;
					if (el) { el.pause(); el.removeAttribute('src') }
				}).catch(function () {});
			}

			function playAt(i) {
				if (!songs.length) { setErr('请先打开一个歌单'); return }
				var n = songs.length;
				var idx = ((i % n) + n) % n;
				setCur(idx);
				var el = elHolder.current;
				if (el) {
					el.src = '/qqp/stream?mid=' + encodeURIComponent(songs[idx].mid);
					setErr('');
					el.play().catch(function () {
						setErr('播放失败(可能无版权或需会员)，已跳过');
						setTimeout(function () { playAt(idx + 1) }, 300);
					});
				}
			}
			function playSongFrom(idx) { playAt(idx) }

			function openPlaylist(pl, force) {
				setUpdating(true); setErr('');
				// force=true 绕过宿主本地缓存强制重新拉取(歌曲列表头部"↻"按钮)
				rpc('playlist/songs', { tid: pl.tid, force: !!force }).then(function (r) {
					if (r && r.songs) { setSongs(r.songs); setPlName(pl.name); setView({ tid: pl.tid, name: pl.name }) }
					else if (r && r.error) setErr(r.error);
					setUpdating(false);
				}).catch(function (e) { setErr(String(e && e.message || e)); setUpdating(false) });
			}

			function togglePlay() {
				var el = elHolder.current;
				if (!el || cur < 0) return;
				if (el.paused) el.play().catch(function () {});
				else el.pause();
			}
			function next() { playAt(cur + 1) }
			function prev() { playAt(cur - 1) }
			function seek(v) {
				var el = elHolder.current;
				if (el) { el.currentTime = v; setProg({ cur: v, dur: prog.dur }) }
			}
			function toggleMute() {
				var el = elHolder.current;
				if (el) { el.muted = !el.muted; setMuted(el.muted) }
			}
			// 设置音量(0~1): 拖动滑块实时生效; 从 0 拖起自动解除静音,
			// 静音状态下取消静音可恢复原有音量值
			function setVolume(v) {
				var nv = Math.max(0, Math.min(1, v));
				setVolumeState(nv);
				var el = elHolder.current;
				if (el) {
					el.volume = nv;
					if (nv > 0 && el.muted) { el.muted = false; setMuted(false) }
				}
			}
			function toggleVol() { setVolOpen(function (p) { return !p }) }

			// 登录轮询: 每 2 秒查一次扫码状态(原生 setInterval, 卸载时清理)
			React.useEffect(function () {
				if (!loginId || session !== 'qr') return;
				var stopped = false;
				function step() {
					rpc('login/check', { id: loginId }).then(function (r) {
						if (stopped) return;
						if (r && r.code === 67) setQrMsg('已扫码，请在手机上确认登录');
						else if (r && r.code === 66) setQrMsg('等待扫码...');
						else if (r && r.code === 65) setQrMsg('二维码已过期，请点击刷新');
						else if (r && r.code === 0) {
							setQrMsg('登录成功，正在获取歌单...');
							rpc('login/finish', { id: loginId, jump: r.jump || '' }).then(function (f) {
								if (stopped) return;
								if (f && f.ok) { setUin(f.uin); setSession('ok'); setModal(false); setLoginId(''); loadPlaylists() }
								else { setQrMsg('登录失败: ' + ((f && (f.error || f.jarTail)) || '未知错误')); setLoginId(''); setSession('anon') }
							}).catch(function (e) { if (!stopped) { setQrMsg('登录失败: ' + String(e && e.message || e)); setLoginId(''); setSession('anon') } });
						}
						else if (r && r.error) setQrMsg('查询失败: ' + r.error);
					}).catch(function (e) { if (!stopped) setQrMsg('查询异常: ' + String(e && e.message || e)) });
				}
				var iv = setInterval(step, 2000);
				return function () { stopped = true; clearInterval(iv) };
			}, [loginId]);

			// 播放进度: 每 500ms 刷新一次
			// dur 兜底: /qqp/stream 是无 Content-Length 的流式响应, 浏览器在时长
			// 未知时 duration 可能为 Infinity, 此时用"当前位置+60s"做虚拟总长,
			// 保证进度条可走、时间可显示; 后续 durationchange 到真实值会自然修正。
			React.useEffect(function () {
				if (cur < 0) return;
				var iv = setInterval(function () {
					var el = elHolder.current;
					if (el) setProg({ cur: el.currentTime || 0, dur: isFinite(el.duration) ? el.duration : (el.currentTime || 0) + 60 });
				}, 500);
				return function () { clearInterval(iv) };
			}, [cur]);

			// 视口尺寸变化(F11 全屏切换/最大化还原/改窗口大小/浏览器缩放)时,
			// 把已保存的悬浮球位置重新钳制回视口内; 否则球会停留在视口外"消失",
			// 只有切回大视口(全屏)才能看到(pkg-19 修复②)。位置一旦钳制即固化。
			React.useEffect(function () {
				function onResize() {
					setPos(function (p) {
						if (!p) return p;
						var x = Math.max(0, Math.min(p.x, window.innerWidth - 58));
						var y = Math.max(0, Math.min(p.y, window.innerHeight - 58));
						return (x === p.x && y === p.y) ? p : { x: x, y: y };
					});
				}
				window.addEventListener('resize', onResize);
				return function () { window.removeEventListener('resize', onResize) };
			}, []);

			// —— 拖拽: 指针捕获 + 直接改 DOM(拖动过程不触发 React 渲染)——
			function onBtnDown(e) {
				if (e.button !== 0) return;
				if (e.preventDefault) e.preventDefault();
				var rect = rootHolder.current ? rootHolder.current.getBoundingClientRect() : { left: 0, top: 0 };
				dragRef.current = { sx: e.clientX, sy: e.clientY, bx: rect.left, by: rect.top, moved: false, x: rect.left, y: rect.top };
				try { if (e.currentTarget && e.currentTarget.setPointerCapture) e.currentTarget.setPointerCapture(e.pointerId) } catch (err) {}
			}
			function onBtnMove(e) {
				var d = dragRef.current;
				if (!d) return;
				var dx = e.clientX - d.sx;
				var dy = e.clientY - d.sy;
				if (!d.moved && (Math.abs(dx) + Math.abs(dy) > 4)) {
					d.moved = true;
					// 拖动球时临时收起面板, 避免面板跟着球跑遮挡视线
					setHovered(false);
				}
				if (!d.moved) return;
				// 拖动过程中即钳制在当前视口内(46 为悬浮球直径), 防止把球拖出屏幕
				var x = Math.max(0, Math.min(d.bx + dx, window.innerWidth - 46));
				var y = Math.max(0, Math.min(d.by + dy, window.innerHeight - 46));
				d.x = x; d.y = y;
				var el = rootHolder.current;
				if (el) { el.style.left = x + 'px'; el.style.top = y + 'px'; el.style.right = 'auto' }
			}
			function onBtnUp(e) {
				var d = dragRef.current;
				if (!d) return;
				dragRef.current = null;
				try { if (e.currentTarget && e.currentTarget.releasePointerCapture) e.currentTarget.releasePointerCapture(e.pointerId) } catch (err) {}
				if (d.moved) setPos({ x: d.x, y: d.y });
			}

			var activeDrag = (dragRef.current && dragRef.current.moved) ? { x: dragRef.current.x, y: dragRef.current.y } : null;
			var rootStyle = activeDrag ? { left: activeDrag.x, top: activeDrag.y, right: 'auto' } : (pos ? { left: pos.x, top: pos.y, right: 'auto' } : null);
			// 面板位置以"钳制到视口内"的球坐标为基准(58 = 球直径46 + 12px 边距):
			// 球在视口右半边 → 面板朝左展开; 球被拖到左边缘 → 面板朝右展开, 避免盖住球或跑出视口
			var ballX = pos ? Math.min(pos.x, window.innerWidth - 58) : 0;
			var ballY = pos ? Math.min(pos.y, window.innerHeight - 58) : 0;
			var panelStyle = pos ? { left: (ballX > 380 ? ballX - 342 : ballX + 52), top: ballY, right: 'auto', width: '330px' } : null;
			var logo = null;
			if (session === 'ok') logo = playing ? h('div', { className: 'qqp-eq' }, h('i'), h('i'), h('i'), h('i')) : h('span', null, '♪');
			else logo = h('span', null, '♪');

			function loginBody() {
				return h('div', { className: 'qqp-empty' }, session === 'loading' ? '加载中...' : (session === 'qr' ? '等待扫码完成...' : '尚未登录'),
					h('div', { style: { marginTop: 12 } }, h('button', { className: 'qqp-mini', onClick: startLogin }, session === 'qr' ? '重新扫码' : '扫码登录 QQ 音乐')));
			}

			var body = null;
			if (session === 'ok') {
				if (view) {
					body = h('div', { className: 'qqp-plist' },
						h('div', { className: 'qqp-vhead' },
							h('button', { className: 'qqp-back', onClick: function () { setView(null) }, title: '返回歌单' }, '←'),
						h('span', { className: 'qqp-vtitle' }, view.name),
						h('button', { className: 'qqp-back', onClick: function () { openPlaylist(view, true) }, title: '强制刷新(绕过本地缓存)' }, '↻'),
						h('button', { className: 'qqp-playall', onClick: function () { playSongFrom(0) } }, '▶ 播放全部(' + songs.length + ')')
						),
						updating ? h('div', { className: 'qqp-loading' }, '加载歌曲中...') : (songs.length ? (
							h('div', null, songs.map(function (s, i) {
								return h('div', { key: s.mid + i, className: 'qqp-songrow' + (i === cur ? ' qqp-on' : ''), onClick: function () { playSongFrom(i) } },
									h('span', { className: 'qqp-idx' }, i === cur ? (playing ? '▶' : '❚❚') : String(i + 1)),
									h('div', { className: 'qqp-t' },
										h('div', { className: 'qqp-n' }, s.name),
										h('div', { className: 'qqp-s' }, s.artist)
									)
								);
							}))
						) : h('div', { className: 'qqp-empty' }, '该歌单没有歌曲'))
					);
				} else {
					body = h('div', { className: 'qqp-plist' }, updating ? h('div', { className: 'qqp-loading' }, '加载中...') : (playlists.length
						? playlists.map(function (pl) {
							return h('div', { key: pl.tid, className: 'qqp-pl', onClick: function () { openPlaylist(pl) } },
								h('img', { src: pl.cover, onError: function (e) { e.target.style.visibility = 'hidden' } }),
								h('div', { className: 'qqp-t' },
									h('div', { className: 'qqp-n' }, pl.name),
									h('div', { className: 'qqp-s' }, (pl.fav ? '❤ ' : '') + (pl.count || 0) + ' 首')
								),
								h('span', { style: { color: '#9aa0a8', fontSize: 11 } }, '♫')
							);
						})
						: h('div', { className: 'qqp-empty' }, '暂无歌单')));
				}
			} else {
				body = loginBody();
			}

			var nowSong = (cur >= 0 && songs[cur]) ? songs[cur] : null;
			return h('div', { className: 'qqp-root', style: rootStyle, ref: function (el) { rootHolder.current = el },
				onMouseEnter: function () { if (!dragRef.current) { cancelHide(); setHovered(true) } },
				onMouseLeave: function () { if (!dragRef.current) scheduleHide() }
			},
				h('audio', {
					ref: function (el) { elHolder.current = el },
					style: { display: 'none' },
					onEnded: function () { playAt(cur + 1) },
					onPlay: function () { setPlaying(true) },
					onPause: function () { setPlaying(false) },
					onLoadedMetadata: function () { var el = elHolder.current; if (el) setProg({ cur: el.currentTime || 0, dur: isFinite(el.duration) ? el.duration : 60 }) }
				}),
				h('div', { className: 'qqp-btn', title: 'QQ音乐播放器(悬停展开, 拖动移动)',
					onPointerDown: onBtnDown, onPointerMove: onBtnMove, onPointerUp: onBtnUp
				},
					logo,
					session === 'anon' ? h('span', { className: 'qqp-badge' }) : null
				),
				panelOpen ? h('div', { className: 'qqp-panel', style: panelStyle,
					onMouseEnter: function () { if (!dragRef.current) { cancelHide(); setHovered(true) } },
					onMouseLeave: function () { if (!dragRef.current) scheduleHide() }
				},
					h('div', { className: 'qqp-phead' },
						h('span', { style: { fontSize: 13, fontWeight: 600, color: '#fff' } }, 'QQ音乐' + (session === 'ok' ? ' · ' + uin : '')),
						h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
							session === 'ok' ? h('button', { className: 'qqp-logbtn', onClick: doLogout }, '退出') : null,
							h('button', { className: 'qqp-logbtn', onClick: function () { setHovered(false) } }, '收起')
						)
					),
					body,
					nowSong ? h('div', { className: 'qqp-now' },
						h('div', { className: 'qqp-now1' },
							h('img', { src: nowSong.cover, onError: function (e) { e.target.style.visibility = 'hidden' } }),
							h('div', { style: { flex: 1, minWidth: 0 } },
								h('div', { className: 'qqp-songname' }, nowSong.name),
								h('div', { className: 'qqp-songmeta' }, nowSong.artist + (plName ? ' · ' + plName : ''))
							)
						),
						h('div', { className: 'qqp-prog' },
							h('span', null, fmt(prog.cur)),
							h('input', { type: 'range', min: 0, max: prog.dur || 0, step: 0.5, value: prog.cur, onChange: function (e) { seek(parseFloat(e.target.value)) } }),
							h('span', null, fmt(prog.dur))
						),
						h('div', { className: 'qqp-ctrl' },
							volOpen ? h('div', { className: 'qqp-volpop' },
								h('button', { className: 'qqp-cbtn', onClick: toggleMute, title: muted ? '取消静音' : '静音' }, (muted || volume === 0) ? '🔇' : '🔊'),
								h('input', { type: 'range', min: 0, max: 100, step: 1, value: Math.round((muted ? 0 : volume) * 100), onChange: function (e) { setVolume(parseInt(e.target.value, 10) / 100) } }),
								h('span', { className: 'qqp-volnum' }, Math.round((muted ? 0 : volume) * 100) + '%')
							) : null,
							h('button', { className: 'qqp-cbtn', onClick: prev, title: '上一首' }, '⏮'),
							h('button', { className: 'qqp-cbtn qqp-main', onClick: togglePlay, title: playing ? '暂停' : '播放' }, playing ? '⏸' : '▶'),
							h('button', { className: 'qqp-cbtn', onClick: next, title: '下一首' }, '⏭'),
							h('button', { className: 'qqp-cbtn', onClick: toggleVol, title: '音量(点击调节)' }, (muted || volume === 0) ? '🔇' : (volume < 0.5 ? '🔈' : '🔊'))
						),
						h('div', { style: { fontSize: 10.5, color: '#63696f', textAlign: 'center' } }, '点击歌曲从该首开始 顺序循环')
					) : null,
					err ? h('div', { className: 'qqp-error' }, err) : null
				) : null,
				modal ? h('div', { className: 'qqp-modal', onClick: function () { setModal(false) } },
					h('div', { className: 'qqp-card', onClick: function (e) { e.stopPropagation() } },
						h('button', { className: 'qqp-close', onClick: function () { setModal(false) } }, '✕'),
						h('div', { style: { fontSize: 15, fontWeight: 600, color: '#fff' } }, 'QQ 音乐扫码登录'),
						qr ? h('img', { className: 'qqp-qr', src: qr, alt: '扫码登录', onError: function () { setQrMsg('二维码图片加载失败，请点击刷新') } }) : h('div', { className: 'qqp-qr', style: { display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9aa0a8', fontSize: 12 } }, '二维码加载中...'),
						h('div', { className: 'qqp-msg' }, qrMsg),
						h('button', { className: 'qqp-mini', onClick: startLogin }, '刷新二维码')
					)
				) : null
			);
		}
		function fmt(x) {
			if (!x || x < 0 || !isFinite(x)) return '0:00';
			var m = Math.floor(x / 60);
			var s = Math.floor(x % 60);
			return m + ':' + (s < 10 ? '0' : '') + s;
		}

		// ============================================================================
		// 插件主体(Cordis 三件套: name / inject / apply)
		// ============================================================================
		var name = 'qqmusic-player';     // 插件行 id(与 cordis.patch.yml 一致)
		var inject = ['slots'];          // 需要注入的服务: slots(槽位注册表)

		function apply(ctx) {
			// 官方"叠加式"注册: 不替换 shell.overlay 槽上其他条目, 以 id 叠加进列表槽
			ctx.slots.inject('shell.overlay', function* () {
				yield ctx.slots.register({ name: 'shell.overlay', id: 'qqmusic-player', order: 1000 }, function () { return h(Player) });
			});
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		return module.exports;
	}
});
