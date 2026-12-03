# RightHTML 规划

> 2026-12-04 · 基于 RightMD（`../markitright`，v0.3.0）现有代码和开源方案调研

## 结论

**不另起一个产品，在 RightMD 里加第二种编辑器。** 桥、安装、MCP 工具、mod、⌘L 队列、标签页和文件选择器都共用；只新增一个 HTML 编辑器（iframe 预览 + 点选 + 直改 + 源码），外加一层预览隔离。这个目录（RightHTML）用来做第 0 阶段的技术验证，验证通过后把代码并进 markitright。

核心做法只有一句：**用 parse5 拿到每个元素在源码里的起止偏移，渲染时给副本打上 `data-rh-loc`；预览里点到哪个元素，就知道改源码的哪一段，其余字节原样不动。**

## 为什么这样做最好

| 方案 | 改完的文件 | 和 RightMD 的关系 | 结论 |
|---|---|---|---|
| **A. 源码偏移映射 + 隔离预览（本方案）** | 只动改过的那一段，其余字节不变 | 共用桥和全部适配层 | ✅ 采用 |
| B. GrapesJS / VvvebJs 这类页面构建器当内核 | 导入再导出，整份 HTML 被重写（格式、属性顺序、脚本） | 只能嵌进去，冲突检测要另做 | ❌ 违背「没改的地方字节不变」 |
| C. 像 live-html 那样把整个 DOM 序列化写回 | 脚本改过的 DOM 也会被写进文件，diff 不可读 | 同上 | ❌ |
| D. 只做源码编辑 + 实时预览 | 安全，但只能改源码 | 共用桥 | ⚠️ 只当作源码模式，不当主体验 |
| E. 独立的 RightHTML 产品（复制一份桥） | 同 A | 两个端口、两套 MCP 注册、两份服务端代码各自演化 | ❌ 维护翻倍，用户要装两次 |

合并的好处：已经装了 RightMD 的人升级后就能编辑 HTML，不用改任何配置；md 和 html 可以开在同一组标签页里；⌘L 队列只有一个，混合批量引用天然就支持。

**品牌和技术方案分开决定。** 对外可以单独做一个 RightHTML 落地页，或者叫「RightMD 现在也能改 HTML」；npm 上以后也可以加一个 `righthtml` 别名包，指向同一份代码。

## 用户能做什么

| 模式 | 操作 | 结果 |
|---|---|---|
| 点选（默认） | 悬停时元素描边，单击选中；也可以拖选一段文字 | 底部显示元素路径（`main › section › h2`）和对应的源码行号 |
| ⌘L 引用 | 选中元素或文字后按 ⌘L，写一句要求 | 和 RightMD 一样进入对话。可以连续选多处，一次发出 |
| 直改 | 双击文字直接改，失焦后保存 | 源码里只有这个元素的内部内容变了 |
| 源码 | 切到 CodeMirror | 光标停在哪个元素，预览里就高亮哪个；在预览里点元素，源码跳到对应行 |
| Agent 回跳 | Agent 改完后调用 `md_locate` | 编辑器打开文件、滚到对应元素并闪一下 |
| 外部改动 | Agent 或其他编辑器改了文件 | 预览原地打补丁，滚动位置不丢；脚本较多的页面整页刷新，再恢复滚动位置 |

发进对话的引用格式（沿用现有字段，新增 `selector`）：

```xml
<selection_quote source="report.html" selector="main > section:nth-of-type(3) > h2" heading="三、结论" lines="88-96">
<h2 class="kpi">渗透率 37%</h2>
</selection_quote>
标题改短，颜色换成主色
```

## 架构

```
┌──────── 编辑器外壳 127.0.0.1:4517（带 cookie，已有） ─────────┐
│ 标签页 / 文件选择 / ⌘L 浮层 / 冲突提示  ← 原样复用            │
│ ┌ EditorKind 接口 ───────────────────────────────────────┐ │
│ │ MarkdownEditor（Crepe，现有）  HtmlEditor（新增）         │ │
│ │                                 ├ CodeMirror 源码模式    │ │
│ │                                 └ <iframe sandbox="allow-scripts">
│ └────────────────────────────────────────│───────────────┘ │
└──────────────────────────────────────────│─────────────────┘
                     postMessage（Penpal） │
┌──────── 预览源 127.0.0.1:4518（只读、无 cookie） ────────────┐
│ /p/<一次性前缀>/path/page.html → 打过 data-rh-loc 的副本      │
│   + 注入 /__rh/runtime.js（描边、选中、直改、转发 ⌘L 按键）   │
│ /p/<前缀>/path/style.css、img、font、js → 工作区内只读静态文件 │
└────────────────────────────────────────────────────────────┘
```

### 写回：不新增写接口

1. 外壳拿到的是源码原文（`GET /api/file`，带 hash）。
2. 直改提交 `{ loc: [起, 止], kind: 'text' | 'attr', value }`，外壳用共享模块 `html-core/applyEdit()`（magic-string）算出新全文。
3. 走现有的 `PUT /api/file`，带上 `baseHash`。冲突检测、文件锁、SSE 推送全部复用，已有测试覆盖。
4. 保存后重新打标，预览用 idiomorph 原地更新 `data-rh-loc`（偏移变了）。

`html-core/` 是纯函数（parse、打标、applyEdit、行号和偏移互转），服务端和浏览器共用一份。

### 安全（PRD 红线是「不执行文档里的脚本」，这里必须执行，所以要隔离）

| 措施 | 防什么 |
|---|---|
| iframe 只给 `sandbox="allow-scripts"`，不给 `allow-same-origin`，页面是 opaque origin | 页面脚本读不到外壳 DOM，也带不上 SameSite=Strict 的 cookie |
| 预览放在单独端口，不设 cookie，URL 带每次运行随机生成的前缀 | 其他本地网页猜不到路径，读不到工作区文件 |
| 桥的所有 `/api` 检查 `Origin` 和 `Sec-Fetch-Site`，拒绝 `null` 和跨站来源 | 预览页用 text/plain 之类的简单请求做 CSRF |
| 预览源只读，只提供工作区内的文件，符号链接复用 `paths.mjs` 的规则 | 用 `../` 越出工作区 |
| 预览页加 CSP：`connect-src` 只放行页面自己引用过的外部域名（可配置） | 页面脚本把内容外发 |

代价：opaque origin 下页面用不了 localStorage（部分生成页面的主题切换会失效）。设置里提供「信任此文件」开关，打开后才给 `allow-same-origin`，并且换用另一个隔离端口。

## 哪些能直改、哪些只能引用

| 元素 | 判定 | 能做什么 |
|---|---|---|
| 源码里有、只含文字和简单内联标签（b/i/em/strong/a/span/code/br/sup/sub/mark） | 有 `data-rh-loc`，内容简单 | 直改 + 引用 |
| 源码里有、结构复杂 | 有 `data-rh-loc` | 引用；v0.5 起可以改属性 |
| 脚本生成的（图表、模板渲染的内容） | 没有 `data-rh-loc` | 只能引用（selector + 最近的有源码祖先的行号），由 Agent 去改生成它的代码 |

直改的清洗规则：去掉浏览器自动插入的 `<br>`、`&nbsp;` 和 `<div>` 包裹；只在改动的那一段里重新转义实体；没改的子元素按原始字节拷贝（思路同 `preserve.js`）。

## 开源组件

| 组件 | 许可 | 用途 |
|---|---|---|
| parse5（开启 `sourceCodeLocationInfo`） | MIT | 解析和偏移，和浏览器使用同一套 HTML 规范解析算法 |
| magic-string | MIT | 按偏移精确替换 |
| @codemirror/lang-html（CodeMirror 已是依赖） | MIT | 源码模式 |
| idiomorph | BSD-2 | 外部改动后原地打补丁 |
| @medv/finder | MIT | 生成短且唯一的 CSS 选择器 |
| Penpal | MIT | iframe 和外壳之间的 RPC |
| modern-screenshot（v0.5） | MIT | 引用时附上元素截图 |

只参考设计、不用代码的：Phoenix Code Live Preview Edit（AGPL）、stagewise（AGPL）。描边交互可以参考 react-grab（MIT），映射思路可以参考 Onlook（Apache-2.0）。

## 现有代码要改什么

| 位置 | 改动 |
|---|---|
| `server/config.mjs`、`paths.mjs` | 白名单加 `.html`、`.htm`；`listMarkdown` 改名为 `listDocs` |
| `server/` 新增 `preview.mjs` | 第二个监听端口、打标后输出、静态文件、CSP |
| `server/app.mjs` | 对 `/api` 做 Origin 和 Sec-Fetch-Site 检查 |
| `server/routes.mjs` `/api/quote` | 新增可选字段 `selector`、`kind` |
| 新增 `html-core/` | parse、打标、applyEdit、行号和偏移互转 |
| `web/src/editor.js` | 抽出 EditorKind 接口；`quote.js` 和 `locate.js` 改成依赖这个接口，不再直接用 ProseMirror 的 view |
| `web/src/html/` 新增 | HtmlEditor、iframe 宿主、`runtime.js`（注入预览页）、源码联动 |
| `adapters/mcp/tools.mjs` | **不新增工具**。`md_open`、`md_locate`、`md_selection` 接受 .html；`md_locate` 新增 `selector` 参数；更新工具描述 |
| `mod/hooks/register.tsx` | `Write`/`Edit` 工具调用下的「在编辑器打开」链接也覆盖 .html |
| `docs/http-api.md`、SECURITY、PRD | 更新执行脚本相关条款和隔离说明 |

## 分阶段

### 第 0 阶段：技术验证（在本目录）

一个独立的 Node 脚本加一个页面，不碰 markitright。测试样本是你机器上最近两个月的约 80 份 HTML（FDE-training、xhs、FDE-implementation），其中大部分是单文件、内联 CSS、1–3 个脚本，最大的一份 856KB。

| 通过标准 | 怎么测 |
|---|---|
| 打开、不改、保存，80 份全部字节一致 | 自动跑，比较 hash |
| 静态元素点选后定位正确率 ≥ 95% | 随机点 500 个元素，比对 `outerHTML` 和源码切片 |
| 改一处文字，diff 只落在这个元素内部 | 自动随机改 200 处 |
| 预览页里的脚本调不动桥的写接口 | 写一个恶意测试页，用 fetch、form、简单请求各试一遍 |
| 856KB 的文件打标耗时不到 200ms | 计时 |

任何一条不过，就回到这份规划重新评估，不往下走。

### 第 1 阶段：v0.4（并入 markitright）

点选、⌘L 引用（元素和文字两种）、批量引用、直改文字、源码模式双向联动、`md_locate` 回跳、外部改动原地刷新、预览隔离、Claude Code 桌面端 mod 链接、T3 Code / Codex / Antigravity 走 MCP。

### 第 2 阶段：v0.5

属性面板（class、href、src、alt、行内 style）、替换图片、引用附带截图、主题变量面板（改 `:root` 的 CSS 变量，集中写进一个 `<style>`，借鉴 live-html 的做法）、网页幻灯片翻页感知（guizang-ppt 生成的 deck）。

### 以后再看

拖拽调整同级元素顺序、Moveable 缩放并写回 style、T3 Code 的 Files 面板点击接管（和 RightMD 是同一个问题，一起解决）。

## 不做

- 页面构建器：组件库、从零搭页面。
- 框架源码映射（React、Vue 应用改的是组件源码，那是 react-grab、code-inspector 的地盘）。
- 改动脚本生成的内容：只能引用，交给 Agent 去改。
- 云端和协同编辑。

## 风险

| 风险 | 影响 | 应对 |
|---|---|---|
| 页面脚本在启动时大幅改 DOM（如整页模板渲染） | 能直改的元素很少 | 第 0 阶段统计样本里这类页面的占比；这类页面以引用为主 |
| contentEditable 在不同浏览器内核下的行为差异（Claude 桌面端的 Preview、T3 浏览器、系统浏览器） | 清洗规则漏掉某些情况 | 只开放单元素直改；清洗规则写成测试用例 |
| opaque origin 让部分页面功能失效 | 预览和真实效果不一致 | 提供「信任此文件」开关 |
| 抽 EditorKind 接口时改坏 Markdown 编辑器 | 已发布的功能出现回归 | 先单独提一个只做重构、不改行为的 PR，跑现有的 server、web、mod 测试和 smoke |
| iframe 里的按键不会冒泡到外壳 | ⌘L、⌘S、⌘P 在预览里失效 | runtime 拦截后通过 postMessage 转发 |
