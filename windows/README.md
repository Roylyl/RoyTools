# RoyTools for Windows

这是RoyTools的Windows开发工程。主窗口采用WinPlay的Windows样式，左栏沿用Mac版的「代理、音乐、设置、关于」，默认打开音乐。Windows版保留Mac的播放器、代理和后台托盘功能作为迁移目标，刘海功能除外。[迁移约定](../AGENTS.md)

## 启动

在Windows上打开完整的RoyTools仓库。准备Node.js24和npm，在仓库根目录的PowerShell中运行：

```powershell
cd windows
npm.cmd ci
npm.cmd start
```

首次安装会下载Electron。开发窗口直接使用仓库根目录的应用图标和[内置音乐目录](../android/app/src/main/assets/music/data/)，请保留父目录结构。

## 当前可用

- 音乐页读取本地曲库，可浏览歌曲、专辑和歌单。
- 关于页可查看工程版本和切换主题。

播放、手动曲库同步、Windows系统媒体控件、托盘常驻及代理接管仍待接入。接手时按根目录的迁移约定逐项实现。系统代理和TUN的参考源码、纯直连测试配置及Windows联调步骤见[代理移植说明](PROXY.md)。
