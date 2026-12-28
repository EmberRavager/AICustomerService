"""Administrator authentication. Public visitor credentials are separate."""
import hmac
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from jose import jwt, JWTError

from config import get_settings

security = HTTPBearer(auto_error=False)


def require_configured_admin() -> None:
    settings = get_settings()
    if (not settings.admin_password or settings.admin_password in {"admin123", "admin", "password"}
            or len(settings.jwt_secret) < 32):
        raise HTTPException(status_code=503, detail="请先配置独立管理员密码和至少32字符的 JWT_SECRET")


def authenticate_admin(username: str, password: str) -> bool:
    require_configured_admin()
    settings = get_settings()
    return (hmac.compare_digest(username.encode(), settings.admin_username.encode()) and
            hmac.compare_digest(password.encode(), settings.admin_password.encode()))


def create_access_token(username: str) -> str:
    require_configured_admin()
    settings = get_settings()
    expire = datetime.now(timezone.utc) + timedelta(minutes=settings.jwt_expire_minutes)
    payload = {"sub": username, "exp": expire, "scope": "admin"}
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def verify_token(token: str) -> Optional[str]:
    require_configured_admin()
    settings = get_settings()
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
        if payload.get("scope") == "admin" and payload.get("sub") == settings.admin_username:
            return payload["sub"]
    except JWTError:
        pass
    return None


def require_admin(credentials: Optional[HTTPAuthorizationCredentials] = Depends(security)) -> str:
    if not credentials:
        raise HTTPException(status_code=401, detail="请先登录管理员账号")
    username = verify_token(credentials.credentials)
    if not username:
        raise HTTPException(status_code=401, detail="无效或过期的管理员令牌")
    return username


def require_admin_request(request: Request) -> str:
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(status_code=401, detail="请先登录管理员账号")
    username = verify_token(token)
    if not username:
        raise HTTPException(status_code=401, detail="无效或过期的管理员令牌")
    return username
