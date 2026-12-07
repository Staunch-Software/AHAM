"""Which branches, people and entries a signed-in user may see (the RBAC data scope)."""
import uuid

from sqlalchemy import and_, false, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.models import Branch, CallAllocation, CallAttempt, SankalpEntry, User, UserBranchAssignment
from app.security.rbac import ROLES


async def visible_branch_ids(s: AsyncSession, user: User) -> set[uuid.UUID] | None:
    """None means every branch of the company."""
    scope = ROLES[user.role].scope
    if scope == "company":
        return None
    if scope in ("own", "branch"):
        extra = (await s.execute(select(UserBranchAssignment.branch_id)
                                 .where(UserBranchAssignment.user_id == user.id))).scalars().all()
        return {b for b in [user.branch_id, *extra] if b}
    if scope == "cluster":
        cond = Branch.cluster_id == user.cluster_id if user.cluster_id else false()
    elif scope == "region":
        cond = Branch.region_id == user.region_id if user.region_id else false()
    else:  # allocated (callers): branch lists are not theirs to browse
        return set()
    rows = await s.execute(select(Branch.id).where(Branch.company_id == user.company_id, cond))
    return set(rows.scalars().all())


async def entry_scope(s: AsyncSession, user: User) -> ColumnElement[bool]:
    """SQL condition limiting SankalpEntry rows to what the user may see."""
    base = SankalpEntry.company_id == user.company_id
    scope = ROLES[user.role].scope
    if scope == "own":
        return and_(base, SankalpEntry.so_user_id == user.id)
    if scope == "allocated":
        mine = select(CallAllocation.entry_id).where(CallAllocation.caller_id == user.id)
        mine_attempts = select(CallAttempt.entry_id).where(CallAttempt.caller_id == user.id)
        return and_(base, or_(SankalpEntry.first_caller_id == user.id, SankalpEntry.id.in_(mine), SankalpEntry.id.in_(mine_attempts)))
    branches = await visible_branch_ids(s, user)
    if branches is None:
        return base
    # the SO's branch, or the branch that works the lead (7.4 handling branch)
    return and_(base, or_(SankalpEntry.branch_id.in_(branches), SankalpEntry.work_branch_id.in_(branches)))         if branches else false()


async def user_scope(s: AsyncSession, user: User) -> ColumnElement[bool]:
    """People a manager may see in team lists: users placed in a branch they can see."""
    base = User.company_id == user.company_id
    branches = await visible_branch_ids(s, user)
    if branches is None:
        return base
    return and_(base, User.branch_id.in_(branches)) if branches else false()


async def filter_out_of_scope(s: AsyncSession, user: User, branch_id: uuid.UUID | None = None,
                              region_id: uuid.UUID | None = None, cluster_id: uuid.UUID | None = None) -> bool:
    """True when a branch / region / cluster filter asks for something outside the user's scope. Company-wide roles
    may filter on anything of their company (other companies' ids simply match nothing); callers' data is limited by
    their allocations, not by branches. Everyone else: the branch must be one they can see, and the region or
    cluster must hold at least one branch they can see."""
    if ROLES[user.role].scope in ("company", "allocated"):
        return False
    visible = await visible_branch_ids(s, user) or set()
    if branch_id and branch_id not in visible:
        return True
    for column, value in ((Branch.region_id, region_id), (Branch.cluster_id, cluster_id)):
        if value and not visible:
            return True
        if value and (await s.execute(select(Branch.id).where(Branch.id.in_(visible), column == value).limit(1))).first() is None:
            return True
    return False


async def caller_branch_ids(s: AsyncSession, user: User) -> set[uuid.UUID]:
    """The branches of the entries a caller may see (their allocations and calls): the only branch names they need."""
    rows = await s.execute(select(SankalpEntry.branch_id, SankalpEntry.work_branch_id)
                           .where(await entry_scope(s, user)).distinct())
    return {b for pair in rows.all() for b in pair if b}
