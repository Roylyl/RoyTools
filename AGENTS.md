# RoyTools开发约定

## Windows迁移范围

Windows端位于[windows/](windows/)。迁移基准是同一工作树里的Mac版RoyTools，包含代理、音乐、设置、关于和托盘。唯一排除的功能是刘海，包括刘海窗口、HUD替换、刘海专用权限和刘海登录项。系统媒体控件、后台播放、托盘和代理登录自启动都要保留。先读[Windows启动说明](windows/README.md)和[代理移植说明](windows/PROXY.md)。

在Windows上从仓库根目录工作。Mac入口是[窗口和导航](macos/Sources/RoyToolsApp.swift)。[Mac工程生成脚本](macos/prepare-project.py)把Mac专用的代理、音乐导航及收藏入口接入共用的[iOS视图](ios/RoyTools/Features/)。界面与行为以这三处的组合为准。Windows实现放在`windows/`，继续使用仓库已有的曲库、规则和应用图标。不要为适配Windows改动其他端的布局。

## 界面和功能对照

界面元素、顺序、相对位置和交互沿用Mac。Windows的字体、字号、间距、配色、控件和键盘焦点参考[WinPlay样式](https://github.com/Roylyl/WinPlay/blob/19deddd9627da296984f04855cef340cead642b2/src/ui/style.css)与[窗口结构](https://github.com/Roylyl/WinPlay/blob/19deddd9627da296984f04855cef340cead642b2/src/ui/index.html)。有同级WinPlay仓库时可直接阅读。保留Windows窗口按钮、系统缩放和高对比度下的可读性。WinPlay的CarPlay、投屏和连接设置不属于RoyTools。

| 区域 | Windows实现与验收 | Mac参考 |
| --- | --- | --- |
| 主窗口 | 左栏依次为「代理、音乐、设置、关于」，正常启动进入音乐。标题相对整窗水平居中。各行图标同列、文字同列。右侧整块可滚动，分组卡片两侧都留出圆角。 | [主窗口](macos/Sources/RoyToolsApp.swift) |
| 代理 | 从上到下保留状态、接管方式、上下行、六档分流、配置与连接、规则更新。连接中的转圈紧邻开关，检查规则时只在操作行显示进度。支持导入文件与HTTPS订阅、编辑及批量更新、选组与节点、测速、恢复服务商默认，以及固定端口的局域网共享。 | [代理页](ios/RoyTools/Features/Proxy/ProxyView.swift) · [节点页](ios/RoyTools/Features/Proxy/ProxyNodesView.swift) · [Mac适配](macos/prepare-project.py) |
| 曲库 | 保留全部歌曲、歌手与专辑搜索、专辑浏览、歌单及收藏。启动读本地目录，首次使用可读取仓库自带的曲库快照。只在用户点击「检查曲库更新」时从Roylyl/Music同步目录、歌单与网页分享索引。失败保留上次可用数据。歌曲分享只发送URL，已有分享页优先，否则链接到该曲播放页。 | [曲库](ios/RoyTools/Features/Music/MusicCatalog.swift) · [分享页](ios/RoyTools/Features/Music/MusicSharePages.swift) |
| 播放与下载 | 确有当前曲目时才显示右侧底部的浮动迷你播放器。全屏播放页统一显示封面和歌词。左侧放封面，右上放曲目信息，右侧中部放滚动歌词，进度条和播放控件在整页底部居中。实现队列、下一首播放、播放模式、定时关闭、断点恢复、预加载、边听边存、离线播放、下载队列与缓存管理。Windows系统媒体控件同步曲名、封面、进度及播放操作。 | [播放器与下载设置](ios/RoyTools/Features/Music/) · [WinPlay系统媒体实现](https://github.com/Roylyl/WinPlay/blob/19deddd9627da296984f04855cef340cead642b2/src/system-media.cjs) |
| 设置与关于 | 设置里管理代理服务授权、状态与修复，代理登录自启动默认关闭，启用后静默进托盘。运行日志按音乐、代理、应用查看和导出，清空需系统确认。主题选择位于设置首页的「外观」分组。关于页提供版本、应用更新和开源许可。应用、分流规则与曲库分别检查更新。 | [设置](macos/Sources/MacSettingsView.swift) · [关于](macos/Sources/MacAboutView.swift) |
| 托盘 | 点窗口关闭按钮收进托盘，任务栏窗口图标隐藏，音乐与代理继续运行。托盘左右键都应及时弹出菜单，提供启停代理、播放/暂停、打开收藏歌单、显示RoyTools、退出RoyTools。托盘与任务栏在断开时使用原版应用图标，系统代理连接后换黄底，TUN连接后换红底，两行字保留原色。菜单退出时保存播放状态、停止自有代理、恢复设置并退出。 | [Mac菜单栏](macos/MenuBar/MacMenuBar.swift) |

## Windows实现顺序

1. 从[Windows工程](windows/README.md)启动已有桌面窗口，确认导航、整窗标题、右栏缩放和主题。按Mac页面逐项补接实际功能，尚未接入的控制项保持明确的未就绪状态。
2. 将播放器、缓存和曲库接到同一份会话状态，再接迷你播放器、系统媒体控件和托盘。曲库的随包快照位于[共用音乐数据目录](android/app/src/main/assets/music/data/)，应用数据使用Windows用户目录。
3. 系统代理和TUN接入同一套Mihomo配置及节点逻辑。Windows的接管、服务安装与退出恢复对照[Clash Verge Rev移植入口和联调方法](windows/PROXY.md)。先用纯直连配置验证正常启停与恢复，再测分流和节点选择。
4. 在Windows上走通播放、切歌、拖动、离线、手动更新、纯链接分享、托盘退出和登录自启动，以及代理两种方式的真实转发与关闭恢复。进程存活、界面显示「已连接」或构建成功各自只说明对应阶段。记录实际覆盖的路径和剩余项。

## 仓库协作

尊重原有界面和已修改文件，沿用正式发布的命名。验证围绕本次改动进行，避免重复构建或无实际用途的文件哈希检查。日常工作仅在本地修改。提交、推送、发布按用户明确指令执行。文档与界面使用简体中文，中文与相邻英文、数字或斜杠之间不额外插空格。
