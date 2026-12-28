"""Static contract checks for local Docker configuration (no daemon required)."""
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[2]


def backend_environment():
    raw = yaml.safe_load((ROOT / "docker-compose.yml").read_text())["services"]["backend"]["environment"]
    return dict(item.split("=", 1) for item in raw) if isinstance(raw, list) else raw


def test_compose_model_provider_and_credentials_agree_with_settings():
    env = backend_environment()
    assert env["MODEL_PROVIDER"] == "${MODEL_PROVIDER:-qwen}"
    assert "QWEN_API_KEY" in env
    assert "OPENAI_API_KEY" in env


def test_compose_requires_jwt_and_admin_password_without_known_defaults():
    env = backend_environment()
    secret = env["JWT_SECRET"]
    assert "${JWT_SECRET:-" in secret and "${JWT_SECRET_KEY:?" in secret
    assert "your-secret" not in secret and "change-me" not in secret
    assert "${ADMIN_PASSWORD:?" in env["ADMIN_PASSWORD"]
    assert env["AUTO_SHIP_ENABLED"] == "${AUTO_SHIP_ENABLED:-false}"


def test_sample_environment_and_build_context_do_not_ship_secrets():
    sample = (ROOT / "backend/.env.example").read_text()
    assert "MODEL_PROVIDER=qwen" in sample and "QWEN_API_KEY=" in sample
    assert "JWT_SECRET=\n" in sample and "ADMIN_PASSWORD=\n" in sample
    assert "AUTO_SHIP_ENABLED=false" in sample
    excluded = (ROOT / ".dockerignore").read_text().splitlines()
    assert "**/.env" in excluded and "**/.env.*" in excluded


def test_frontend_default_has_both_dev_and_deployed_same_origin_routes():
    import json

    package = json.loads((ROOT / "frontend/package.json").read_text())
    assert package["proxy"] == "http://localhost:8000"
    nginx = (ROOT / "docker/nginx.conf").read_text()
    assert "location /api/" in nginx
    assert "proxy_pass http://backend:8000;" in nginx
