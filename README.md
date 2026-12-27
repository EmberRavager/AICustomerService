# AI Customer Service · 智能客服

**一个可以切换人工接管的客服工作台。** 用 React 管理会话、机器人、知识库和回复策略，用 FastAPI 把同一套能力接到聊天页或网站小窗。

[本地启动](#本地启动) · [试一次人工接管](#试一次人工接管) · [查知识库](#查知识库) · [接入已有网站](#接入已有网站) · [接口索引](#接口索引)

## 客服接手之后，AI 还会继续答吗？

顾客问「这款耳机能连接两台设备吗」，随后要求人工处理。客服接手后，顾客又补发了一条消息。这时系统需要保留上下文，同时避免机器人和客服各给一个答复。

[聊天服务](backend/services/chat_service.py)会先保存用户消息，再检查当前会话的接管状态。开启人工接管策略且会话已被接管时，它会返回等待提示。其他消息继续经过风控、意图判断、上下文组装和模型调用。

| 想做的事 | 前端入口 | 关键代码 |
| --- | --- | --- |
| 查看历史、切换接管状态 | `/chat` | [会话管理](backend/services/memory_service.py) |
| 给不同机器人配置模型和数据 | `/robots`、`/models` | [租户配置](backend/services/tenant_service.py) · [模型适配](backend/models/model_adapter.py) |
| 编辑条目，对比关键词、向量和混合检索 | `/knowledge` | [知识库服务](backend/services/knowledge_service.py) |
| 调整询价、风险拦截和接管策略 | `/policies` | [策略服务](backend/services/policy_service.py) |
| 让访客从网页发起对话 | `/support`、`/widget` | [访客页](frontend/src/pages/PublicChatPage.tsx) · [小窗脚本](backend/static/widget.js) |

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

关闭后，重新发送同一条测试消息，检查模型能否正常回复。这一步可能产生模型调用费用。是否已有真人坐席收到消息，还要由实际接入的客服流程确认。

## 查知识库

先在 [知识库](http://127.0.0.1:3000/knowledge) 添加一条测试说明，例如「蓝鲸耳机支持同时配对两台设备」。用同一个机器人执行查询。

```bash
curl -fsS -G http://127.0.0.1:8000/api/knowledge/ \
  --data-urlencode 'query=蓝鲸耳机' \
  --data-urlencode 'search_type=keyword' \
  --data-urlencode 'limit=3'
```

再试 `vector` 或 `hybrid`，比较返回的条目和顺序。检索接口命中条目后，还需分别检查聊天请求携带的上下文和模型最终采用的信息。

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
