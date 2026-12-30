# RightHTML

Agent 侧边栏里的 `.html` 实时编辑器<br>
~~描述它在哪~~   ~~复制源码~~   ~~刷新再找~~<br>
点哪改哪，或者 `⌘L` 交给 Agent<br>
用户直给 AI直改

[English](README.md) | 简体中文

[![CI](https://github.com/yixuanG/RightHTML/actions/workflows/ci.yml/badge.svg)](https://github.com/yixuanG/RightHTML/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg)](package.json)

![RightHTML 原生运行在 T3 Code 中](docs/demo.gif)

一个本地运行的 HTML 可视化编辑器——首选 **T3 Code 原生扩展插件**（无需常驻 4527/4529 后台网关、免复制粘贴），同时支持 Claude Code、Codex 与 Antigravity。网页实时渲染在对话旁边：单击文字逐字节原地改字，点非文字元素选中它，或者按 `⌘L` 以原生 `Ⓗ` 芯片直达对话框。Agent 改完文件，页面自动刷新并闪烁高亮改动位置。

专门为 Agent 写出来的 HTML 设计：单文件报告、网页幻灯片、落地页、看板。

> **姊妹项目：[RightMD](https://github.com/yixuanG/RightMD)** 做的是同一件事，对象是 Markdown：所见即所得的 `.md` 侧栏编辑器，同样支持 `⌘L` 引用和回跳定位。RightHTML 从它分叉而来，共用桥服务、安装器和各家 Agent 的接入方式。两个可以一起装，互不干扰（端口分别是 4517 和 4527）。

## 解决什么问题

Agent 给你写了一份 900 行的 HTML 报告。某个标题太长，某个数字写错了，某张卡片想换成红色。在对话里你得先说清楚「在哪」（「第二部分第三张卡片……」），或者从文件里复制源码出来；改完还要刷新、再找它改了什么。RightHTML 把页面放在对话旁边：错字点一下直接改；要 Agent 动手，就点住那个元素直接说要求。Agent 拿到的是这个元素的准确源码和行号，你看到的是页面里闪一下的结果。

## 功能

- **真实渲染**：浏览器在沙箱预览中渲染 HTML、CSS 和脚本。详见[预览限制](SECURITY.md#the-page-being-edited-runs-its-own-scripts)。
- **单击选中并原地改字**：悬停时元素描边，单击即选中并在文字元素点击处直接放好光标开始编辑（`<button>`/`<summary>`/`<label>` 等交互控件或已取消授权的含脚本页面仍支持双击或按 `Enter` 编辑）。改完按 `Enter` 或点外面保存；磁盘上只有这个元素内部的字节会变，`&amp;` 这类实体写法、没动过的子元素、缩进格式全部原样保留。
- **改文字格式**：拖选几个字，就能加粗、斜体、下划线、删除线、行内代码、加链接（`⌘B` `⌘I` `⌘U` `⌘⇧X` `⌘K`）。文件里写入的是干净的 `<strong>`、`<em>`、`<a>`，原有的标签和类名不会被改写。
- **改元素属性**：点选中元素上的标签（`正文 p.lead ▾`），可以把正文转成标题或引用，改对齐、文字颜色、背景、字号，也可以改链接、图片和 `class`。顶部的路径能直接切到外层元素。整个元素的复制、上下移动和删除也在这里（`⌘D`、`⌥↑` `⌥↓`、`⌫`）。
- **引用给 Agent（`⌘L`）**：Agent 收到的是元素的源码和行号；如果元素是页面脚本生成的，还会附上 CSS 选择器。也可以只选中几个字来引用。
- **回跳定位**：Agent 改完后调用 `html_locate`，按行号、选择器或页面文字定位，编辑器滚过去并闪一下。
- **源码模式**：同一个文件在 CodeMirror 里打开，可以直接编辑。来回切换时，两边的位置会跟着走。
- **交互模式（`⌘E`）**：可以操作页面控件、翻幻灯片、打开本机链接。切回编辑模式即可回到原文件。
- **你和 Agent 可以同时改**：你在改一处时，文件的另一处在磁盘上被改了，两边都会保留。两边改到同一处时，会并排给你看两个版本，由你选；选之前什么都不会被覆盖，选完也能撤销。
- **打过的字不会丢**：撤销和重做能回到前 50 次修改。按 `Esc` 放弃修改后还能恢复。T3 Code 面板关掉时正在改的内容会保存；没能存进磁盘的，下次打开这个文件时还在。
- **沙箱预览**：页面脚本在单独的源中运行，预览服务不设置 cookie。页面可以加载工作区和已打开文件所在目录的资源。请只打开你信任、愿意在本机运行的页面。
- 另有页面标题大纲、多标签页、`⌘P` 快速打开、深浅色、中英文界面。

支持的文件：`.html`、`.htm`。

## 各家 Agent 的接入方式

| Agent | 接入方式 | 引用怎么到 Agent 手里 |
| --- | --- | --- |
| **T3 Code（Extensions）** | 原生扩展插件（[t3code/README.md](t3code/README.md)）——一键 URL `https://yixuang.github.io/RightHTML/extension/plugin.json` 或 [ZIP](https://yixuang.github.io/RightHTML/extension/righthtml-t3code.zip) | 直接在右侧面板单击改字，按 `⌘L` 写入 T3 原生 `Ⓗ` 引用芯片，无需常驻 4527/4529 网关或剪贴板 |
| Claude Code（CLI 与 Desktop） | mod：`/html`、`/html-locate`、`html_locate`、`html_status` | 输入框里出现一个「Ⓗ 网页选区」标签（英文界面是「Ⓗ Selection」），发送时元素源码作为上下文附上 |
| Codex（CLI 与桌面端） | MCP 服务：`html_open`、`html_locate`、`html_status`、`html_selection` | `⌘L` 复制一个引用，你粘贴进对话，Agent 调 `html_selection` 取原文 |
| Antigravity | MCP 服务，同样四个工具 | 同 Codex |
| 其他 MCP 客户端 | 手动注册 stdio 服务 | 同 Codex |

## 快速开始

### 在 T3 Code 插件版里安装（推荐）

1. 打开 **T3 Code Extensions.app** → **设置 → 插件 → 从 URL 安装**，粘贴：
   ```text
   https://yixuang.github.io/RightHTML/extension/plugin.json
   ```
   或直接下载 [`righthtml-t3code.zip`](https://yixuang.github.io/RightHTML/extension/righthtml-t3code.zip) 后选择 **上传 ZIP**。
2. 同意插件权限（`界面`、`后台服务`、`T3 数据`）。
3. 点击任意 `.html` / `.htm` 文件、按 `⌘⌥⇧H`，或在对话中输入 `/html` 即可开始使用。

### 需要（Claude Code / Codex / Antigravity）

- Node.js 22.12 或更新版本，带 npm
- 上表里至少一个 Agent（Claude Code 的 mod 需要 `claude` 命令在 `PATH` 里）
- 在 macOS 上开发和测试

### 安装

```bash
npx righthtml install
```

它会找到这台机器上装了哪些 Agent，逐个配置好。安装前先把 RightHTML 复制到 `~/.righthtml/app/<版本>/`，这样 npm 清缓存也不会把它弄坏。也可以装成全局命令：

```bash
npm install -g righthtml
righthtml install
```

```bash
righthtml install --harness codex   # claude | codex | antigravity | all
righthtml install --dry-run         # 只打印会改什么
righthtml uninstall                 # 移除接入（同样支持 --harness）
```

### 从源码安装

```bash
git clone https://github.com/yixuanG/RightHTML.git
cd RightHTML
npm ci
npm run build
npm run install-harness            # 参数写在 -- 后面
```

### 在 Claude Code 里第一次用

1. 开一个新会话，或者在已打开的会话里执行 `/reload-plugins`。
2. 执行 `/html 路径/page.html`。Desktop 上页面在右侧面板打开；终端里会出现一个状态面板，带编辑器链接。
3. 点一个元素（或选中一段文字），按 `⌘L`，写一句要求，按 `Enter`。输入框里会出现「Ⓗ 网页选区」标签。
4. 发送。元素源码会作为上下文随消息一起发出去。

### 在 Codex、Antigravity 等 MCP 客户端里第一次用

1. 让 Agent 打开文件（「用 HTML 编辑器打开 site/index.html」）。它会调 `html_open` 返回一个链接，在应用自带的浏览器面板或你自己的浏览器里打开。
2. 点一个元素，按 `⌘L`，写要求，按 `Enter`。会复制这样一行：

   ```text
   ‹site/index.html:42-48› 这张卡片改成红色，标题缩短
   ```

3. 粘贴进对话。Agent 调 `html_selection` 拿到准确的源码。

### 单独运行

```bash
RIGHTHTML_ROOT=~/site righthtml start    # 在源码目录里也可以用 npm start
echo "http://127.0.0.1:4527/?t=$(cat ~/.righthtml/token-4527)"
```

## 使用

### 命令和工具

| 在哪 | 命令或工具 | 作用 |
| --- | --- | --- |
| Claude Code | `/html` · `/html <路径>` · `/html --new <路径>` | 打开上次的文件 · 打开文件 · 新建网页 |
| Claude Code | `/html --status` | 状态面板：桥服务、当前文件、最近的引用 |
| Claude Code | `/html-locate <文字>` · `/html-locate <文件>:12-14` | 在当前页面闪一下这段文字 · 打开文件并闪这几行 |
| MCP | `html_open` | 打开文件（可指定行号或新建），返回链接 |
| MCP 和 Claude Code | `html_locate` | 按 `lines`、`selector` 或 `text` 闪一下元素 |
| MCP 和 Claude Code | `html_status` | 桥服务状态、工作区、编辑器数、待处理引用 |
| MCP | `html_selection` | 把 `‹文件:行号›` 引用还原成准确的源码 |
| CLI | `righthtml install` · `uninstall` · `start` · `mcp` | 配置 Agent · 启动桥服务 · 启动 MCP 服务 |

### 编辑器里

| 操作 | 编辑模式（默认） | 交互模式（`⌘E`） |
| --- | --- | --- |
| 悬停 | 元素描边 | 页面自己的悬停效果 |
| 单击 | 选中元素；可编辑文字直接就地开始编辑，光标落在点击处（链接不会跳转） | 页面自己的点击 |
| 双击 / 选中后按 `Enter` | 编辑交互型文字控件（`<button>`、`<summary>`、`<label>`），或在含脚本页面取消后重新呼出确认条 | — |
| 编辑中按 `Enter` / `Shift+Enter` / `Esc` | 保存 / 换行（`<br>`）/ 放弃修改（点 **恢复** 可以找回）| — |
| 拖选文字 | 选中后可改格式或引用，出现格式工具条 | 选中文字 |
| `⌘B` `⌘I` `⌘U` `⌘⇧X` `⌘K` | 加粗、斜体、下划线、删除线、链接；只有光标时，作用于接下来输入的字 | — |
| 点元素上的标签 · `⌥F10` | 打开元素属性 · 把键盘焦点移到工具条或标签 | — |
| `⌘Z` / `⇧⌘Z`（`Ctrl+Y`） | 撤销 / 重做，编辑中和已完成的修改都可以 | — |
| 选中元素后按 `⌫` · `⌘D` · `⌥↑` `⌥↓` | 删除 · 复制一份（不带 `id`）· 和前后的元素换位置。要删掉包含多块内容的容器，请到它的属性里删 | — |
| `⌘L` | 引用选中的元素或文字 | 引用选中的文字 |
| `⌘S` · `⌘P` | 立即保存 · 快速打开或新建 | 同左 |

包含块级子元素的元素（一组段落外面的 `<div>`、表格、SVG）不能当文字直接改：可以选中里面的子元素改，用 `⌘L` 交给 Agent，或切到源码模式。页面脚本画出来的内容在源码里没有对应位置，只能引用，不能直接改。

页面脚本与原地改字：自身不含脚本的页面会以禁用脚本的方式显示，单击文字即可直接改字。含脚本的页面照常运行脚本，第一次单击文字（或双击 / 按 `Enter`）时会先问你：**允许编辑**（只对这个文件，编辑器重新加载前有效）、**禁用脚本后编辑**（不带脚本重新加载，点 **启用脚本** 可切回），或 **暂不**（之后单击只选中不再弹窗，需要编辑时双击或按 `Enter` 重新呼出）。选中、引用、交互模式和源码模式两种情况下都照常可用。允许之前，在这种页面里按 `⌘S` 不会保存（脚本也能模拟这个按键）：点一下页面外面再按 `⌘S`。

## 配置

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `RIGHTHTML_ROOT` | 当前目录 | 工作区根目录，用于相对路径和文件列表 |
| `RIGHTHTML_PORT` | `4527` | 桥服务端口，只监听 `127.0.0.1`（Claude Code 的 mod 固定用 4527） |
| `RIGHTHTML_PREVIEW_PORT` | `4529` | 只读预览源的端口（被占用时自动换一个空闲端口） |
| `RIGHTHTML_TOKEN` | 每次运行随机生成 | 固定的会话 token |
| `RIGHTHTML_SERVER` · `RIGHTHTML_NODE` | 读 `config.json` | Claude Code mod 用的路径 |

运行时文件在 `~/.righthtml/`。

## 工作原理

- **`html-core/`**：用 [parse5](https://github.com/inikulin/parse5) 解析文件，保留每个元素在源码里的位置。预览用的副本里，每个元素带一个 `data-rh-loc` 属性，点到哪个元素就知道该改源码的哪几个字节；修改是拼接回原文的，从不整份重新序列化。
- **`server/`**：`127.0.0.1:4527` 上的桥服务（带 hash 校验的读写、文件监听、引用队列、SSE），外加一个单独的只读**预览源**，负责提供打过标记的页面和它引用的资源。
- **`preview-runtime/`**：注入到页面里，负责描边、选中、原地编辑、格式与属性、定位闪烁，只通过 `postMessage` 和编辑器通信。
- **`web/`**：编辑器外壳（标签页、引用浮层、CodeMirror 源码模式、合并与冲突处理）。
- **`mod/`**、**`adapters/mcp/`** 与 **`t3code/`**：Claude Code 的 mod、其他 Agent 用的 MCP 服务，以及原生 T3 Code Extensions 插件（[t3code/README.md](t3code/README.md)）。

更多：[ARCHITECTURE.md](ARCHITECTURE.md)、[SECURITY.md](SECURITY.md)、[docs/http-api.md](docs/http-api.md)。

## 安全

单用户的本地服务，只监听 `127.0.0.1`。预览 iframe 使用不透明源运行脚本，由独立端口提供，不设置 cookie，也不提供 API。桥服务拒绝来自不透明源或跨站的 API 请求，并检查会话 token 和写入请求头。页面脚本与预览运行时共享同一个 JavaScript 环境。编辑器对静态页面禁用脚本，对含脚本的页面锁定原地改字，直到你对这个文件点「允许编辑」或禁用它的脚本。页面发来的消息只有走编辑器所加载文档自己的通道、且页面可写时，才会让文件写盘。详见 [SECURITY.md](SECURITY.md)。

## 参与开发

见 [CONTRIBUTING.md](CONTRIBUTING.md)：`npm test`、`npm run smoke`（无头 Chrome 端到端测试）、`node scripts/corpus.mjs <目录>`（拿你自己的 HTML 文件做逐字节往返检查）、`claude plugin test mod`。

## 许可证

[MIT](LICENSE)

> RightHTML 是独立的开源项目，与 Anthropic、OpenAI 没有关联，也未获得其背书。
