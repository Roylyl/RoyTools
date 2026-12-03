<p align="center">
  <img src="../RoyTools-icon.png" width="112" alt="RoyTools应用图标">
</p>

<h1 align="center">RoyTools for Windows</h1>

<p align="center">在Windows上听歌、离线下载，用Mihomo管理系统代理和TUN分流。</p>

<p align="center">
  <a href="package.json"><img src="https://img.shields.io/badge/Windows%E6%BA%90%E7%A0%81-2.3.3-007AFF?style=flat-square" alt="Windows源码版本2.3.3"></a>
  <a href="#安装与快速开始"><img src="https://img.shields.io/badge/Windows-x64-555555?style=flat-square" alt="Windows x64"></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/License-GPLv3-555555?style=flat-square" alt="GNU GPLv3许可证"></a>
  <a href="https://github.com/Roylyl/RoyTools/releases"><img src="https://img.shields.io/github/downloads/Roylyl/RoyTools/total?style=flat-square&amp;label=%E9%A1%B9%E7%9B%AE%E5%8F%91%E8%A1%8C%E4%B8%8B%E8%BD%BD%E9%87%8F&amp;color=007AFF" alt="RoyTools项目发行附件累计下载量"></a>
  <a href="https://github.com/Roylyl/RoyTools/stargazers"><img src="https://img.shields.io/github/stars/Roylyl/RoyTools?style=flat-square&amp;color=555555" alt="GitHub Stars"></a>
</p>

<p align="center">
  <a href="https://github.com/Roylyl/RoyTools/releases">下载Windows安装包</a> · <a href="#安装与快速开始">快速开始</a> · <a href="#代理与分流">代理与分流</a> · <a href="#从源码构建">源码构建</a> · <a href="../README.md">项目首页</a> · <a href="https://github.com/Roylyl/RoyTools/issues">问题反馈</a>
</p>

## 安装与快速开始

Windows版从2.3.3起提供x64安装程序。在[GitHub发行页](https://github.com/Roylyl/RoyTools/releases)打开相应版本，在附件（Assets）中选择文件名以`-x64-Setup.exe`结尾的安装包。

1. 运行`RoyTools-2.3.3-x64-Setup.exe`，按Windows提示授权。首次安装默认选中「所有用户」，也可以选择「仅为我安装」。
2. 打开RoyTools，进入「音乐→全部歌曲」，选择曲目即可播放。点底部迷你播放器可打开全屏封面、同步歌词和播放控件。
3. 需要代理时，进入「代理→配置」，选「添加订阅」导入自己的HTTPS订阅，或选「导入配置文件」导入本地Clash/Mihomo YAML。选好配置后返回代理首页，选择「系统代理」和「默认」模式，再打开代理开关。

覆盖安装或卸载前，从系统托盘选择「退出RoyTools」。卸载入口位于Windows的「已安装的应用」，也可直接运行安装目录下的`Uninstall RoyTools.exe`。

## 音乐与离线下载

- 从全部歌曲、专辑、歌单或「我喜欢」浏览，按歌名、歌手或专辑搜索。全屏播放器支持歌词跟随、播放队列、下一首插播、拖动进度和定时关闭。也可用Windows系统媒体控件播放、暂停或切歌。
- 单曲、专辑和歌单都可下载。进入「音乐→设置→正在下载」查看任务进度和速度，调整优先顺序、暂停或取消，最多同时下载5项。启用「边听边存」后，完整缓存的曲目会加入「已下载曲目」。
- 曲库启动时读取本地目录。要同步歌曲、歌单和分享索引，点击「音乐→设置→检查曲库更新」。分享歌曲时会打开Windows共享面板，发送可在网页播放的链接。[Roylyl/Music曲库](https://github.com/Roylyl/Music) · [网页版播放器](https://roylyl.github.io/music/)

## 代理与分流

在代理首页的「接管方式」选择系统代理或TUN。系统代理适用于遵循Windows代理设置的应用。TUN通过名为「RoyTools」的虚拟网卡接管流量。首次使用TUN或需要升级后台服务时，在「设置→代理后台服务」点击「授权或修复」。

| 模式 | 分流方式 |
| --- | --- |
| 默认 | 使用服务商或本地配置自带的分流规则和代理组。 |
| 规则 | 使用RoyTools规则区分代理与直连。 |
| 音乐 | 仅将RoyTools音乐模块中匹配曲库域名的请求交给代理。 |
| AI | 代理AI规则匹配的域名和IP，其余流量直连。 |
| 全局 | 进入RoyTools的流量统一走代理。 |
| 直连 | 进入RoyTools的流量直接连接。 |

连接后，在「代理节点」可调整代理组、选择节点和测速。「规则」「音乐」「AI」沿用订阅中的代理组及组内选择，订阅没有为命中的请求分配代理出口时可用备用出口。「默认」模式可在节点页选择「恢复服务商默认」。

「代理→检查规则更新」更新「规则」「音乐」「AI」三档使用的仓库规则。服务商的规则跟随「代理→配置」里的订阅更新。在「局域网共享」开启监听后，可复制HTTP或SOCKS5地址给同一网络中的设备使用。[规则更新说明](../docs/ROUTING_RULES.md)

## 托盘与设置

关闭窗口后，播放和代理可继续运行。通过托盘可启停代理、播放或暂停、打开收藏歌单、显示窗口和退出应用。连上系统代理时图标变为黄底，连上TUN时变为红底，断开后恢复应用原色。

- 「设置→外观」支持跟随系统、浅色和深色主题。「设置→登录时启动」里的「代理自启动」默认关闭，启用后登录Windows时静默进入托盘并尝试连接上次选中的配置。
- 「设置→日志记录与导出」可按音乐、代理和应用查看或导出日志。「关于→应用更新」可检查GitHub上的Windows发行版。

## 从源码构建

准备完整的RoyTools仓库、Node.js22.12.0及以上（推荐24）、npm、Go1.26和PowerShell7。首次构建需要下载Electron、Go依赖和Mihomo地理库。安装包随附地理库，应用启动时会准备本地副本。

在仓库根目录打开PowerShell，运行以下命令构建安装包。

```powershell
cd windows
npm.cmd ci
npm.cmd run dist
```

安装包输出到`windows/build/installer/RoyTools-<版本>-x64-Setup.exe`。若要构建后直接复制到桌面，可在`windows/`下用`pwsh -NoProfile -File .\scripts\build-installer.ps1 -Desktop`替代最后一条命令。

在`windows/`下安装依赖后，也可直接从源码启动。以下命令先准备Mihomo核心与地理库，再打开开发窗口。

```powershell
npm.cmd run build:proxy
pwsh -NoProfile -File .\scripts\fetch-geodata.ps1
npm.cmd start
```

## 来源与许可

代理使用Mihomo，Windows网络接管参考Clash Verge Rev。桌面样式和系统媒体桥参考WinPlay。RoyTools以GNU GPLv3分发，上游组件与数据适用各自的许可。[Windows代理实现](PROXY.md) · [Windows组件与数据许可](NOTICE.md) · [项目许可证](../LICENSE)
