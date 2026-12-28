"""Regression coverage for the actual file-backed conversation store and prompts."""

from copy import deepcopy
from datetime import datetime
from uuid import uuid4

import pytest

from models.chat_models import ChatHistory, ChatRequest, MessageType
from services import chat_service as chat_module
from services.memory_service import MemoryService


def message(session, role, content):
    return ChatHistory(
        id=uuid4().hex,
        session_id=session,
        message_type=role,
        content=content,
        timestamp=datetime.now(),
    )


def turn_contents(history):
    return [(item.message_type.value, item.content) for item in history]


@pytest.mark.asyncio
async def test_history_preserves_other_instances_and_refreshes_stale_reads(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    first = MemoryService()
    second = MemoryService()
    session = "shared-session"

    await first.save_chat_history(message(session, MessageType.USER, "first"))
    assert turn_contents(await first.get_chat_history(session)) == [("user", "first")]

    await second.save_chat_history(message(session, MessageType.ASSISTANT, "reply"))
    assert turn_contents(await first.get_chat_history(session)) == [
        ("user", "first"), ("assistant", "reply")
    ]

    await first.save_chat_history(message(session, MessageType.USER, "follow-up"))
    fresh = MemoryService()
    assert turn_contents(await fresh.get_chat_history(session)) == [
        ("user", "first"), ("assistant", "reply"), ("user", "follow-up")
    ]
    assert (await fresh.get_session_meta(session))["message_count"] == 3


@pytest.mark.asyncio
async def test_stale_writer_appends_latest_disk_history(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    first = MemoryService()
    second = MemoryService()
    session = "shared-session"

    await first.save_chat_history(message(session, MessageType.USER, "first"))
    await second.get_chat_history(session)
    await first.save_chat_history(message(session, MessageType.ASSISTANT, "reply"))
    await second.save_chat_history(message(session, MessageType.USER, "follow-up"))

    assert turn_contents(await MemoryService().get_chat_history(session)) == [
        ("user", "first"), ("assistant", "reply"), ("user", "follow-up")
    ]


class RecordingAdapter:
    model = "test-adapter"

    def __init__(self):
        self.prompts = []

    def chat_completion(self, messages, **kwargs):
        self.prompts.append(deepcopy(messages))
        return "reply" + str(len(self.prompts))


class NoNetworkKnowledge:
    def __init__(self, tenant_id=None):
        pass

    async def search_knowledge(self, **kwargs):
        return []


@pytest.fixture
def chat_and_adapter(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    adapter = RecordingAdapter()
    monkeypatch.setattr(chat_module, "KnowledgeService", NoNetworkKnowledge)
    monkeypatch.setattr(
        chat_module.ChatService, "_init_model_adapter",
        lambda service: setattr(service, "model_adapter", adapter),
    )
    monkeypatch.setattr(
        chat_module.ChatService, "_get_model_adapter", lambda service, tenant_id=None: adapter
    )
    return chat_module.ChatService(), adapter


async def send(service, streaming, session, content, tenant=None):
    request = ChatRequest(message=content, session_id=session)
    if streaming:
        events = [event async for event in service.chat_stream(request, tenant_id=tenant)]
        assert events[-1]["type"] == "done", events
        return events[-1]["full_content"]
    return (await service.chat(request, tenant_id=tenant)).message


@pytest.mark.asyncio
@pytest.mark.parametrize("streaming", [False, True])
async def test_current_user_message_is_sent_exactly_once(chat_and_adapter, streaming):
    service, adapter = chat_and_adapter
    await send(service, streaming, "session", "hello")
    assert adapter.prompts[0][1:] == [{"role": "user", "content": "hello"}]


@pytest.mark.asyncio
@pytest.mark.parametrize("streaming", [False, True])
async def test_two_turns_persist_and_keep_prompt_order(chat_and_adapter, streaming):
    service, adapter = chat_and_adapter
    session, tenant = "same-session", "tenant-a"
    await send(service, streaming, session, "hello", tenant)
    await send(service, streaming, session, "hello", tenant)

    # Repeating the same question in a different turn must not be deduplicated.
    expected = [
        {"role": "user", "content": "hello"},
        {"role": "assistant", "content": "reply1"},
        {"role": "user", "content": "hello"},
    ]
    assert adapter.prompts[1][1:] == expected
    history = await MemoryService(tenant).get_chat_history(session)
    assert turn_contents(history) == [
        ("user", "hello"), ("assistant", "reply1"),
        ("user", "hello"), ("assistant", "reply2")
    ]
    assert (await MemoryService(tenant).get_session_meta(session))["message_count"] == 4

    for unrelated_tenant in (None, "tenant-b"):
        assert await MemoryService(unrelated_tenant).get_chat_history(session) == []
    assert await MemoryService(tenant).get_chat_history("different-session") == []


@pytest.mark.asyncio
@pytest.mark.parametrize("streaming", [False, True])
async def test_manual_takeover_preserves_prior_messages_and_does_not_call_model(chat_and_adapter, streaming):
    service, adapter = chat_and_adapter
    session, tenant = "takeover-session", "tenant-a"
    await send(service, streaming, session, "first question", tenant)
    await MemoryService(tenant).set_manual_mode(session, True)
    response = await send(service, streaming, session, "follow-up for human", tenant)

    assert len(adapter.prompts) == 1
    history = await MemoryService(tenant).get_chat_history(session)
    assert turn_contents(history) == [
        ("user", "first question"), ("assistant", "reply1"),
        ("user", "follow-up for human"), ("assistant", response)
    ]
    meta = await MemoryService(tenant).get_session_meta(session)
    assert meta["manual_mode"] is True
    assert meta["message_count"] == 4

def test_http_chat_and_stream_share_reloadable_history(chat_and_adapter):
    import json
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    import routes

    _, adapter = chat_and_adapter
    app = FastAPI()
    app.include_router(routes.chat_router)
    app.dependency_overrides[routes.get_tenant_id] = lambda: None
    # Use a fresh real service instance on every request, as the app does.
    app.dependency_overrides[routes.get_chat_service] = chat_module.ChatService
    app.dependency_overrides[routes.get_tenant_id] = lambda: "tenant-http"

    with TestClient(app) as client:
        session = "http-session"
        first = client.post("/api/chat/", json={"session_id": session, "message": "first"})
        assert first.status_code == 200
        assert first.json()["data"]["message"] == "reply1"

        response = client.post("/api/chat/stream", json={"session_id": session, "message": "follow-up"})
        assert response.status_code == 200
        lines = [line[6:] for line in response.text.splitlines() if line.startswith("data: ")]
        assert lines[-1] == "[DONE]"
        events = [json.loads(line) for line in lines[:-1]]
        assert events[-1]["type"] == "done"
        assert events[-1]["full_content"] == "reply2"

        result = client.get("/api/chat/history", params={"session_id": session})
        assert result.status_code == 200
        messages = result.json()["data"]
        assert [(item["message_type"], item["content"]) for item in messages] == [
            ("user", "first"), ("assistant", "reply1"),
            ("user", "follow-up"), ("assistant", "reply2")
        ]

    assert adapter.prompts[1][1:] == [
        {"role": "user", "content": "first"},
        {"role": "assistant", "content": "reply1"},
        {"role": "user", "content": "follow-up"}
    ]
