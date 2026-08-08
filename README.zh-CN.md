# 鲸语 Whale Talk

> **English**: [README.md](README.md)

鲸语 Whale Talk 是一个基于 **Tauri 2** 与 **React** 的极简桌面聊天应用，使用 [DeepSeek Responses API](https://api-docs.deepseek.com/zh-cn/guides/responses_api/)。重点使用 DeepSeek 服务端提供的 `web_search` 工具，支持流式输出与桌面宠物。第一版仅支持 Linux。

**仓库**：<https://github.com/jmjoy/whale-talk>

> **⚠️ 100% Vibe Coded**
>
> 本项目 100% 由 vibe coding（AI 辅助编程）生成。

## 功能

- DeepSeek Responses API 流式输出（SSE），Markdown 动态渲染
- 思维链展示，支持三种折叠模式：始终折叠、输出完后折叠（默认）、始终展开
- 自定义系统提示词模板，支持 `$model` 和 `$date` 变量；在会话创建时固化，后续修改模板不会影响已创建的会话
- 会话级模型选择（目前为 `deepseek-v4-flash`）与思考强度（`none` / `low` / `high` / `max`）；新建会话会继承当前打开会话的模型、思考强度与联网搜索设置
- 会话级联网搜索开关，只使用内置 `web_search` 工具，不调用其他工具、不与系统交互
- 会话与消息持久化到 SQLite，支持全文搜索（标题 + 消息正文，中文/英文）
- 首条回复后自动总结标题，也提供手动“生成标题”按钮
- 删除已有消息的会话前会先弹出确认框；空白会话直接删除
- 外观：浅色 / 深色 / 跟随系统三套主题，基于 design token 的统一配色
- 背景：内置渐变预设，可独立调节不透明度与虚化强度
- 字体：支持任意 CSS font-family 值，以及 80%–150% 的字体大小缩放，作用于整个界面
- 代码块语法高亮（highlight.js），配色随主题切换，带语言标签与一键复制
- 消息可一键复制，显示相对时间戳；侧栏会话按用户最近发送消息的时间排序，并按“今天 / 昨天 / 最近 7 天 / 更早”分组
- 生成过程中可随时停止，已输出的内容会保留
- 自动滚屏仅在视图接近底部时跟随新内容；向上滚动阅读历史内容不会被打断，需要时会出现“回到底部”按钮
- API Key 通过 [oo7](https://crates.io/crates/oo7) 存入系统密钥服务（GNOME Keyring / KWallet），前端不接触完整 Key
- 国际化：简体中文与英文，并提供本中文说明与英文 `README.md`
- 桌面宠物：独立无边框、透明、置顶窗口，可拖拽，点击可唤起/隐藏主窗口；可在**设置 → 通用**中开启并调节大小，也可通过托盘菜单开关

## 目录结构

```text
whale-talk/
├── frontend/                 # React + TypeScript + Vite 前端
│   ├── index.html            # 主窗口
│   ├── pet.html              # 桌宠窗口
│   └── src/
│       ├── pages/            # 聊天 / 设置
│       ├── components/       # 侧栏、消息、Markdown、搜索
│       ├── stores/           # 应用状态与流事件处理
│       ├── styles/           # design token 与分层样式表
│       ├── lib/              # 主题、背景、字体、系统提示词、时间、剪贴板等纯逻辑
│       ├── i18n/             # en / zh-CN 语言资源
│       └── assets/pet.png    # 临时桌宠图片
├── backend/                  # Tauri 2 宿主与 Rust 后端
│   ├── src/main.rs           # 命令、窗口、桌宠命中区
│   ├── tauri.conf.json
│   └── crates/whale-core/    # API 客户端、SSE、SQLite、密钥、标题总结
├── Cargo.toml                # Cargo workspace
└── pnpm-workspace.yaml       # pnpm workspace
```

## 环境要求（Linux）

- Rust 1.85+（已在 1.97 验证）
- Node.js 20+ 与 pnpm 9+
- Tauri 2 Linux 系统依赖：`libwebkit2gtk-4.1-dev`、`libgtk-3-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`build-essential`
- 需要 GNOME Keyring 或 KWallet 等 Secret Service 实现

## 快速开始

```bash
pnpm install
pnpm dev
```

`pnpm dev` 会自动安装用户级桌面入口（`~/.local/share/applications/io.github.jmjoy.whale-talk.desktop`），Wayland 任务栏（GNOME/COSMIC）才能把窗口匹配到应用图标。如果直接执行 `cd backend && cargo tauri dev`，请先在仓库根目录运行一次 `node scripts/setup-linux-icon.mjs`。

桌宠默认关闭，可在**设置 → 通用**中开启**桌面宠物**来显示（托盘菜单也可开关）。请先在**设置**中保存 DeepSeek API Key，然后新建会话即可开始聊天。

## 外观设置

进入**设置 → 外观**可以调整：

- **主题**：浅色 / 深色 / 跟随系统
- **背景**：极光、暮色、深海、素灰，或“无”（纯主题底色）
- **背景不透明度**（0–100%）：数值越低背景越淡，界面文字越清晰
- **背景虚化**（0–40px）：虚化背景细节。虚化只作用在独立的背景图层上，界面文字不受影响

> 说明：“跟随系统”依赖 WebView 能读到桌面的深色偏好（`prefers-color-scheme`）。部分 Linux 桌面环境不会把该偏好传给应用，此时会回退为浅色，可手动指定浅色或深色。

> 说明：半透明面板会在支持的环境下叠加 `backdrop-filter` 毛玻璃效果。旧版 WebKitGTK 可能不支持该属性，面板底色本身已保证文字对比度，因此只会少一层玻璃质感，不影响可读性。

## 通用设置

进入**设置 → 通用**可以调整：

- **折叠思维链**：始终折叠 / 输出完后折叠（默认）/ 始终展开。新回复在流式输出期间遵循该模式，回复结束的瞬间也会重新按该模式生效，无论中途手动如何切换；三种模式下都可以手动展开或折叠单条消息。
- **自定义系统提示词**：作为顶层 `instructions` 字段随会话内每次请求发送的模板，支持 `$model`（当前会话模型）与 `$date`（今日日期）两个变量。留空时使用内置默认提示词；渲染后的文本会在会话创建时固化，后续修改模板不会影响已创建的会话；消息列表顶部会有一条小提示，展示该会话实际生效的提示词。
- **字体**：任意 CSS font-family 值（留空则使用系统默认字体），以及 80% 到 150% 的字体大小缩放，作用于整个界面。
- **桌面宠物**：在桌面上显示或隐藏宠物，并可将其缩放至 50%–150%（100% 为基准 180px 窗口）。

## API 说明

- 接口地址：`https://api.deepseek.com/responses`
- 默认模型：`deepseek-v4-flash`
- API Key 只保存在系统密钥服务中，不会回传给前端
- 会话开启联网搜索时，请求包含 `tools: [{ "type": "web_search" }]`；不使用函数调用、文件访问或任何其他工具

## 构建

```bash
pnpm build          # 前端类型检查 + Vite 构建
pnpm --dir frontend test   # 前端单元测试（Vitest）
cd backend
cargo test --workspace
cargo clippy --workspace -- -D warnings
cargo tauri build   # 生成 deb / AppImage
```

## 桌面宠物

桌宠默认关闭，可在**设置 → 通用 → 桌面宠物**中开启，也可通过托盘菜单开关。桌宠窗口按需创建，大小跟随**宠物大小**滑块（50%–150%，100% 为基准 180×180 窗口）。

当前桌宠使用 `frontend/src/assets/pet.png`。图片自带 alpha 通道，桌宠会直接把它作为窗口点击区域，不再需要背景抠像。

后续更换桌宠图片时，直接替换 `frontend/src/assets/pet.png`（或使用透明背景的 `pet.webp`）；只有图片没有透明像素时才会自动启用 flood-fill 抠像逻辑。

> 说明：原生 Wayland 下的逐像素点击穿透取决于合成器支持。若 GDK input-shape 调用无效，桌宠会回退为窗口内的矩形命中区域。

> 说明：应用原生运行于 Wayland。置顶使用 GTK 的 keep-above 提示，是否生效取决于当前合成器。

## 数据存储

- SQLite 数据库：Tauri 应用数据目录（常见位置 `~/.local/share/io.github.jmjoy.whale-talk/whale-talk.db`）
- API Key：系统 Secret Service，属性 `app=whale-talk`、`key=deepseek_api_key`

## 权限范围

除已有的窗口控制权限外，本版本新增：

- `clipboard-manager:allow-write-text`：仅允许写入剪贴板文本（用于复制消息）

## 许可证

[Mulan PSL v2](http://license.coscl.org.cn/MulanPSL2)（木兰宽松许可证，第 2 版）。完整许可证文本见 [LICENSE](LICENSE)。
