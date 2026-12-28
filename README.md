# AI Customer Service · 智能客服

**给小商家的一套自建在线客服：把常见问题整理成知识，发布客服链接或网站小窗，无法确认时交给人工。**

会聊天只是第一步。顾客希望答案有依据，追问时不用重复前情，需要人工时也能顺利交接。这个项目把这三件事放进同一个可以本地运行的客服工作台。

[本地启动](#本地启动) · [商家快速上手](#商家快速上手) · [接入已有网站](#接入已有网站) · [安全与迁移](#安全与迁移) · [接口索引](#接口索引)

## 跟着一位顾客走一遍

下面用虚构商品「蓝鲸耳机」做演示。每次收到一条新消息，都有一个比「模型会怎么回答」更早的问题要解决。

| 顾客说 | 系统需要先弄清什么 | 你可以怎么检查 |
| --- | --- | --- |
| 这款耳机能同时连手机和电脑吗？ | 说的是哪个型号？商品资料里有明确说明吗？ | 对照[商品资料和知识检索](backend/services/knowledge_service.py)，检查发给模型的内容是否真的包含这条信息。 |
| 那两边能同时放音乐吗？ | 「两边」指什么？刚才说的是连接，还是同时播放？ | 检查[同一会话的历史](backend/services/memory_service.py)。即使支持双设备连接，也要单独找同时播放的依据。 |
| 能找人帮我确认一下吗？ | 客服是否已经接手这段对话？ | 在工作台开启接管，确认[聊天服务](backend/services/chat_service.py)只记录新消息并返回等待提示，不继续生成商品答复。 |

可以把它当作一个小型客服系统来用，也可以当作一份工程示例来读。第一次体验建议走下面的商家快速上手，不需要配置租户 Key 或绑定电商账号。

<details>
<summary>如果想照着源码搭一遍，从这几处开始</summary>

| 想做的事 | 前端入口 | 关键代码 |
| --- | --- | --- |
| 查看历史、切换接管状态 | `/chat` | [会话管理](backend/services/memory_service.py) |
| 给不同机器人配置模型和数据 | `/robots`、`/models` | [租户配置](backend/services/tenant_service.py) · [模型适配](backend/models/model_adapter.py) |
| 编辑条目，对比关键词、向量和混合检索 | `/knowledge` | [知识库服务](backend/services/knowledge_service.py) |
| 调整询价、风险拦截和接管策略 | `/policies` | [策略服务](backend/services/policy_service.py) |
| 让访客从网页发起对话 | `/support/{public_id}` | [访客页](frontend/src/pages/PublicChatPage.tsx) · [小窗脚本](backend/static/widget.js) |

工作台使用 React，聊天和管理接口由 FastAPI 提供。沿着[聊天入口](backend/routes.py)进入[消息组装](backend/services/chat_service.py)，再看[商品资料如何进入提示词](backend/services/chat_service.py)，可以把表里的三件事连起来。

</details>

> 建议先在本机用虚构数据体验。接入外部模型时，会话内容可能发给配置的服务。公开部署前请单独核查管理接口的访问控制、租户隔离、日志脱敏和凭证保管。下文不需要绑定真实店铺或提交订单。

## 本地启动

准备 Git、Python 3.11、uv、Node.js 和 npm。以下命令使用 Bash。只测试后端时可以跳过前端。

### 1. 启动后端

```bash
git clone https://github.com/EmberRavager/AICustomerService.git
cd AICustomerService/backend
uv sync --python 3.11 --frozen --extra dev --no-install-project
```

在 `backend/.env` 中填写本机测试配置。默认提供商是 `qwen`，把占位值替换成自己可用的配置。密钥只放在后端。

```dotenv
HOST=127.0.0.1
PORT=8000
DEBUG=true
MODEL_PROVIDER=qwen
QWEN_MODEL=qwen-turbo
QWEN_API_KEY=替换为自己的模型密钥
ADMIN_USERNAME=local_admin
ADMIN_PASSWORD=替换为独立的管理密码
JWT_SECRET=替换为至少32字符的随机密钥
AUTO_SHIP_ENABLED=false
```

```bash
uv run --no-sync python main.py
```

另开一个终端检查 `curl -fsS http://127.0.0.1:8000/api/health`。正常响应包含 `success: true` 和 `data.status: "healthy"`。这一步只检查服务初始化，实际模型调用还要用聊天接口确认。调试模式下可打开 [API 文档](http://127.0.0.1:8000/docs)。

<details>
<summary>换模型、使用 Docker 或在 Windows 上启动</summary>

- 切换提供商时同步调整 `MODEL_PROVIDER` 和对应的模型、密钥、接口地址。例如 `openai` 使用 `OPENAI_MODEL`、`OPENAI_API_KEY` 和 `OPENAI_API_BASE`。完整映射见 [config.py](backend/config.py) 和 [模型适配器](backend/models/model_adapter.py)。
- Docker 路线见 [部署指南](DOCKER_GUIDE.md) 和 [Compose 文件](docker-compose.yml)。当前映射为前端 80、后端 8000、Redis 6379。启动前限制监听范围，核对后端实际收到的环境变量。复制 [环境变量模板](backend/.env.example) 到根目录 .env，设置随机 JWT_SECRET、独立 ADMIN_PASSWORD 和所选模型凭证。Compose 默认 Qwen，兼容旧 JWT_SECRET_KEY；默认不开启自动发货。
- Windows 依赖安装可参考 [Windows 环境说明](backend/WINDOWS_SETUP.md)。构建向量检索依赖遇到问题时，先核对 Python 版本、平台和编译工具。

</details>

### 2. 启动前端

新终端进入仓库根目录，运行下面三行。

```bash
cd frontend
npm ci
HOST=127.0.0.1 npm start
```

打开 [工作台](http://127.0.0.1:3000/)。开发模式默认通过 CRA proxy 请求 localhost:8000；Docker 中默认通过同源 /api 路由访问后端。需要直连其他后端时可显式设置 REACT_APP_API_URL，并配合后端允许的来源。查看[前端路由](frontend/src/App.tsx)和[请求配置](frontend/src/services/chatService.ts)。

## 商家快速上手

这是单店主/运营者自建版本，不是多账号 SaaS。安装者只配置一次服务端模型密钥、管理员账号和密码；工作台内不会要求商家填写模型或租户 Key。

1. 打开 http://127.0.0.1:3000/（Docker 默认前端端口 80），使用已配置的管理员账号登录。
2. 创建虚构的「蓝鲸小店」，添加问题「多久发货？」；答案「48 小时内发货。」，保存。
3. 在「测试客服」先输入「多久发货？」，再换一种问法「什么时候能发出？」。前者直接返回商家原文，不调用模型；后者调用服务端模型尝试选择 FAQ，可能产生费用。预览不会写入顾客收件箱。
4. 点击「发布客服」，复制生成的链接，在另一个浏览器或隐身窗口打开。顾客不需要登录或输入密钥。
5. 在顾客页面提问「多久发货？」或「什么时候能发出？」。精确匹配直接回复商家原文；其他问题由模型从有限候选 FAQ 中选择一个已有编号，只有明确且能覆盖问题的有效编号才返回对应商家原文。模型不生成业务答案，不匹配、不明确、多意图、格式错误或模型不可用时转人工。
6. 再问「能否寄到月球？」。没有可靠 FAQ 时，系统不编造答案，直接标记人工待处理；顾客也可主动点击「联系人工客服」。
7. 返回商家工作台，点击刷新收件箱、选择会话，已转人工的会话可直接撰写并发送回复。AI 模式必须先接管。顾客端每 5 秒读取新消息，也可手动刷新。
8. 修改已发布 FAQ 后先保存草稿，点击「更新发布」才会影响顾客。取消发布立即拒绝公开访问，重新发布不会恢复此前访客凭证。

人工待处理表示已经进入店主收件箱，不保证商家在线或接单。没有订单查询、退款、自动发货或第三方账号操作。旧管理页面仍可进入，但不等同于本次公开客服问答范围。

<details>
<summary>工程调试入口</summary>

通过工作台登录取得管理员 Bearer JWT 后，作为安装者可测试原来 API 的普通/SSE 聊天、知识库、会话管理和策略。不要将管理员令牌写进 URL、浏览器公共页面或代码库；通过 `Authorization: Bearer <admin-token>` 传入（额外的 `X-Tenant-Key` 仅用于选择已登录的租户）。

当前模型适配器仍为同步生成，原 SSE 管理聊天发送完整文本事件及终止事件，不是模型逐 Token 流。公开客服首版使用完成后的历史读取与轮询，不伪装实时推送。

</details>

## 接入已有网站

发布后可直接复制独立客服链接，格式为 `/support/<公开店铺ID>`。工作台还提供网页嵌入 HTML，复制即可。手动嵌入例子（替换为工作台生成的真实公开 URL）：

```html
<iframe src="https://YOUR-SUPPORT-HOST/support/PUBLIC_ID?embed=1"
        title="在线客服" width="360" height="560"></iframe>
```

公开店铺 ID 只是入口地址，不是密码。访客初次进入后由服务端签发只限其会话的随机凭证。浏览器仅保存该访客凭证，不需要管理员令牌或租户 Key。iframe 跨域存储受浏览器隐私策略影响时，重新加载可能创建新会话；独立页面可作为备用入口。

## 安全与迁移

- 原版 `/support?tenant_key=…`、`/widget?tenant_key=…` 已停用。部署者应删除旧嵌入代码、在管理员页面重置曾暴露的租户 Key，改为新发布链接。
- 旧管理 API（包括会话历史、知识库、策略、租户、模型、订单回调）要求管理员 Bearer JWT；`X-Tenant-Key` 只是管理员已登录后的租户选择器。旧服务器调用需补充管理员认证。管理员登录必须使用独立密码和至少 32 字符的密钥，旧版令牌失效后重新登录。
- 公开 API 只作用于已发布店铺；凭证与该店铺、会话及发布世代绑定，仅存服务端 SHA-256，默认 30 天有效，取消发布撤销。访客不具备管理、订单或其他会话访问能力。
- 默认单进程每店每分钟创建访客会话 30 次、聊天 60 次，均可在环境变量配置。限流不是全站 DDoS 防护，重启后不会保留窗口；大流量上线前需补反向代理限流、持久化配额、监控、隐私条款、数据保留和删除机制。
- 使用 HTTPS、限制服务监听与管理访问范围、备份 `data/`。首版文件存储及会话锁面向单进程安装，不宣称支持跨进程并发或多商家账号隔离；一个管理员可管理此安装内的多个店铺。
- 非精确 FAQ 的预览与顾客查询会调用配置的模型服务（单次 FAQ 选择，默认 15 秒等待，可由 MERCHANT_FAQ_TIMEOUT_SECONDS 配置），并发送顾客问题和候选已填 FAQ。先按字词重叠排序，最多 24 条、24,000 字符的完整候选资料；模型只能选择合法编号，返回内容始终来自商家原文。超时后不重试，已发出的同步模型请求可能仍在后台结束。真实模型可能错误选中某条合法 FAQ，或未召回全部语义相似问题；离线测试只证明流程和输出边界，不证明真实模型的语义准确率。分享给真实顾客之前请完成实际模型验收。

## 接口索引

| 用途 | 路径 |
| --- | --- |
| 服务检查 | `GET /api/health` |
| 商家工作台（管理员） | `/api/merchant/shops`、`/api/merchant/shops/{shop_id}/faqs`、`preview`、`publish`、`inbox` |
| 顾客（会话凭证） | `/api/public/shops/{public_id}`、`.../sessions`、`.../sessions/{session_id}/history`、`chat`、`handoff` |
| 普通对话与 SSE | `POST /api/chat/`、`POST /api/chat/stream` |
| 会话与历史 | `GET /api/chat/sessions`、`GET /api/chat/history` |
| 接管开关 | `POST /api/chat/sessions/{session_id}/manual?enabled=true` |
| 条目检索、添加与批量导入 | `GET /api/knowledge/`、`POST /api/knowledge/`、`POST /api/knowledge/batch` |
| 策略读取与更新 | `GET /api/policy`、`PUT /api/policy` |

完整参数见 [路由](backend/routes.py)、[请求模型](backend/models/chat_models.py)和[模型管理接口](backend/api/model_api.py)。

## 开发与排查

在 `backend/` 下运行接口及工具测试。接口测试使用替身服务，真实模型、浏览器小窗和第三方账号需要分别验证。

```bash
uv run --no-sync python -m pytest
```

也可单独安装 backend/requirements-test.txt 运行离线测试，无需模型密钥或向量服务。前端测试在 frontend/ 下运行 CI=true npm test -- --watchAll=false --runInBand；npm run build 构建产物（仓库现有 ESLint 警告仍保留）。

- **前端能开，聊天失败**　先试健康检查，再核对模型服务地址、可用模型 ID、授权和后端日志。
- **知识库查不到刚写的内容**　核对两次请求的租户、工作目录和检索方式，再检查向量服务。
- **重启后数据不同**　本地数据和日志使用相对路径。会话历史以单文件原子替换保存，仍非多进程数据库事务。请从同一目录启动，容器升级前备份挂载的 `data/` 和 `logs/`。
- **提交问题**　请附操作系统、启动方式、复现步骤与脱敏后的报错。[反馈问题](https://github.com/EmberRavager/AICustomerService/issues)

基于 [FastAPI](https://fastapi.tiangolo.com/)、[LangChain](https://langchain.com/)、[ChromaDB](https://www.trychroma.com/)、[React](https://react.dev/) 和 [Ant Design](https://ant.design/) 构建。许可声明见[后端项目元数据](backend/pyproject.toml)中的 MIT 标注。
