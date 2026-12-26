"""Rule-version lookup and the reconciliation entry points."""

from __future__ import annotations

from collections.abc import Mapping
from types import MappingProxyType

from apps.compliance.rules.acd_v1 import (
    ACD_V1,
    ACD_V1_RULE_SET,
    ACD_V1_RULES,
    RULES_VERSION,
)
from apps.compliance.rules.base import (
    ComplianceRule,
    CrossFieldRule,
    DocumentBundle,
    FieldRule,
    ReconciliationReport,
    RuleSet,
    evaluate,
    evaluate_cross_field_rules,
)

CURRENT_VERSION = RULES_VERSION

_RULE_VERSIONS: dict[str, tuple[ComplianceRule, ...]] = {
    CURRENT_VERSION: ACD_V1_RULES,
}

_CROSS_FIELD_RULE_VERSIONS: dict[str, tuple[FieldRule, ...]] = {
    CURRENT_VERSION: ACD_V1_RULE_SET.rules,
}

_RULESETS: Mapping[str, RuleSet] = MappingProxyType(
    {
        RULES_VERSION: ACD_V1,
    }
)


def known_versions() -> tuple[str, ...]:
    return tuple(sorted(set(_RULE_VERSIONS) | set(_RULESETS)))


def list_versions() -> tuple[str, ...]:
    """Return the published rule-set versions."""
    return known_versions()


def get_rules(version: str = CURRENT_VERSION):
    """Compatibility alias for get_ruleset."""
    return get_ruleset(version)


def get_ruleset(version: str) -> RuleSet:
    """Return an immutable published RuleSet for a version."""
    try:
        return _RULESETS[version]
    except KeyError as exc:
        raise ValueError(f"Unknown rules version: {version}") from exc


def current_version() -> str:
    return CURRENT_VERSION


def rules_for(version: str) -> tuple[ComplianceRule, ...]:
    try:
        return _RULE_VERSIONS[version]
    except KeyError as exc:
        raise ValueError(
            f"unknown rule version {version!r}; known versions: " + ", ".join(known_versions())
        ) from exc


def cross_field_rules_for(version: str) -> list[CrossFieldRule]:
    try:
        return [rule.to_cross_field_rule() for rule in _CROSS_FIELD_RULE_VERSIONS[version]]
    except KeyError as exc:
        raise ValueError(
            f"unknown rule version {version!r}; known versions: " + ", ".join(known_versions())
        ) from exc


def reconcile(bundle: DocumentBundle, version: str = CURRENT_VERSION) -> ReconciliationReport:
    """Run one rule-set version over the schema bundle."""
    return evaluate(rules_for(version), bundle)


def reconcile_document_dicts(
    document_set: dict[str, dict[str, str]], version: str = CURRENT_VERSION
) -> ReconciliationReport:
    """Run one version's declarative cross-field rules over extraction dicts."""
    return evaluate_cross_field_rules(document_set, cross_field_rules_for(version))
