# 打包与发布

## 本地打包

```bash
pnpm dist            # 当前平台：Windows 产出 NSIS 安装包，macOS 产出 dmg + zip
```

产物在 `apps/desktop/release/<version>/`。配置见 `apps/desktop/electron-builder.yml`。

- JS 依赖全部由 electron-vite 打进 `out/`，安装包里唯一的 `node_modules` 是原生模块 node-pty（集成终端）。
  它通过 `asarUnpack` 解包，使用 N-API 预编译产物，与 Electron ABI 无关，不需要 `electron-rebuild`。
- Linux 没有 node-pty 预编译产物，需要在构建机上 `pnpm install` 时本地编译（需要 node-gyp 工具链）。
- Electron 版本固定为 38.8.6（依赖其内置的 `node:sqlite`），升级前要跑完整 E2E。

## 平台验证状态

| 平台 | 构建 | 实测 | 说明 |
| --- | --- | --- | --- |
| Windows x64 | 本机 `pnpm dist` | ✅ 安装包可安装、启动；对话、终端（node-pty）、设置均正常 | 未签名，首次运行 SmartScreen 会提示 |
| Windows arm64 | 同上（交叉产出） | ⚠️ 未在真机测试 | |
| macOS arm64 / x64 | CI `macos-latest` | ⚠️ 本开发机是 Windows，无法构建或运行 mac 包 | CI 在 macOS 上跑 verify + E2E；**未配置签名与公证** |

### macOS 正式发布前需要

1. Apple Developer 账号，在 CI 机密中配置 `CSC_LINK` / `CSC_KEY_PASSWORD`（Developer ID Application 证书）。
2. 公证：配置 `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`，electron-builder 会在打包后自动提交公证。
3. 在真机上检查：
   - 交通灯按钮的位置，以及与自定义标题栏的对齐；
   - vibrancy 效果；
   - `Cmd` 快捷键；
   - 应用菜单；
   - 首次访问文档、桌面目录时的权限提示文案；
   - 终端默认 shell（zsh）。

不签名的 dmg 也能用于内部测试：右键点击「打开」绕过 Gatekeeper，或执行 `xattr -dr com.apple.quarantine "/Applications/HuaYe Agent.app"`。

## 自动更新

- 由 `UpdateService`（electron-updater，generic 源）负责，只在安装包中启用。它会在后台检查并下载，下载完成后只提示用户，用户确认后才重启安装。
- `electron-builder.yml` 中的 `publish.url` 目前是占位地址（`.invalid` 域名），所以检查更新会显示「检查失败」，不影响使用。
- 正式发布：把 `latest.yml` / `latest-mac.yml` 和安装包放到静态服务器，替换 `publish.url`，或在 CI 中用 `-c.publish.url=<地址>` 覆盖。
- 联调：设置环境变量 `HUAYE_UPDATE_URL=http://localhost:<port>/` 指向本地静态目录。
