# AI Customer Service · 智能客服

**从一句「这款耳机能连几台设备」，看懂一个能接待顾客的 AI 客服是怎么搭起来的。**

会聊天只是第一步。顾客希望答案有依据，追问时不用重复前情，需要人工时也能顺利交接。这个项目把这三件事放进同一个可以本地运行的客服工作台。

[本地启动](#本地启动) · [试一次人工接管](#试一次人工接管) · [查知识库](#查知识库) · [接入已有网站](#接入已有网站) · [接口索引](#接口索引)

## 跟着一位顾客走一遍

下面用虚构商品「蓝鲸耳机」做演示。每次收到一条新消息，都有一个比「模型会怎么回答」更早的问题要解决。

| 顾客说 | 系统需要先弄清什么 | 你可以怎么检查 |
| --- | --- | --- |
| 这款耳机能同时连手机和电脑吗？ | 说的是哪个型号？商品资料里有明确说明吗？ | 对照[商品资料和知识检索](backend/services/knowledge_service.py)，检查发给模型的内容是否真的包含这条信息。 |
| 那两边能同时放音乐吗？ | 「两边」指什么？刚才说的是连接，还是同时播放？ | 检查[同一会话的历史](backend/services/memory_service.py)。即使支持双设备连接，也要单独找同时播放的依据。 |
| 能找人帮我确认一下吗？ | 客服是否已经接手这段对话？ | 在工作台开启接管，确认[聊天服务](backend/services/chat_service.py#L101-L135)只记录新消息并返回等待提示，不继续生成商品答复。 |

可以把它当作一个小型客服系统来用，也可以当作一份工程示例来读。第一次体验建议先试人工接管，能直接看到同一个会话里的处理方式怎样随状态改变。

<details>
<summary>如果想照着源码搭一遍，从这几处开始</summary>

| 想做的事 | 前端入口 | 关键代码 |
| --- | --- | --- |
| 查看历史、切换接管状态 | `/chat` | [会话管理](backend/services/memory_service.py) |
| 给不同机器人配置模型和数据 | `/robots`、`/models` | [租户配置](backend/services/tenant_service.py) · [模型适配](backend/models/model_adapter.py) |
| 编辑条目，对比关键词、向量和混合检索 | `/knowledge` | [知识库服务](backend/services/knowledge_service.py) |
| 调整询价、风险拦截和接管策略 | `/policies` | [策略服务](backend/services/policy_service.py) |
| 让访客从网页发起对话 | `/support`、`/widget` | [访客页](frontend/src/pages/PublicChatPage.tsx) · [小窗脚本](backend/static/widget.js) |

工作台使用 React，聊天和管理接口由 FastAPI 提供。沿着[聊天入口](backend/routes.py)进入[消息组装](backend/services/chat_service.py#L155-L181)，再看[商品资料如何进入提示词](backend/services/chat_service.py#L217-L267)，可以把表里的三件事连起来。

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
JWT_SECRET=替换为随机生成的长密钥
AUTO_SHIP_ENABLED=false
```

```bash
uv run --no-sync python main.py
```

另开一个终端检查 `curl -fsS http://127.0.0.1:8000/api/health`。正常响应包含 `success: true` 和 `data.status: "healthy"`。这一步只检查服务初始化，实际模型调用还要用聊天接口确认。调试模式下可打开 [API 文档](http://127.0.0.1:8000/docs)。

<details>
<summary>换模型、使用 Docker 或在 Windows 上启动</summary>

- 切换提供商时同步调整 `MODEL_PROVIDER` 和对应的模型、密钥、接口地址。例如 `openai` 使用 `OPENAI_MODEL`、`OPENAI_API_KEY` 和 `OPENAI_API_BASE`。完整映射见 [config.py](backend/config.py) 和 [模型适配器](backend/models/model_adapter.py)。
- Docker 路线见 [部署指南](DOCKER_GUIDE.md) 和 [Compose 文件](docker-compose.yml)。当前映射为前端 80、后端 8000、Redis 6379。启动前限制监听范围，核对后端实际收到的环境变量。Compose 中的 `JWT_SECRET_KEY` 与后端读取的 `JWT_SECRET` 名称不同，需向容器显式传入 `JWT_SECRET`。所选模型及其凭证也需传入容器。
- Windows 依赖安装可参考 [Windows 环境说明](backend/WINDOWS_SETUP.md)。构建向量检索依赖遇到问题时，先核对 Python 版本、平台和编译工具。

</details>

### 2. 启动前端

新终端进入仓库根目录，运行下面三行。

```bash
cd frontend
npm ci
HOST=127.0.0.1 REACT_APP_API_URL=http://127.0.0.1:8000 npm start
```

打开 [工作台](http://127.0.0.1:3000/)。需要更换端口时，前端 API 地址与后端允许的来源要一起调整。查看[前端路由](frontend/src/App.tsx)和[请求配置](frontend/src/services/chatService.ts)。

## 试一次人工接管

确认策略页启用了「人工接管」。下面的命令创建一个测试会话，开启接管，再往同一会话发送消息。需要 curl 和 Python 3。

```bash
API=http://127.0.0.1:8000/api
SESSION_ID=$(curl -fsS -X POST "$API/chat/sessions" |
  python3 -c 'import json, sys; print(json.load(sys.stdin)["data"]["id"])')

curl -fsS -X POST "$API/chat/sessions/$SESSION_ID/manual?enabled=true"
curl -fsS "$API/chat/" -H 'Content-Type: application/json' \
  -d "{\"session_id\":\"$SESSION_ID\",\"message\":\"请让客服帮我确认耳机型号。\"}"
```

看响应里的 `data.message`。正常情况下会提示当前会话已转人工。再查会话状态，并关闭测试会话的接管开关。

```bash
curl -fsS "$API/chat/sessions/$SESSION_ID/meta"
curl -fsS -X POST "$API/chat/sessions/$SESSION_ID/manual?enabled=false"
```

接管开关改变的是机器人接下来的行为。出现等待提示后，还需要在实际客服流程中确认有真人接单。顾客说「转人工」和坐席已经接手是两个不同的状态。

### 测试商品问答和追问

关闭接管后，在同一终端试下面两次请求。第一条附上虚构的商品资料，第二条只发一句追问。这两次请求会调用你配置的模型，可能产生费用。

```bash
curl -fsS "$API/chat/" -H 'Content-Type: application/json' --data-binary @- <<JSON
{
  "session_id": "$SESSION_ID",
  "message": "蓝鲸耳机能同时连手机和电脑吗？",
  "context": {
    "item_info": {"型号": "蓝鲸 A1", "说明": "支持双设备同时连接。"}
  }
}
JSON

curl -fsS "$API/chat/" -H 'Content-Type: application/json' --data-binary @- <<JSON
{
  "session_id": "$SESSION_ID",
  "message": "那两边能同时放音乐吗？"
}
JSON
```

第一轮可以根据说明回答。第二轮省略了型号，观察回复能否接上前文，再看它有没有把「能同时连接」推断成「能同时播放」。资料没有说明同时播放，理想的回复应该指出还需要确认。你可以用这两点判断模型表现。

这里的 `context.item_info` 只用于构造本地样例。实际接入时，商品事实应以可信的商品数据为准。

## 查知识库

先在 [知识库](http://127.0.0.1:3000/knowledge) 添加一条测试说明，例如「蓝鲸耳机支持同时配对两台设备」。用同一个机器人执行查询。

```bash
curl -fsS -G http://127.0.0.1:8000/api/knowledge/ \
  --data-urlencode 'query=蓝鲸耳机' \
  --data-urlencode 'search_type=keyword' \
  --data-urlencode 'limit=3'
```

再试 `vector` 或 `hybrid`，比较返回的条目和顺序。接着看[普通对话](backend/services/chat_service.py#L155-L181)和[流式对话](backend/services/chat_service.py#L375-L410)这两条路径。普通对话会按商品 ID 尝试取商品信息，流式对话还包含知识检索分支。**检索命中、资料进入模型输入、回答与资料一致，要分开验证。**

## 接入已有网站

- **独立聊天页**　先打开 [访客页](http://127.0.0.1:3000/support)，验证发送和历史记录。
- **右下角小窗**　在本地测试页引入以下脚本，后台从 `backend/` 目录启动时会挂载 `/static`。

```html
<script src="http://127.0.0.1:8000/static/widget.js"
        data-url="http://127.0.0.1:3000/widget"
        data-title="在线客服"></script>
```

**多机器人接入**　从 `/robots` 创建测试机器人。服务端请求可通过 `X-Tenant-Key` 传入对应的租户 Key，查询知识和发送消息时使用同一租户。上面的本地示例使用默认上下文。浏览器端代码和 URL 对访客可见，勿将长期凭证、管理令牌或店铺 Cookie 写入嵌入代码。

<details>
<summary>管理员、店铺与订单配置</summary>

管理登录使用 `POST /api/admin/login`，`GET /api/admin/me` 可核对 Bearer 令牌。机器人配置由 `/api/tenants` 管理。闲鱼账号绑定为可选功能，在授权的测试环境中配置。不要把真实 Cookie 写进示例、截图或 Issue。

订单回调由 `POST /api/orders/callback` 处理。自动发货相关策略可能触发回复文本，请先用测试数据检查已有策略。`AUTO_SHIP_ENABLED` 影响初始默认值，已有策略文件需要单独检查。回调响应不能代替实际履约凭据。

</details>

## 接口索引

| 用途 | 路径 |
| --- | --- |
| 服务检查 | `GET /api/health` |
| 普通对话与 SSE | `POST /api/chat/`、`POST /api/chat/stream` |
| 会话与历史 | `GET /api/chat/sessions`、`GET /api/chat/history` |
| 接管开关 | `POST /api/chat/sessions/{session_id}/manual?enabled=true` |
| 条目检索、添加与批量导入 | `GET /api/knowledge/`、`POST /api/knowledge/`、`POST /api/knowledge/batch` |
| 策略读取与更新 | `GET /api/policy`、`PUT /api/policy` |

完整参数见 [路由](backend/routes.py)、[请求模型](backend/models/chat_models.py)和[模型管理接口](backend/api/model_api.py)。

## 开发与排查

在 `backend/` 下运行接口及工具测试。接口测试使用替身服务，真实模型、浏览器小窗和第三方账号需要分别验证。

```bash
uv run --no-sync python -m pytest tests/test_api_endpoints.py tests/test_tool_manager.py
```

- **前端能开，聊天失败**　先试健康检查，再核对模型服务地址、可用模型 ID、授权和后端日志。
- **知识库查不到刚写的内容**　核对两次请求的租户、工作目录和检索方式，再检查向量服务。
- **重启后数据不同**　本地数据和日志使用相对路径。请从同一目录启动，容器升级前备份挂载的 `data/` 和 `logs/`。
- **提交问题**　请附操作系统、启动方式、复现步骤与脱敏后的报错。[反馈问题](https://github.com/EmberRavager/AICustomerService/issues)

基于 [FastAPI](https://fastapi.tiangolo.com/)、[LangChain](https://langchain.com/)、[ChromaDB](https://www.trychroma.com/)、[React](https://react.dev/) 和 [Ant Design](https://ant.design/) 构建。许可声明见[后端项目元数据](backend/pyproject.toml)中的 MIT 标注。
