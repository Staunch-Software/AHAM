"""IRR settings: product mapping (product name -> HL / NHL), reasonableness bands, financial-year start, decimals,
and which transactions of the Disbursement Register count as disbursements.

Defaults are the answers we assumed while the client's questions are open (docs/irr-module.md, "Assumptions to
confirm with Aham").
"""
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.services.tabular import norm_header

ProductClass = Literal["HL", "NHL"]
TenureUnit = Literal["months", "years"]
# Seeded mapping; the MIS adds every other product name of the register ("Scheme GROUP Name") under IRR settings. A
# product cell that already says HL or NHL needs no mapping.
DEFAULT_PRODUCT_MAP: dict[str, ProductClass] = {"Home Loan": "HL", "LAP": "NHL", "Loan Against Property": "NHL"}
# How Aham's register (16 Nov 2026) spells branches that the branch master names differently: register name -> branch
# name or code in Organization.
DEFAULT_BRANCH_ALIASES: dict[str, str] = {
    "Anakapalle": "Anakapalli", "Rajamundry": "Rajahmundry", "Vizag": "Visakhapatnam",
    "Tiruvannamalai": "Thiruvannamalai", "Bangalore": "Bengaluru", "Chikkaballapur": "Chikkaballapura",
    "Hoskote": "Hosakote", "Mysore": "Mysuru", "Tumkur": "Tumakuru",
}

# The "Txn DESC" values of Aham's Disbursement Register that are real disbursements. Its other rows (Insurance
# Disbursement, CGST, SGST, FEES AND CHARGES - ADJUST, ...) are skipped at upload.
DEFAULT_COUNTED_TXNS: list[str] = ["DISBURSEMENT TXN", "EFT DISBURSEMENT"]
# A "Txn DESC" containing one of these (any case) is a reversal: it excludes the disbursement it reverses
REVERSAL_WORDS = ("revers", "cancel")


def txn_key(name: str) -> str:
    """How a transaction type is matched: case does not matter and runs of spaces count as one."""
    return " ".join(str(name).split()).casefold()


def is_reversal(desc: str) -> bool:
    return any(w in desc.casefold() for w in REVERSAL_WORDS)


def product_key(name: str) -> str:
    """How a product name is matched: case, spaces and punctuation do not matter ("Home-Loan" = "home loan")."""
    return norm_header(name)[:100]


class Band(BaseModel):
    """Expected range of the weighted average IRR (%). Outside it the report shows a warning; it never blocks."""

    model_config = ConfigDict(extra="forbid")
    min: float = Field(ge=0, le=100)
    max: float = Field(ge=0, le=100)

    @model_validator(mode="after")
    def _order(self):
        if self.min >= self.max:
            raise ValueError("The lowest rate of a band must be below its highest rate")
        return self


class IrrConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    product_map: dict[str, ProductClass] = Field(default_factory=lambda: dict(DEFAULT_PRODUCT_MAP))
    bands: dict[ProductClass, Band | None] = Field(default_factory=dict)
    fy_start_month: int = Field(4, ge=1, le=12)  # 4 = the financial year starts on 1 April
    decimals: int = Field(2, ge=0, le=4)  # shown on screen and in exports
    # How a tenure column whose heading does not say the unit is read. The Disbursement Register's "Loan Period" says
    # months, so this never applies to it. Tenures are stored in months either way.
    tenure_unit: TenureUnit = "years"
    # Register branch name -> branch name or code in Organization, for spellings that differ from the branch master
    branch_aliases: dict[str, str] = Field(default_factory=lambda: dict(DEFAULT_BRANCH_ALIASES))
    # "Txn DESC" values that count as disbursements; any other row of the register is skipped (reversals aside)
    counted_txns: list[Annotated[str, Field(max_length=100)]] = Field(
        default_factory=lambda: list(DEFAULT_COUNTED_TXNS), max_length=50)

    @model_validator(mode="after")
    def _check(self):
        txns: list[str] = []
        seen_txn: dict[str, str] = {}
        for name in self.counted_txns:
            name = " ".join(name.split())
            if not name:
                raise ValueError("A transaction type in the list of transactions counted as disbursements is empty")
            if txn_key(name) in seen_txn:
                raise ValueError(f"'{name}' and '{seen_txn[txn_key(name)]}' are the same transaction type; keep one")
            if is_reversal(name):
                raise ValueError(f"'{name}' is a reversal (it says reversal or cancel), so it cannot count as a "
                                 "disbursement")
            seen_txn[txn_key(name)] = name
            txns.append(name)
        if not txns:
            raise ValueError("List at least one transaction type that counts as a disbursement, for example "
                             "DISBURSEMENT TXN")
        self.counted_txns = txns
        aliases: dict[str, str] = {}
        seen_alias: dict[str, str] = {}
        for name, target in self.branch_aliases.items():
            name, target = " ".join(name.split()), " ".join(str(target).split())
            key = norm_header(name)
            if not key or not target:
                raise ValueError("A branch name in the register list is empty, or has no branch chosen")
            if key in seen_alias:
                raise ValueError(f"'{name}' and '{seen_alias[key]}' are the same branch name; keep one")
            seen_alias[key] = name
            aliases[name] = target
        self.branch_aliases = aliases
        clean: dict[str, ProductClass] = {}
        seen: dict[str, str] = {}
        for name, cls in self.product_map.items():
            name = " ".join(name.split())
            key = product_key(name)
            if not key:
                raise ValueError("A product name in the mapping is empty")
            if key in seen:
                raise ValueError(f"'{name}' and '{seen[key]}' are the same product name; keep one")
            seen[key] = name
            clean[name] = cls
        self.product_map = clean
        self.bands = {k: v for k, v in self.bands.items() if v is not None}
        return self

    def class_by_key(self) -> dict[str, ProductClass]:
        return {product_key(n): c for n, c in self.product_map.items()}

    def counted_keys(self) -> frozenset[str]:
        return frozenset(txn_key(t) for t in self.counted_txns)

    def band(self, product_class: str) -> tuple[Decimal, Decimal] | None:
        b = self.bands.get(product_class)  # type: ignore[call-overload]
        return (Decimal(str(b.min)), Decimal(str(b.max))) if b else None
