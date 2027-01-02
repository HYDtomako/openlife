# OpenLife 开发与交付约定

每次修改 OpenLife 的代码（前端 `web/`、后端 `server.mjs` / `lib/` 或构建配置）后，请完成以下验证、桌面端同步打包与重启流程，确保本机 `http://127.0.0.1:4317` 和免安装桌面端 `desktop/release/win-unpacked/OpenLife.exe` 运行的都是最新生效版本：

1. **构建与验证**：执行 `npm run build` 重新生成 `dist/app.js` 和 `dist/app.css`；涉及后端、运行时或逻辑改动时同时运行 `npm test` 确认全部测试通过。
2. **停止旧服务与桌面进程**：运行 `node launcher.mjs --stop` 优雅停掉正在监听 `4317` 的旧实例，并结束正在运行的 `OpenLife.exe` 进程，避免 `desktop/release/win-unpacked` 文件被占用。
3. **同步更新免安装桌面端 `.exe`**：执行 `npm run desktop:pack` 重新打包 `desktop/release/win-unpacked/OpenLife.exe` 及其内置运行时模板；仅在明确需要对外发布安装包（`OpenLife-Setup-*.exe`）时再执行 `npm run desktop:dist`。
4. **启动新版桌面端并探活确认**：启动新版 `desktop/release/win-unpacked/OpenLife.exe`（自动同步 `%LOCALAPPDATA%\OpenLife\runtime` 并拉起 `127.0.0.1:4317`），请求 `http://127.0.0.1:4317/health` 确认返回 `ready: true`，并核对运行目录文件与源码一致后再结束交付。
