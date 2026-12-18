# hhc-clash

基于 Mihomo 的 Windows 代理客户端（Electron + React + mihomo 内核）。

目标：在 Windows 上双击即用，导入订阅或本地配置，一键开系统代理出网。

## 当前进度

| 阶段 | 内容 | 状态 |
|---|---|---|
| M0 | 空壳窗口、托盘、单实例、日志、自检 | 已完成 |
| M1 | 内核接入：启停、探活、日志、自动重启 | 已完成 |
| M2 | 配置导入（订阅 / 本地 YAML）、节点与延迟 | 已完成 |
| M3 | 系统代理：注册表 + 刷新 + 自愈 | 已完成 |
| M4 | 实时流量、连接列表、设置项、订阅自动更新 | 已完成 |
| M5 | 安装包、许可证、更新检查、卸载清理 | 已完成 |

方案与决策见 [`docs/PLAN.md`](docs/PLAN.md)，阶段验收清单见 [`docs/acceptance/`](docs/acceptance/)。

## 开发

```bash
npm install
npm run fetch:core # 下载当前平台 mihomo 内核，默认已锁定版本与 SHA256
npm run dev        # 本机调试（macOS 可跑 UI 与内核，Windows 专有逻辑需真机验证）
npm run typecheck
npm run pack:win   # 交叉构建 Windows 便携 zip 与 NSIS 安装包，输出到 dist/
```

`npm run fetch:core -- --platform win` 只下载 Windows 内核，`--force` 强制重新下载。
`npm run pack:win -- --dir` 只出解包目录，用于快速冒烟。

安装包：`dist/hhc-clash-1.0.3-win-x64-setup.exe`。打包时会生成 `*-update.json`，并自动判断本次是小版本补丁还是完整安装包。未签名时首次运行需在 SmartScreen 点「仍要运行」。

**国内网络注意**：Electron 二进制与 electron-builder 的辅助包默认从 GitHub 下载，容易超时。装依赖前先设镜像，或装完后补跑一次：

```bash
export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
export ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
node node_modules/electron/install.js
```

npm 11 会拦截 postinstall 脚本，Electron 二进制可能需要像上面这样手动触发一次安装。

## 无界面自检

```bash
hhc-clash.exe --selftest --report=D:\selftest.txt
```

检查数据目录、日志目录、端口占用、内核文件、内核版本、示例配置、内核启动探活、系统代理读写、日志清理、许可证与版本比较，报告同时写入 `%APPDATA%\hhc-clash\logs\`。退出码 0 表示通过。

## 许可证

本项目代码 MIT，见 [`LICENSE`](LICENSE)。mihomo 内核为 GPL-3.0，作为独立可执行文件分发；源码与完整许可证见 [`licenses/NOTICE.txt`](licenses/NOTICE.txt)。
