# D1 SQL Studio

[English](README.md) | **简体中文**

Cloudflare D1 的管理界面与 REST API 网关，让你的边缘数据库可以被外部系统访问。基于 **Vue 3 + Naive UI + TypeScript + Vite** 构建。

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020)
![Vue 3](https://img.shields.io/badge/Vue-3-4FC08D?logo=vue.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?logo=typescript&logoColor=white)

## 📸 截图

### 数据表
![数据表](docs/screenshots/tables.jpg)

### SQL 查询编辑器
![SQL 查询](docs/screenshots/sql-query.jpg)

### 数据浏览器
![数据浏览器](docs/screenshots/data-browser.jpg)

## 💡 项目初衷

Cloudflare D1 是为 Cloudflare 生态内部设计的：数据通过 Worker 绑定和平台原生 API 进出。这对边缘应用来说很合适，但也留下了一个缺口：想从外部访问 D1，每个场景都得自己写一段 Worker 代码。

D1 SQL Studio 用一个自托管的 Worker 填补了这个缺口：它把数据库暴露为一套**标准化的 REST API**，带鉴权、分页和完整的查询能力，让任何外部系统（脚本、仪表盘、数据管道、BI 工具）都能以一致、可预期的方式访问 D1。管理界面则是建立在同一套 API 之上、面向人的操作层。

## ✨ 功能

- 🎨 **专业界面** - 基于 Vue 3 + Naive UI，接近专业数据库工具的体验
- 📊 **数据表管理** - 通过可视化构建器或 SQL 创建、查看、删除数据表
- 📝 **数据浏览器** - 分页、排序、搜索，浏览和管理表中数据
- ⚡ **SQL 查询编辑器** - 基于 CodeMirror 6，支持语法高亮和自动补全；多条语句的脚本作为一个事务执行
- 🗂️ **查询历史** - 持久保存的查询历史，支持搜索和筛选
- 🔐 **安全鉴权** - 多个 API Key，存储在 KV 中
- 🎯 **可视化建表** - 图形界面设计表结构，实时预览 SQL
- 🔑 **API Key 管理** - 在界面中生成、管理和吊销 API Key
- 🛡️ **安全加固** - 防 SQL 注入、标识符校验
- 🌐 **边缘计算** - 运行在 Cloudflare Workers 上，全球低延迟
- 🔌 **REST API** - 完整的 REST API，便于程序化访问
- 🔀 **多字段排序** - 同时按多列排序
- 🔗 **多表关联** - 通过 RESTful API 执行结构化的 JOIN 查询

## 🏗️ 架构

### 后端（Cloudflare Worker）
- **运行时**：Cloudflare Workers
- **数据库**：Cloudflare D1（基于 SQLite）
- **API Key 存储**：Cloudflare KV
- **静态资源**：Workers Assets
- **代码位置**：`src/worker/`

### 前端（Vue 3 单页应用）
- **框架**：Vue 3 + Composition API
- **组件库**：Naive UI
- **状态管理**：Pinia
- **路由**：Vue Router
- **编辑器**：CodeMirror 6
- **语言**：TypeScript
- **构建工具**：Vite
- **代码位置**：`src/ui/`

```
┌─────────────────┐
│   Cloudflare    │
│   Workers Edge  │
├─────────────────┤
│  Static Assets  │ ← Vite 构建产物
│  (index.html)   │
├─────────────────┤
│   API Routes    │ ← REST API (/api/*)
│   (/api/*)      │
├─────────────────┤
│   D1 Database   │ ← SQLite（数据）
├─────────────────┤
│   KV Storage    │ ← API Key
└─────────────────┘
```

## 📦 安装

需要 **Node.js 22.19 或更高版本**（Wrangler 4 的要求）。

```bash
npm install
```

## 🛠️ 开发

### 本地开发

启动前端开发服务器（支持热更新）：
```bash
npm run dev
```
访问 `http://localhost:5173`

在另一个终端启动 Worker 开发服务器：
```bash
npm run dev:worker
```
Worker 运行在 `http://localhost:8787`

前端会自动把 `/api/*` 请求代理到 Worker。

### 数据库配置

**方式一：在 wrangler.toml 中配置（本地开发）**

1. 创建 D1 数据库：
```bash
npx wrangler d1 create d1-sql-studio-db
```

2. 复制输出中的 `database_id`，更新 `wrangler.toml`：
```toml
[[d1_databases]]
binding = "DB"
database_name = "d1-sql-studio-db"
database_id = "your-database-id-here"
```

3. 重启开发服务器

**方式二：Cloudflare 控制台（生产环境，推荐）**

1. 部署 Worker
2. 进入 Cloudflare 控制台 → Workers & Pages → 你的 Worker → Settings → Bindings
3. 添加 D1 绑定：变量名填 `DB`，选择或创建数据库
4. 保存，等待几秒生效

> Wrangler 4 中，`wrangler d1` 和 `wrangler kv` 的数据操作命令默认作用于本地数据，操作线上数据需加 `--remote`。

### API Key 配置

API Key 通过界面管理，存储在 Cloudflare KV 中。

**首次设置：**
1. 部署应用（见下文）
2. 访问应用地址，会看到首次设置页面
3. 创建第一个 API Key
4. **保存生成的 Key**，它只显示一次
5. 用新 Key 登录

第一个 Key 始终是 **admin** Key。之后可以在界面的 **API Keys** 页面创建更多 Key。

### Key 权限

每个 Key 都有一个角色，并且可以限定只能使用哪些表。

| 角色 | 权限 |
|------|------|
| `admin` | 全部：读写数据行、修改表结构（表、列、索引）、执行原始 SQL、管理 API Key |
| `readwrite` | 读取、插入、更新、删除数据行；原始 SQL 中可执行数据修改（`INSERT`/`UPDATE`/`DELETE`/`REPLACE`） |
| `readonly` | 读取数据行；原始 SQL 仅限只读语句（`SELECT`/`WITH`/`VALUES`/`EXPLAIN`，以及查看结构的 `PRAGMA`） |

- **按表授权**：非 admin 的 Key 可以只开放指定的表。其他表不会出现在 `GET /api/tables` 中，访问其他接口时返回 `403`。admin Key 总是可以访问所有表。
- **限定了表的 Key 不能执行原始 SQL**：`/api/query` 和 `/api/batch` 无法可靠地限定在某些表上，所以这类 Key 不能使用它们，只能使用按表的接口和 join 接口；这类 Key 的 join 查询中也不能包含子查询、`UNION` 或 `IN 表名`。
- **旧 Key**：在引入角色之前创建的 Key 按 `admin` 处理。
- 最后一个 admin Key 不能被删除。
- Key 有效但权限不足时返回 `403 Forbidden`；Key 无效时返回 `401`。

## 🏗️ 构建

```bash
# 只构建前端
npm run build:ui

# Worker 类型检查
npm run build:worker

# 完整构建（前端 + 类型检查）
npm run build

# 运行 Worker 单元测试（vitest）
npm test
```

## 🚀 部署

### 准备工作

#### 1. 创建 D1 数据库

```bash
npx wrangler d1 create d1-sql-studio
```

复制 `database_id`，更新 `wrangler.toml`：

```toml
[[d1_databases]]
binding = "DB"
database_name = "d1-sql-studio"
database_id = "your-database-id-here"
```

#### 2. 为 API Key 创建 KV 命名空间

```bash
npx wrangler kv namespace create "API_KEYS"
```

复制 `id`，更新 `wrangler.toml`：

```toml
[[kv_namespaces]]
binding = "API_KEYS"
id = "your-kv-id-here"
```

### 部署

```bash
npm run deploy
```

该命令会构建前端并部署到 Cloudflare Workers。

### 首次设置

1. 访问 Worker 地址
2. 进入 **First-Time Setup** 页面
3. 为第一个 API Key 填写名称，点击 **Generate API Key**
4. 复制并妥善保存 Key，它不会再次显示
5. 点击 **Continue to Dashboard**

## 📁 项目结构

```
d1-sql-studio/
├── src/
│   ├── worker/                  # 后端（Cloudflare Worker）
│   │   ├── index.ts            # Worker 入口
│   │   ├── router.ts           # API 路由
│   │   ├── db.ts               # D1 数据库操作
│   │   ├── auth.ts             # 鉴权
│   │   ├── apikeys.ts          # API Key 管理（KV）
│   │   ├── permissions.ts      # Key 角色与按表授权
│   │   ├── security.ts         # SQL 词法分析与校验
│   │   └── types.ts            # TypeScript 类型
│   └── ui/                      # 前端（Vue 3 单页应用）
│       ├── main.ts             # 应用入口
│       ├── App.vue             # 根组件（Naive UI providers）
│       ├── env.d.ts            # Vue 模块声明
│       ├── router/
│       │   └── index.ts        # Vue Router + 路由守卫
│       ├── stores/
│       │   ├── auth.ts         # 登录状态与 Key 权限
│       │   ├── tables.ts       # 表列表与当前选中的表
│       │   └── notification.ts # showToast / showConfirm
│       ├── composables/
│       │   ├── useTableSchema.ts  # 加载表结构（5 分钟缓存）
│       │   └── useExport.ts       # 导出 CSV / JSON / SQL
│       ├── layouts/
│       │   └── DashboardLayout.vue  # 侧栏 + 主内容布局
│       ├── views/
│       │   ├── auth/
│       │   │   ├── LoginView.vue
│       │   │   └── FirstTimeSetupView.vue
│       │   ├── tables/TablesView.vue
│       │   ├── data/DataBrowserView.vue
│       │   ├── query/QueryEditorView.vue
│       │   └── keys/ApiKeysView.vue
│       ├── components/
│       │   ├── tables/
│       │   │   ├── CreateTableModal.vue
│       │   │   ├── VisualTableBuilder.vue  # 图形化建表 + SQL 预览
│       │   │   └── EditTableModal.vue       # 列 / 重命名 / 索引
│       │   ├── data-browser/
│       │   │   ├── AddRowModal.vue
│       │   │   ├── EditRowModal.vue
│       │   │   └── ApiDocumentation.vue     # 可折叠的 REST API 说明
│       │   ├── query-editor/
│       │   │   ├── SqlEditor.vue            # CodeMirror 6 封装
│       │   │   ├── ResultsTable.vue
│       │   │   ├── QueryHistory.vue
│       │   │   └── KeyboardShortcuts.vue
│       │   └── shared/
│       │       └── NullValue.vue
│       └── lib/                 # 纯 TypeScript 工具（不依赖框架）
│           ├── api.ts          # ApiClient 类
│           ├── exportUtils.ts  # 导出 CSV / JSON / SQL
│           ├── queryHistory.ts # 基于 localStorage 的查询历史
│           └── utils.ts
├── test/                        # Worker 单元测试（vitest）
├── public/                      # 静态资源
├── dist/                        # 构建产物
├── index.html                  # HTML 模板
├── vite.config.ts              # Vite 配置
├── vitest.config.ts            # 测试配置
├── tsconfig.json               # TypeScript 配置（前端）
├── tsconfig.worker.json        # TypeScript 配置（Worker）
├── wrangler.toml               # Cloudflare Workers 配置
└── package.json
```

## 🔧 API 使用

所有 API 接口都需要 `Authorization` 请求头：

```bash
Authorization: Bearer your-api-key
```

### 列出数据表
```bash
GET /api/tables
```

### 获取表结构
```bash
GET /api/tables/:tableName/schema
```

### 获取表数据
```bash
GET /api/tables/:tableName/rows?page=1&limit=50&sortBy=id&sortOrder=asc&search=keyword
```

**查询参数：**
- `page` — 页码（默认 1）
- `limit` — 每页行数（默认 50，最大 1000）
- `sortBy` — 排序列（单字段）
- `sortOrder` — `asc` 或 `desc`（默认 asc）
- `sort` — 多字段排序，格式：`field1:order1,field2:order2`
- `search` — 在所有 TEXT 列中搜索关键词

**多字段排序示例：**
```bash
# 先按 name 升序，再按 created_at 降序
GET /api/tables/users/rows?sort=name:asc,created_at:desc
```

### 执行 SQL 查询
```bash
POST /api/query
Content-Type: application/json

{
  "sql": "SELECT * FROM users WHERE created_at > ? LIMIT ?",
  "params": ["2024-01-01", 10]
}
```

**允许的语句：** `SELECT`、`WITH`、`VALUES`、`EXPLAIN`、`PRAGMA`、`INSERT`、`REPLACE`、`UPDATE`、`DELETE`、`CREATE [UNIQUE] INDEX`、`DROP INDEX`，并受 Key 角色的进一步限制（见 [Key 权限](#key-权限)）。

**安全：** 参数化查询；禁止一次执行多条语句；不能通过此接口创建或删除表、视图、触发器。

### 批量执行（事务）
```bash
POST /api/batch
Content-Type: application/json

# 一段脚本：在字符串、标识符和注释之外的 ';' 处拆分
{ "sql": "INSERT INTO users(name) VALUES ('a'); UPDATE stats SET n = n + 1; SELECT * FROM users" }

# 或者逐条给出语句，每条可带参数
{ "statements": [
    { "sql": "INSERT INTO users(name) VALUES (?)", "params": ["a"] },
    "UPDATE stats SET n = n + 1"
] }
```

用 D1 的 `batch()` 按顺序执行最多 100 条语句，作为**一个事务**：任何一条失败，所有语句都不会生效。执行前，每条语句都会像 `/api/query` 一样检查（允许的语句类型和 Key 的权限），任何一条不通过则全部不执行。响应中每条语句对应一项结果：

```json
{ "success": true, "data": [
  { "sql": "INSERT ...", "results": [], "meta": { "changes": 1, "last_row_id": 7, "duration": 0.3, "rows_read": 0, "rows_written": 1 } }
] }
```

界面中的 SQL 编辑器使用的就是这个接口：多条语句的脚本会为每条语句显示一个结果标签页；选中一段文字后按 Ctrl+Enter 只执行选中的部分。

### 多表关联查询

```bash
POST /api/join
Content-Type: application/json

{
  "baseTable": "users",
  "joins": [
    { "table": "orders", "type": "LEFT", "on": "users.id = orders.user_id" }
  ],
  "select": ["users.*", "COUNT(orders.id) as order_count"],
  "where": "users.created_at > ?",
  "groupBy": ["users.id"],
  "orderBy": "order_count DESC",
  "limit": 20,
  "params": ["2024-01-01"]
}
```

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `baseTable` | string | ✅ | 主表名 |
| `joins` | JoinConfig[] | ✅ | JOIN 配置（1–10 个） |
| `select` | string[] | ❌ | 要查询的列（默认 `["*"]`） |
| `where` | string | ❌ | WHERE 条件，使用 `?` 占位符 |
| `groupBy` | string[] | ❌ | GROUP BY 列 |
| `having` | string | ❌ | HAVING 条件 |
| `orderBy` | string | ❌ | ORDER BY 子句 |
| `limit` | number | ❌ | 最大返回条数（最大 1000） |
| `offset` | number | ❌ | 分页偏移 |
| `params` | any[] | ❌ | WHERE / HAVING 中占位符的值 |

### 数据表与数据行

```bash
POST   /api/tables                      # 创建表（body: { sql }）
DELETE /api/tables/:tableName           # 删除表
POST   /api/tables/:tableName/rows      # 插入行
PUT    /api/tables/:tableName/rows/:id  # 更新行
DELETE /api/tables/:tableName/rows/:id  # 删除行
```

### 列管理

```bash
POST   /api/tables/:tableName/columns               # 添加列（admin）
PUT    /api/tables/:tableName/columns/:columnName   # 重命名列（admin）— body: { newColumnName }
DELETE /api/tables/:tableName/columns/:columnName   # 删除列（admin）
PUT    /api/tables/:tableName/rename                # 重命名表（admin）— body: { newTableName }
```

```bash
# 添加列。columnType：INTEGER | TEXT | REAL | BLOB | NUMERIC，可带长度，例如 NUMERIC(10,2)
# constraints（可选）：NOT NULL、NULL、UNIQUE、DEFAULT <字面量>、COLLATE BINARY|NOCASE|RTRIM、
#                     REFERENCES 表[(列)] [ON DELETE|UPDATE 动作]
POST /api/tables/users/columns
{ "columnName": "status", "columnType": "TEXT", "constraints": "NOT NULL DEFAULT 'active'" }
```

### 索引管理

```bash
GET    /api/tables/:tableName/indexes                     # 列出索引
GET    /api/tables/:tableName/indexes/:indexName/columns  # 索引包含的列
POST   /api/tables/:tableName/indexes                     # 创建索引
DELETE /api/tables/:tableName/indexes/:indexName          # 删除索引
```

### API Key 管理

```bash
GET    /api/keys/me       # 当前 Key 的名称和权限（任意 Key）
GET    /api/keys          # 列出 Key（admin）
POST   /api/keys          # 创建 Key（admin）— body: { name, description?, role?, tables? }
DELETE /api/keys/:name    # 删除 Key（admin）
GET    /api/keys/status   # 是否已有 Key（无需鉴权）
```

```bash
# 创建一个只读、只能访问两张表的 Key
POST /api/keys
{ "name": "reporting", "role": "readonly", "tables": ["orders", "customers"] }

# role: "admin"（默认）| "readwrite" | "readonly"
# tables: 不传或传 null 表示所有表；admin Key 会忽略此项
```

## 📝 脚本命令

| 命令 | 说明 |
|------|------|
| `npm run dev` | 启动前端开发服务器（端口 5173） |
| `npm run dev:worker` | 启动 Worker 开发服务器（端口 8787） |
| `npm run build` | 完整构建（前端 + 类型检查） |
| `npm run build:ui` | 只构建前端 |
| `npm run build:worker` | Worker 类型检查 |
| `npm run preview` | 预览生产构建 |
| `npm run deploy` | 构建前端并部署到 Cloudflare |
| `npm test` | 运行 Worker 单元测试 |

## 🎯 技术栈

**前端：**
- 🟢 Vue 3 — Composition API
- 🎨 Naive UI — 专业组件库
- 🍍 Pinia — 状态管理
- 🔀 Vue Router — 前端路由
- 📝 CodeMirror 6 — 支持语法高亮的 SQL 编辑器
- 📘 TypeScript 5
- ⚡ Vite 5

**后端：**
- ☁️ Cloudflare Workers — 边缘计算
- 🗄️ Cloudflare D1 — SQLite 数据库
- 📦 Workers Assets — 静态资源托管

**工具：**
- 🔨 Wrangler — Cloudflare 命令行工具
- 📦 npm

## 🔒 安全特性

- **API Key 管理** — 多个 Key 存储在 KV 中，通过界面管理
- **基于角色的权限** — admin / readwrite / readonly 三种 Key，可限定到指定的表
- **防 SQL 注入** — 用严格的正则校验标识符
- **语句白名单** — 先对 SQL 做词法分析（字符串、标识符、注释），再检查语句类型和多语句
- **标识符加引号** — 所有 SQL 标识符自动加引号
- **同源 CORS** — API 默认只允许同源请求
- **登录保持** — 从 localStorage 自动登录，退出时清除

## 🐛 常见问题

### 出现 "DATABASE_NOT_BOUND" 错误

1. 创建 D1 数据库：`npx wrangler d1 create d1-sql-studio`
2. 更新 `wrangler.toml` 中的 `database_id`
3. 重新部署：`npm run deploy`

### 没有出现首次设置页面

1. 创建 KV 命名空间：`npx wrangler kv namespace create "API_KEYS"`
2. 在 `wrangler.toml` 中填入命名空间 ID
3. 重新部署并清除浏览器缓存

### 构建报错

```bash
rm -rf node_modules package-lock.json
npm install
npm run build
```

### TypeScript 报错

```bash
tsc --noEmit                           # 前端
tsc --project tsconfig.worker.json    # Worker
```

## 🤝 参与贡献

欢迎贡献！请随时提交 Pull Request。

## 📄 许可证

MIT 许可证，详见 [LICENSE](LICENSE)。

## 🙏 致谢

- 构建于 [Cloudflare Workers](https://workers.cloudflare.com/)
- 由 [Cloudflare D1](https://developers.cloudflare.com/d1/) 驱动
- 界面基于 [Vue 3](https://vuejs.org/) + [Naive UI](https://www.naiveui.com/)
- 编辑器来自 [CodeMirror](https://codemirror.net/)
- 由 [Vite](https://vitejs.dev/) 打包

---

**如果觉得有用，请给这个仓库点个 Star ⭐！**
