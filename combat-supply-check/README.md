# 战备检查 · 开发说明

[安装和使用](../README.md) · [单文件脚本](../combat-supply-check.user.js) · [MIT](../LICENSE)

## 结构

- `src/model.js` 从角色快照和增量消息里提取战斗槽、库存、冷却、触发条件和挂机上限，计算续航与缺口。
- `src/history.js` 区分角色、地图、难度、队伍和战斗配置。仅以本人战斗使用记录或通过库存校验的连续单人离线记录估算实耗。最多保留 96 组样本，估算时仅用近七天的有效数据。
- `src/runtime.js` 监听游戏已有的 WebSocket 消息。错过登录帧时尝试从已加载的游戏页面恢复角色状态。原生离线结算窗口优先。
- `src/ui.js` 在 Shadow DOM 中显示检查结果和设置，不在消耗品槽添加标记。
- `build.cjs` 将上述模块、脚本头和 MIT 声明合并到仓库根目录的用户脚本中，并生成离线安装页。

## 构建与验证

使用 Node.js 20 或更新版本，从当前目录运行。构建和单测不依赖第三方包。

```sh
node build.cjs
node build.cjs --check
node --test tests
```

浏览器测试使用 Playwright，在隔离页面中模拟游戏数据并拦截网络访问。准备好 Playwright 和浏览器后运行 `node tests/browser.cjs`。可通过 `PLAYWRIGHT_DIR` 指定 Playwright 包目录，`CHANNEL` 选择 `chrome` 或 `msedge`。设置 `SAVE_PREVIEW=1` 可重新生成示例图。

修改时请编辑源文件并重新构建。修改发布地址时也请检查脚本头的更新与下载地址。首次公开版本为 v1.0.0，包含 27 款咖啡和 28 款食品的测试用例。自动化测试使用虚构数据，实耗预测仍会受到战况和游戏版本的影响。
