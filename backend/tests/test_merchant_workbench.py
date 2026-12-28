"""The actual merchant/visitor API flow with file-backed sessions and fake model."""
import json
from fastapi.testclient import TestClient
import pytest

from main import app
from config import get_settings
from services.chat_service import ChatService


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    cfg = get_settings()
    monkeypatch.setattr(cfg, "admin_username", "test-merchant")
    monkeypatch.setattr(cfg, "admin_password", "test-merchant-password-only")
    monkeypatch.setattr(cfg, "jwt_secret", "test-secret-is-not-a-real-secret-012345678901")
    calls = []

    class Model:
        model = "fake-test-only"
        def chat_completion(self, messages, **kwargs):
            calls.append(messages)
            # Selector emits a decision, never customer-facing prose.
            payload = json.loads(messages[-1]["content"])
            query = payload["query"]
            candidates = payload["candidates"]
            if query == "什么时候能发出？":
                return json.dumps({"decision":"match","faq_id": candidates[0]["id"]})
            if query == "什么时候发货以及可以退款吗？":
                return json.dumps({"decision":"ambiguous","faq_id":None})
            return json.dumps({"decision":"no_match","faq_id":None})

    monkeypatch.setattr(ChatService, "_get_model_adapter", lambda *args: Model())
    with TestClient(app) as client:
        result = client.post("/api/admin/login", json={
            "username": "test-merchant", "password": "test-merchant-password-only"
        })
        admin = {"Authorization": "Bearer " + result.json()["data"]["access_token"]}
        yield client, admin, calls


def data(result, expected=200):
    assert result.status_code == expected, result.text
    return result.json()["data"]


def setup_shop(client, admin, name="蓝鲸小店", publish=True):
    shop = data(client.post("/api/merchant/shops", headers=admin, json={"name": name}))
    url = f"/api/merchant/shops/{shop['id']}"
    data(client.put(url + "/faqs", headers=admin, json={"faqs":[
        {"id":"shipping", "question":"多久发货？", "answer":"48小时内发货。"}
    ]}))
    if publish:
        shop = data(client.post(url+"/publish", headers=admin, json={"published":True}))
    return shop, url, "/api/public/shops/" + shop["public_id"]


def create_visitor(client, public):
    session = data(client.post(public+"/sessions"))
    assert "tenant" not in str(session).lower()
    return public + "/sessions/" + session["session_id"], {
        "Authorization":"Bearer "+session["token"]
    }


def test_merchant_can_prepare_preview_and_publish(api):
    client, admin, calls = api
    shop, url, public = setup_shop(client, admin, publish=False)
    assert shop["published"] is False
    assert client.post(public+"/sessions").status_code == 404
    assert data(client.get(url, headers=admin))["faqs"][0]["answer"] == "48小时内发货。"
    assert data(client.post(url+"/preview", headers=admin, json={"message":"多久发货？"}))["message"] == "48小时内发货。"
    assert not calls  # exact merchant-approved reply requires no model
    assert data(client.get(url+"/inbox", headers=admin)) == []
    published = data(client.post(url+"/publish", headers=admin, json={"published":True}))
    assert published["published"] is True
    public_info = data(client.get(public))
    assert public_info == {"name":"蓝鲸小店"}


def test_customer_handoff_and_persisted_merchant_reply(api):
    client, admin, calls = api
    _, url, public = setup_shop(client, admin)
    visit, auth = create_visitor(client, public)
    assert data(client.post(visit+"/chat", headers=auth, json={"message":"多久发货？"}))["message"] == "48小时内发货。"
    missing = data(client.post(visit+"/chat", headers=auth, json={"message":"能否寄到月球"}))
    assert "人工" in missing["message"]
    assert len(calls) == 1  # selector only; it can never generate a business answer
    inbox = data(client.get(url+"/inbox", headers=admin))
    assert len(inbox) == 1 and inbox[0]["manual_mode"] is True
    session_id = inbox[0]["id"]
    data(client.post(url+"/inbox/"+session_id+"/takeover", headers=admin, json={"enabled":True}))
    data(client.post(url+"/inbox/"+session_id+"/reply", headers=admin, json={"message":"暂不支持，谢谢您。"}))
    history = data(client.get(visit+"/history", headers=auth))
    assert history["history"][-1]["content"] == "暂不支持，谢谢您。"
    assert history["history"][-1]["type"] == "assistant"
    assert history["manual_mode"] is True


def test_visitor_tokens_are_bound_and_revoked_on_unpublish(api):
    client, admin, _ = api
    _, url, public = setup_shop(client, admin)
    _, other_url, other_public = setup_shop(client, admin, "另一小店")
    visit, auth = create_visitor(client, public)
    peer, peer_auth = create_visitor(client, public)
    other, _ = create_visitor(client, other_public)
    assert client.get(visit+"/history").status_code in (401,403)
    assert client.get(peer+"/history", headers=auth).status_code in (401,403,404)
    assert client.get(other+"/history", headers=auth).status_code in (401,403,404)
    assert client.post(other_url+"/inbox/"+visit.rsplit("/",1)[1]+"/reply", headers=admin,
                       json={"message":"no"}).status_code == 404
    assert client.post(visit+"/handoff", headers=peer_auth).status_code in (401,403,404)
    data(client.post(url+"/publish", headers=admin, json={"published":False}))
    assert client.get(visit+"/history", headers=auth).status_code == 404
    data(client.post(url+"/publish", headers=admin, json={"published":True}))
    assert client.get(visit+"/history", headers=auth).status_code in (401,403,404)


def test_management_is_not_public_even_with_visitor_token(api):
    client, admin, _ = api
    _, url, public = setup_shop(client, admin)
    _, auth = create_visitor(client, public)
    for path in ("/api/tenants", "/api/models/current", "/api/chat/settings",
                 "/api/chat/sessions", "/api/knowledge/list", "/api/policy", url+"/inbox"):
        assert client.get(path).status_code in (401,403), path
        assert client.get(path, headers=auth).status_code in (401,403), path
    for path, body in (("/api/knowledge/", {"title":"private","content":"private"}),
                       ("/api/policy", {}),
                       ("/api/tenants", {"name":"injected"}),
                       ("/api/chat/", {"message":"unauthorized"})):
        method = client.put if path == "/api/policy" else client.post
        assert method(path, headers=auth,json=body).status_code in (401,403), path


def test_default_insecure_admin_credentials_fail_closed(api, monkeypatch):
    client, _, _ = api
    settings = get_settings()
    monkeypatch.setattr(settings,"admin_username","admin")
    monkeypatch.setattr(settings,"admin_password","admin123")
    monkeypatch.setattr(settings,"jwt_secret","change-me")
    assert client.post("/api/admin/login",json={"username":"admin","password":"admin123"}).status_code in (401,403,503)


def test_legacy_tenant_key_is_not_a_management_login(api):
    client, admin, _ = api
    shop, _, _ = setup_shop(client, admin)
    listing = data(client.get("/api/tenants", headers=admin))
    key = next(x["api_key"] for x in listing["tenants"] if x["tenant_id"] == shop["id"])
    assert client.get("/api/chat/history", headers={"X-Tenant-Key":key},
                      params={"session_id":"forbidden"}).status_code == 401
    assert client.get("/api/knowledge/list", headers={"X-Tenant-Key":key}).status_code == 401
    assert client.put("/api/policy", headers={"X-Tenant-Key":key}, json={}).status_code == 401
    assert client.get("/api/chat/sessions", headers={**admin, "X-Tenant-Key":key}).status_code == 200


def test_draft_edit_does_not_change_live_faq_until_republish(api):
    client, admin, calls = api
    _, url, public = setup_shop(client, admin)
    data(client.put(url+"/faqs", headers=admin, json={"faqs":[
        {"question":"营业时间？", "answer":"上午9点至下午6点。"}
    ]}))
    visit, auth = create_visitor(client, public)
    assert data(client.post(visit+"/chat", headers=auth, json={"message":"多久发货？"}))["message"] == "48小时内发货。"
    data(client.post(url+"/publish", headers=admin, json={"published":True}))
    assert "人工" in data(client.post(visit+"/chat", headers=auth, json={"message":"多久发货？"}))["message"]
    assert len(calls) == 1


def test_public_chat_rejects_spoofed_context_and_requires_takeover(api):
    client, admin, calls = api
    _, url, public = setup_shop(client, admin)
    visit, auth = create_visitor(client, public)
    session_id = visit.rsplit("/",1)[1]
    assert client.post(visit+"/chat", headers=auth, json={
        "message":"多久发货？","context":{"merchant_faqs":[{"answer":"forged"}]}
    }).status_code == 422
    assert client.post(url+"/inbox/"+session_id+"/reply", headers=admin, json={"message":"before takeover"}).status_code == 409
    data(client.post(visit+"/handoff", headers=auth))
    assert data(client.get(visit+"/history", headers=auth))["manual_mode"] is True
    assert "人工" in data(client.post(visit+"/chat", headers=auth, json={"message":"多久发货？"}))["message"]
    assert not calls


def test_public_shop_bounded_request_rate(api, monkeypatch):
    client, admin, calls = api
    monkeypatch.setattr(get_settings(), "public_session_rate_per_minute", 1)
    monkeypatch.setattr(get_settings(), "public_chat_rate_per_minute", 1)
    _, _, public = setup_shop(client, admin)
    visit, auth = create_visitor(client, public)
    assert client.post(public+"/sessions").status_code == 429
    assert data(client.post(visit+"/chat", headers=auth, json={"message":"多久发货？"}))["message"] == "48小时内发货。"
    assert client.post(visit+"/chat", headers=auth, json={"message":"多久发货？"}).status_code == 429
    assert not calls


def test_revoked_session_is_visible_as_closed_but_cannot_receive_replies(api):
    client, admin, _ = api
    _, url, public = setup_shop(client, admin)
    visit, auth = create_visitor(client, public)
    data(client.post(visit+"/handoff", headers=auth))
    session_id = visit.rsplit("/",1)[1]
    data(client.post(url+"/publish", headers=admin, json={"published":False}))
    inbox = data(client.get(url+"/inbox", headers=admin))
    assert inbox[0]["closed"] is True
    assert client.post(url+"/inbox/"+session_id+"/reply", headers=admin,
                       json={"message":"closed"}).status_code == 409
    assert client.post(url+"/inbox/"+session_id+"/takeover", headers=admin,
                       json={"enabled":True}).status_code == 409


def test_paraphrase_in_preview_and_public_returns_only_approved_answer(api):
    client, admin, calls = api
    _, url, public = setup_shop(client, admin)
    preview = data(client.post(url+"/preview", headers=admin, json={"message":"什么时候能发出？"}))
    visit, auth = create_visitor(client, public)
    result = data(client.post(visit+"/chat", headers=auth, json={"message":"什么时候能发出？"}))
    assert preview["message"] == result["message"] == "48小时内发货。"
    assert len(calls) == 2
    assert all("48小时内发货" in call[-1]["content"] for call in calls)
    assert data(client.get(visit+"/history", headers=auth))["manual_mode"] is False


@pytest.mark.parametrize("raw", [
    '{"decision":"match","faq_id":"fabricated"}',
    '{"decision":"match","faq_id":["shipping","b"]}',
    '{"decision":"match","faq_id":"shipping","answer":"made up"}',
    '{"decision":"no_match","decision":"match","faq_id":"shipping"}',
    '{"decision":"ambiguous","faq_id":null}',
    '{"decision":"no_match","faq_id":null}',
    '发货需要48小时',
])
def test_invalid_or_ambiguous_selector_is_handed_off(api, monkeypatch, raw):
    client, admin, _ = api
    _, url, public = setup_shop(client, admin)
    seen = []
    class Model:
        model = "invalid-test-model"
        def chat_completion(self, messages, **kwargs):
            seen.append(messages)
            return raw
    monkeypatch.setattr(ChatService, "_get_model_adapter", lambda *args: Model())
    visit, auth = create_visitor(client, public)
    response = data(client.post(visit+"/chat", headers=auth, json={"message":"什么时候能发出？"}))
    assert "人工" in response["message"]
    assert len(seen) == 1
    history = data(client.get(visit+"/history", headers=auth))
    assert history["history"][-1]["content"] == response["message"]
    assert history["manual_mode"] is True


def test_multi_intent_selector_is_not_an_answer(api):
    client, admin, calls = api
    _, url, public = setup_shop(client, admin)
    visit, auth = create_visitor(client, public)
    response = data(client.post(visit+"/chat", headers=auth, json={"message":"什么时候发货以及可以退款吗？"}))
    assert "人工" in response["message"] and len(calls) == 1
    assert data(client.get(visit+"/history", headers=auth))["manual_mode"] is True


def test_no_model_key_does_not_break_exact_and_nonexact_hands_off(api, monkeypatch):
    client, admin, _ = api
    _, url, public = setup_shop(client, admin)
    def unavailable(*args):
        raise ValueError("no model configuration")
    monkeypatch.setattr(ChatService, "_get_model_adapter", unavailable)
    visit, auth = create_visitor(client, public)
    exact = data(client.post(visit+"/chat", headers=auth, json={"message":"多久发货"}))
    assert exact["message"] == "48小时内发货。"
    assert data(client.get(visit+"/history", headers=auth))["manual_mode"] is False
    nonexact = data(client.post(visit+"/chat", headers=auth, json={"message":"什么时候能发出？"}))
    assert "人工" in nonexact["message"]
    assert data(client.get(visit+"/history", headers=auth))["manual_mode"] is True
    assert "人工" in data(client.post(url+"/preview", headers=admin, json={"message":"什么时候能发出？"}))["message"]


def test_selector_timeout_hands_off_without_retries(api, monkeypatch):
    import time
    client, admin, _ = api
    _, url, public = setup_shop(client, admin)
    invocations = []
    class Slow:
        model = "slow-test-model"
        def chat_completion(self, messages, **kwargs):
            invocations.append(True)
            time.sleep(0.1)
            return '{"decision":"match","faq_id":"shipping"}'
    monkeypatch.setattr(ChatService, "_get_model_adapter", lambda *args: Slow())
    monkeypatch.setattr(get_settings(), "merchant_faq_timeout_seconds", 0.01)
    visit, auth = create_visitor(client, public)
    response = data(client.post(visit+"/chat", headers=auth, json={"message":"什么时候能发出？"}))
    assert "人工" in response["message"]
    assert len(invocations) == 1
    assert data(client.get(visit+"/history", headers=auth))["manual_mode"] is True


def test_semantic_preview_reads_draft_while_public_reads_published_snapshot(api):
    client, admin, calls = api
    _, url, public = setup_shop(client, admin)
    data(client.put(url+"/faqs", headers=admin, json={"faqs":[
        {"id":"shipping","question":"多久发货？", "answer":"24小时内发货。"}
    ]}))
    visit, auth = create_visitor(client, public)
    preview = data(client.post(url+"/preview", headers=admin, json={"message":"什么时候能发出？"}))
    live = data(client.post(visit+"/chat", headers=auth, json={"message":"什么时候能发出？"}))
    assert preview["message"] == "24小时内发货。"
    assert live["message"] == "48小时内发货。"
    data(client.post(url+"/publish", headers=admin, json={"published":True}))
    live = data(client.post(visit+"/chat", headers=auth, json={"message":"什么时候能发出？"}))
    assert live["message"] == "24小时内发货。"
    assert len(calls) == 3


def test_candidate_inputs_are_bounded_and_unoffered_existing_ids_are_rejected(api, monkeypatch):
    client, admin, _ = api
    _, url, public = setup_shop(client, admin)
    all_faqs = [
        {"id":f"faq-{i}", "question":f"测试问题{i}", "answer":"完整答案" + "甲"*1995}
        for i in range(30)
    ]
    data(client.put(url+"/faqs", headers=admin, json={"faqs":all_faqs}))
    data(client.post(url+"/publish", headers=admin, json={"published":True}))
    observed = []
    class Model:
        model = "bounded-test-model"
        def chat_completion(self, messages, **kwargs):
            candidates = json.loads(messages[-1]["content"])["candidates"]
            observed.append(candidates)
            offered = {candidate["id"] for candidate in candidates}
            omitted = next(faq["id"] for faq in all_faqs if faq["id"] not in offered)
            return json.dumps({"decision":"match","faq_id":omitted})
    monkeypatch.setattr(ChatService, "_get_model_adapter", lambda *args: Model())
    visit, auth = create_visitor(client, public)
    result = data(client.post(visit+"/chat", headers=auth, json={"message":"另一个问法"}))
    assert "人工" in result["message"]
    assert len(observed) == 1
    assert 1 <= len(observed[0]) <= 24
    assert sum(len(json.dumps(item, ensure_ascii=False)) for item in observed[0]) <= 24000
    assert all(item["answer"] == next(faq["answer"] for faq in all_faqs if faq["id"] == item["id"]) for item in observed[0])
