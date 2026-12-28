"""Single-installation merchant workbench and scoped public visitor API."""
import asyncio
import hashlib
import hmac
import secrets
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from typing import Optional
from uuid import uuid4
from weakref import WeakValueDictionary

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, ConfigDict
from loguru import logger

from auth import require_admin, require_configured_admin
from config import get_settings
from models.chat_models import ChatHistory, ChatRequest, MessageType
from routes import create_response
from services.chat_service import ChatService
from services.memory_service import MemoryService
from services.tenant_service import TenantService


def no_store(response: Response):
    response.headers["Cache-Control"] = "no-store"


merchant_router = APIRouter(
    prefix="/api/merchant", tags=["merchant"], dependencies=[Depends(require_admin), Depends(no_store)]
)
public_router = APIRouter(
    prefix="/api/public/shops", tags=["visitor"], dependencies=[Depends(no_store)]
)

# Serialize visitor/merchant actions on the same conversation in the supported
# one-process file-backed installation. The weak dictionary doesn't retain idle locks.
_locks: WeakValueDictionary = WeakValueDictionary()
_rate_windows = defaultdict(deque)


def check_public_rate(tenant_id: str, operation: str, limit: int) -> None:
    now = time.monotonic()
    events = _rate_windows[(tenant_id, operation)]
    while events and events[0] <= now - 60:
        events.popleft()
    if len(events) >= limit:
        raise HTTPException(status_code=429, detail="客服请求过于频繁，请稍后再试")
    events.append(now)



def session_lock(tenant_id: str, session_id: str) -> asyncio.Lock:
    key = (tenant_id, session_id)
    lock = _locks.get(key)
    if lock is None:
        lock = asyncio.Lock()
        _locks[key] = lock
    return lock


class TextModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ShopCreate(TextModel):
    name: str = Field(min_length=1, max_length=100)


class FAQ(TextModel):
    id: Optional[str] = Field(default=None, max_length=100)
    question: str = Field(min_length=1, max_length=250)
    answer: str = Field(min_length=1, max_length=2000)


class FAQUpdate(TextModel):
    faqs: list[FAQ] = Field(max_length=200)


class Publish(TextModel):
    published: bool


class Message(TextModel):
    message: str = Field(min_length=1, max_length=2000)


class Takeover(TextModel):
    enabled: bool


def shop_records():
    service = TenantService()
    return service, service.list_tenants()["tenants"]


def find_shop(shop_id: str):
    service, records = shop_records()
    record = next((item for item in records if item["tenant_id"] == shop_id), None)
    if not record:
        raise HTTPException(status_code=404, detail="店铺不存在")
    merchant = service.get_tenant_config(shop_id).get("merchant")
    if not merchant or not merchant.get("public_id"):
        raise HTTPException(status_code=404, detail="店铺尚未启用客服工作台")
    return service, record, merchant


def shop_view(record: dict, merchant: dict):
    return {
        "id": record["tenant_id"],
        "name": record["name"],
        "public_id": merchant["public_id"],
        "published": bool(merchant.get("published")),
        "faqs": merchant.get("faqs", []),
    }


def public_shop(public_id: str):
    require_configured_admin()
    service, records = shop_records()
    for record in records:
        merchant = service.get_tenant_config(record["tenant_id"]).get("merchant") or {}
        if merchant.get("public_id") == public_id and merchant.get("published") is True:
            return service, record, merchant
    raise HTTPException(status_code=404, detail="客服页面未发布或已关闭")


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def visitor_session(public_id: str, session_id: str, request: Request):
    _, record, merchant = public_shop(public_id)
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token or len(token) > 512:
        raise HTTPException(status_code=401, detail="请创建访客会话")
    memory = MemoryService(record["tenant_id"])
    meta = await memory.get_session_meta(session_id)
    expected = meta.get("visitor_token_hash")
    if (not expected or not hmac.compare_digest(expected, token_hash(token))
            or not memory.visitor_is_open(meta, merchant.get("generation"))):
        raise HTTPException(status_code=401, detail="访客会话无效或已关闭，请开始新会话")
    return record, merchant, memory, meta


async def merchant_session(shop_id: str, session_id: str):
    _, _, merchant = find_shop(shop_id)
    memory = MemoryService(shop_id)
    meta = await memory.get_session_meta(session_id)
    if not meta.get("visitor_token_hash"):
        raise HTTPException(status_code=404, detail="客服会话不存在")
    if not merchant.get("published") or not memory.visitor_is_open(meta, merchant.get("generation")):
        raise HTTPException(status_code=409, detail="访客会话已关闭，不能再接管或回复")
    return memory, meta


async def history_view(memory: MemoryService, session_id: str):
    return [
        {"type": message.message_type.value, "content": message.content,
         "timestamp": message.timestamp.isoformat(),
         "sender": (message.metadata or {}).get("sender", "ai" if message.message_type == MessageType.ASSISTANT else "visitor")}
        for message in await memory.get_chat_history(session_id, limit=200)
    ]


@merchant_router.get("/shops")
async def list_shops():
    service, records = shop_records()
    result = []
    for record in records:
        merchant = service.get_tenant_config(record["tenant_id"]).get("merchant")
        if merchant and merchant.get("public_id"):
            result.append(shop_view(record, merchant))
    return create_response(data=result)


@merchant_router.post("/shops")
async def create_shop(payload: ShopCreate):
    service = TenantService()
    tenant = service.create_tenant(payload.name)
    merchant = {"public_id": secrets.token_urlsafe(24), "published": False, "generation": secrets.token_hex(16),
                "faqs": [], "published_faqs": []}
    service.update_tenant_config(tenant["tenant_id"], {"merchant": merchant})
    return create_response(data=shop_view(tenant, merchant))


@merchant_router.get("/shops/{shop_id}")
async def get_shop(shop_id: str):
    _, record, merchant = find_shop(shop_id)
    return create_response(data=shop_view(record, merchant))


@merchant_router.put("/shops/{shop_id}/faqs")
async def update_faqs(shop_id: str, payload: FAQUpdate):
    service, record, merchant = find_shop(shop_id)
    entries = [{"id": faq.id or uuid4().hex, "question": faq.question, "answer": faq.answer}
               for faq in payload.faqs]
    normalized = [ChatService._matching_faqs(faq["question"], entries) for faq in entries]
    if any(len(matches) != 1 for matches in normalized):
        raise HTTPException(status_code=422, detail="FAQ问题不能重复")
    if len({entry["id"] for entry in entries}) != len(entries):
        raise HTTPException(status_code=422, detail="FAQ编号不能重复")
    updated = service.update_tenant_config(shop_id, {"merchant":{"faqs":entries}})["merchant"]
    return create_response(data=shop_view(record, updated))


@merchant_router.post("/shops/{shop_id}/publish")
async def publish_shop(shop_id: str, payload: Publish):
    service, record, merchant = find_shop(shop_id)
    updates = {"published": payload.published}
    if payload.published:
        if not merchant.get("faqs"):
            raise HTTPException(status_code=422, detail="请至少添加一条FAQ再发布")
        updates["published_faqs"] = merchant["faqs"]
    else:
        updates["generation"] = secrets.token_hex(16)
        updates["published_faqs"] = []
    updated = service.update_tenant_config(shop_id, {"merchant": updates})["merchant"]
    return create_response(data=shop_view(record, updated))


@merchant_router.post("/shops/{shop_id}/preview")
async def preview_shop(shop_id: str, payload: Message):
    _, _, merchant = find_shop(shop_id)
    try:
        reply = await ChatService().preview_merchant(payload.message, shop_id, merchant.get("faqs", []))
    except Exception as exc:
        logger.warning("Merchant preview failed: {}", type(exc).__name__)
        raise HTTPException(status_code=502, detail="模型暂不可用，请检查服务端配置并重试") from exc
    return create_response(data={"message": reply})


@merchant_router.get("/shops/{shop_id}/inbox")
async def inbox(shop_id: str, limit: int = 50, offset: int = 0):
    _, _, merchant = find_shop(shop_id)
    if not (1 <= limit <= 100 and offset >= 0):
        raise HTTPException(status_code=422, detail="分页参数无效")
    memory = MemoryService(shop_id)
    # Only actual public visitors are listed, not previews or legacy admin chats.
    selected = await memory.get_visitor_sessions(limit=limit, offset=offset,
        generation=merchant.get("generation") if merchant.get("published") else None)
    for item in selected:
        item["history"] = await history_view(memory, item["id"])
    return create_response(data=selected)


@merchant_router.post("/shops/{shop_id}/inbox/{session_id}/takeover")
async def takeover(shop_id: str, session_id: str, payload: Takeover):
    async with session_lock(shop_id, session_id):
        memory, _ = await merchant_session(shop_id, session_id)
        await memory.set_manual_mode(session_id, payload.enabled)
    return create_response(data={"manual_mode": payload.enabled})


@merchant_router.post("/shops/{shop_id}/inbox/{session_id}/reply")
async def merchant_reply(shop_id: str, session_id: str, payload: Message):
    async with session_lock(shop_id, session_id):
        memory, meta = await merchant_session(shop_id, session_id)
        if not meta.get("manual_mode"):
            raise HTTPException(status_code=409, detail="请先接管会话再发送人工回复")
        await memory.save_chat_history(ChatHistory(
            id=uuid4().hex, session_id=session_id, message_type=MessageType.ASSISTANT,
            content=payload.message, metadata={"sender":"merchant"}
        ))
    return create_response(data={"message": payload.message})


@public_router.get("/{public_id}")
async def get_public_shop(public_id: str):
    _, record, _ = public_shop(public_id)
    return create_response(data={"name": record["name"]})


@public_router.post("/{public_id}/sessions")
async def create_public_session(public_id: str):
    _, record, merchant = public_shop(public_id)
    check_public_rate(record["tenant_id"], "session", get_settings().public_session_rate_per_minute)
    token = secrets.token_urlsafe(32)
    memory = MemoryService(record["tenant_id"])
    session = await memory.create_session(title="访客咨询")
    await memory.update_session_meta(session["id"], {
        "visitor_token_hash": token_hash(token),
        "visitor_generation": merchant["generation"],
        "visitor_expires_at": (datetime.now(timezone.utc) + timedelta(days=get_settings().public_session_ttl_days)).isoformat()
    })
    return create_response(data={"session_id": session["id"], "token": token})


@public_router.get("/{public_id}/sessions/{session_id}/history")
async def visitor_history(public_id: str, session_id: str, request: Request):
    _, _, memory, meta = await visitor_session(public_id, session_id, request)
    return create_response(data={
        "history": await history_view(memory, session_id),
        "manual_mode": bool(meta.get("manual_mode"))
    })


@public_router.post("/{public_id}/sessions/{session_id}/chat")
async def visitor_chat(public_id: str, session_id: str, payload: Message, request: Request):
    _, record, merchant = public_shop(public_id)
    async with session_lock(record["tenant_id"], session_id):
        record, merchant, _, _ = await visitor_session(public_id, session_id, request)
        check_public_rate(record["tenant_id"], "chat", get_settings().public_chat_rate_per_minute)
        try:
            result = await ChatService().chat_for_merchant(
                ChatRequest(message=payload.message, session_id=session_id),
                record["tenant_id"], merchant.get("published_faqs", [])
            )
        except Exception as exc:
            logger.warning("Visitor chat failed: {}", type(exc).__name__)
            raise HTTPException(status_code=502, detail="客服暂不可用，请重试或联系人工客服") from exc
        # A publish may be revoked while the provider request is running. Do not disclose a reply after revocation.
        await visitor_session(public_id, session_id, request)
    return create_response(data={"message": result.message})


@public_router.post("/{public_id}/sessions/{session_id}/handoff")
async def visitor_handoff(public_id: str, session_id: str, request: Request):
    _, record, _ = public_shop(public_id)
    async with session_lock(record["tenant_id"], session_id):
        _, _, memory, _ = await visitor_session(public_id, session_id, request)
        await memory.update_session_meta(session_id, {
            "manual_mode": True, "updated_at": datetime.now().isoformat()
        })
    return create_response(data={"manual_mode": True})
