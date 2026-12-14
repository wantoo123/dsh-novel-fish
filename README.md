# 闲时阅读

在 DSH 真实对话的思考、工具区域里读本地小说的插件：展开被选中的原生区域时，AI 的原始内容不变，下方多出一个方框，书名、章节、进度和正文都在框里。阅读不产生模型请求，也不修改会话内容；正文只存在本浏览器的本地数据库里。

这是独立维护的项目，阅读思路与本地书库的做法参考了上游 [gongfpp/dsh-novel-fish](https://github.com/gongfpp/dsh-novel-fish)（MIT），其余实现按本项目自己的需要重写。

## 功能

- 支持 **EPUB / TXT / MD**，导入时自动切章、切段，并记住读到第几段。
- **章名识别**：`第1章 标题`、`第1章：标题`、`第233章 哭？哭也算时间哦` 这类写法都能成章；`第二天，他回到家里……` 这类正文不会被误判。英文支持 `Chapter 12` / `Chapter 12: The Letter` 和大写篇名。
- **两种阅读模式**（设置 → 聊天内阅读 → 阅读模式）：
  - **按段阅读**：每次显示一段（约 800 显示单位，高度跟正文走，上限 70% 窗口），用「上一段」「下一段」翻页。
  - **按章阅读**：一次显示整章；方框按一段的高度封顶（`min(60vh, 22em)`，约 11–14 行），超出部分在框内上下滚动，按钮变成「上一章」「下一章」。
- **按章阅读时，「调整进度」直接选章**：进度按「第几章 / 共几章」显示，弹窗里用宿主菜单按章名挑章节，确认后从该章开头读；章节超过 300 条时改为输入章序号，避免一次渲染上万条菜单。旧书没有章表时仍按段号调整。
- 两种模式共用同一条阅读进度游标，切换模式不会丢失已读位置。
- 可选读取区域：思考、工具调用、打开文件、运行命令、文件搜索；只有主动展开的区域会读取。
- 书库支持导入、切换、删除、调整进度、导出/恢复 JSON 备份。

## 安装

本仓库是工作区里的本地包，安装方式二选一：

- 在 DSH 的 **插件 → 添加插件** 里选择本目录；
- 或让 Agent 用 `plugin_manager` 的 `install_bundle` 安装本目录的绝对路径。

需要 DSH `0.3.0-rc.1` 或更高的 0.3.x（`engines.dsh` 为 `^0.3.0-rc.1`）；0.2.x 不再支持。安装后刷新页面，在插件列表里就是「闲时阅读」。

## 使用

1. 插件 → 闲时阅读 → 导入 EPUB / TXT / MD，或直接使用内置样书。
2. 选择阅读模式和要读取的区域类型。
3. 回到任意会话，收起并再次点开一个被选中的区域：原文下方就是阅读方框。

说明：

- 单个 TXT / MD 上限 20 MiB，EPUB 上限 8 MiB（解压正文另限 128 MiB）。导入时按 256 KiB 一块切段并让出事件循环，大文件不会让页面长时间无响应；导入后不再读原文件，删掉源文件不影响阅读。
- 书库、章节和进度存在当前站点的 IndexedDB（库名 `dsh-novel-fish`），服务端不保存。换浏览器、换站点或清理站点数据前，先在书库「导出备份」（JSON 含完整正文、章节与进度，上限 64 MiB）。
- 已导入的书不会重新切分；想用新的章名识别重新入库，需要删掉旧书后重新导入。

## 开发

需要 Node ≥ 22 与 pnpm：

```sh
pnpm install
pnpm run build   # 生成 lib/client.js 与第三方许可清单
pnpm test        # node --test test/*.test.js
pnpm run verify  # build + test
```

`test/` 覆盖章名识别、分段边界、按段/按章读取、翻页、存储升级、备份恢复与设置界面；设置 `HOST_ROOT` 时会额外跑依赖真实 DSH 安装的宿主契约检查，否则跳过。

宿主契约检查（`scripts/check-host-contracts.mjs`）针对 DSH 0.3.0 的客户端包：它在 JSDOM 里执行安装目录的 Web 外壳静态模块表和 `ui-react` / `ui-slots` / `ui-primitives` / `ui-chat` 四个真实客户端包，渲染真实 `ReasoningRow`，验证槽位注册、标题改写（折叠与展开两种状态）、不可信事件不推进进度，以及禁用后还原原生标题。

安装目录被打包成 `app.asar` 时，普通 `node` 读不到其中的文件；用安装目录里的 Electron 可执行文件以 Node 模式运行测试：

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
$env:HOST_ROOT = '<安装目录>\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh'
& '<安装目录>\DeepSeek Harness.exe' --test test/*.test.js
```

## 目录

- `src/segments.js`：切章、切段、章表
- `src/store.js`：阅读状态、进度游标、按段/按章读取
- `src/persistence.js`：IndexedDB 书库（版本 2，含章节索引）
- `src/chat-adapter.js` / `src/novel-content.js`：阅读方框与翻页按钮
- `src/settings.js`：插件设置页
- `src/epub.js`、`src/text-decoding.js`：EPUB 与文本编码
- `locale/`：中英文案
- `assets/icon.svg`：插件图标

## 许可

MIT。内置样书为公有领域文本，整理结果沿用上游仓库；第三方依赖许可见 `THIRD-PARTY-NOTICES.txt`。
