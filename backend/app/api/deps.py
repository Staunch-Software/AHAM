import uuid
from datetime import datetime, timezone

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.models import RefreshToken, User
from app.security.passwords import decode_access_token
from app.security.rbac import has_perm, portal_of
from app.services.scope import filter_out_of_scope

bearer = HTTPBearer(auto_error=False)


async def token_claims(creds: HTTPAuthorizationCredentials | None = Depends(bearer)) -> dict:
    unauth = HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    if creds is None:
        raise unauth
    try:
        claims = decode_access_token(creds.credentials)
        uuid.UUID(claims["sub"])
    except (jwt.PyJWTError, ValueError, KeyError):
        raise unauth
    return claims


async def session_active(session: AsyncSession, sid, user_id: uuid.UUID) -> bool:
    """Is the sign-in session behind an access token still open (not signed out, not expired)?"""
    try:
        sid = uuid.UUID(str(sid))
    except ValueError:
        return False  # tokens from before sessions existed: the apps renew them on the 401
    row = await session.execute(select(RefreshToken.id).where(
        RefreshToken.session_id == sid, RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None),
        RefreshToken.expires_at > datetime.now(timezone.utc)).limit(1))
    return row.first() is not None


async def user_of(session: AsyncSession, claims: dict) -> User | None:
    """The user an access token speaks for, re-checked on every request so that deactivation, a role change or
    signing out takes effect immediately; None when the token may no longer be used."""
    user = await session.get(User, uuid.UUID(claims["sub"]))
    if user is None or user.status != "active" or claims.get("portal") != portal_of(user.role):
        return None
    if not await session_active(session, claims.get("sid"), user.id):
        return None
    return user


async def current_user_any(
    claims: dict = Depends(token_claims), session: AsyncSession = Depends(get_session)
) -> User:
    """The signed-in user, even one who still has to replace a temporary password (for /me, change-password)."""
    user = await user_of(session, claims)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    return user


async def current_user(user: User = Depends(current_user_any)) -> User:
    if user.must_change_password:
        raise HTTPException(status.HTTP_403_FORBIDDEN, {"code": "password_change_required",
                                                        "message": "Set a new password before continuing"})
    return user


def require_perm(*perms: str):
    """The user must hold every listed permission (app.security.rbac.PERMISSIONS)."""

    async def dep(user: User = Depends(current_user)) -> User:
        if not all(has_perm(user.role, p) for p in perms):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Insufficient permissions")
        return user

    return dep


def require_any_perm(*perms: str):
    async def dep(user: User = Depends(current_user)) -> User:
        if not any(has_perm(user.role, p) for p in perms):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Insufficient permissions")
        return user

    return dep


require_admin = require_perm("users.manage")


SCOPE_FILTERS = ("branch_id", "region_id", "cluster_id")


async def scope_guard(request: Request, creds: HTTPAuthorizationCredentials | None = Depends(bearer),
                      session: AsyncSession = Depends(get_session)) -> None:
    """Runs before every API endpoint: a branch, region or cluster filter in the query string must lie inside the
    signed-in user's own scope, else 403. (The data queries are scoped as well; this makes an out-of-scope request
    an explicit refusal instead of an empty answer.) Requests without such a filter, or without a valid token, pass
    through untouched: the endpoint itself answers those."""
    asked: dict[str, uuid.UUID] = {}
    for name in SCOPE_FILTERS:
        raw = request.query_params.get(name)
        if raw:
            try:
                asked[name] = uuid.UUID(raw)
            except ValueError:
                return  # the endpoint's own validation answers 422
    if not asked or creds is None:
        return
    try:
        claims = decode_access_token(creds.credentials)
        uuid.UUID(claims["sub"])
    except (jwt.PyJWTError, ValueError, KeyError):
        return
    user = await user_of(session, claims)
    if user is not None and await filter_out_of_scope(session, user, **asked):
        raise HTTPException(status.HTTP_403_FORBIDDEN, {"code": "out_of_scope",
                                                        "message": "That branch, cluster or region is outside your scope"})
