"""
Feature Flags for Execution Safety

This module controls which execution paths are enabled.
Used for gradual rollout and emergency kill switches.
"""

import os
from enum import Enum
from typing import Any, Dict
from backend_app.core.safety_config import (get_vyomquant_mode,
                                            production_router_enabled)


class ExecutionContext(Enum):
    """Execution context for tracking."""
    API_ORDERS = "api_orders"
    DAG = "dag"
    EVENT_LOOP = "event_loop"
    PRODUCTION_ROUTER = "production_router"


class ExecutionFlags:
    """
    Feature flags for execution safety.
    
    CRITICAL: These flags control which execution paths are active.
    Only enable after safety verification.
    
    Current Status (Phase 1 - Hard Stop):
    - DAG_TRADING_ENABLED: False (unsafe, pending idempotency fixes)
    - EVENT_LOOP_TRADING_ENABLED: False (unsafe, pending handler validation)
    - PRODUCTION_ROUTER_ENABLED: off unless PRODUCTION_ROUTER_ENABLED=true is set
      explicitly; omission leaves it off in every environment (ENV-04)
    - API_ORDERS_ENABLED: True (verified safe with idempotency)

    ENV-04. This docstring used to say ``PRODUCTION_ROUTER_ENABLED: False (unverified
    safety)`` while the line below defaulted it to ``"True"`` — the docstring and the code
    one line apart disagreeing about whether an execution surface is mounted. The code now
    matches, and both this class and ``safety_config.ExecutionFlags`` read the one
    definition in ``safety_config.production_router_enabled()`` instead of each carrying a
    copy of the same ``os.getenv`` line.
    """
    
    # ---------------------------------------------------------
    # SAFETY LOCKS - Phase 1 Refactor (Now Environment Driven)
    # ---------------------------------------------------------
    #: ENV-04: read from the single authoritative definition, fail closed. See
    #: safety_config.production_router_enabled().
    PRODUCTION_ROUTER_ENABLED: bool = production_router_enabled()
    TEST_MODE_ENABLED: bool = True
    #: BEFORE YOU SET VYOMQUANT_MODE=live, READ THIS. THE RISK CONTROLS ARE PAPER-ONLY.
    #:
    #: Max-drawdown, consecutive-loss and capital-utilization are implemented, tested and
    #: working — for PAPER accounts. For a LIVE account they do not fire, and the drawdown
    #: one FAILS OPEN rather than failing closed:
    #:
    #:   * ``master_executor.py`` gates the real drawdown figure behind ``if
    #:     self.paper_trading``. A LIVE bot falls through to telemetry's figure, which is
    #:     effectively ``0.0``, so ``REJECT_DRAWDOWN`` never triggers no matter how far the
    #:     account has fallen. That file says so in its own comment at the call site.
    #:   * The reason is data, not wiring: there is NO persisted equity-history table for a
    #:     live account anywhere in this codebase. ``paper_equity_snapshots`` is the only
    #:     durable equity series that exists. Drawdown cannot be computed from nothing.
    #:   * Consecutive-loss and capital-utilization are not wired for live accounts at all,
    #:     for the same reason: no persisted live trade-history or position table exists.
    #:
    #: Building that write path — what writes it, at what cadence, from which balance read —
    #: is NEW INFRASTRUCTURE, not a flag flip and not a wiring fix. It is tracked as RISK-04
    #: and RISK-05 in ``docs/launch_readiness/REMEDIATION_LEDGER.json``, both
    #: ``production_verified: false``.
    #:
    #: Flipping this flag without that work ships a trading platform whose advertised
    #: drawdown stop silently does nothing. ``components/landing/TrustSection.jsx`` tells
    #: visitors that "account drawdown stops ... are evaluated in the execution path, not
    #: reported after the fact" — true today because every order is paper or sandbox, and
    #: false the moment this is ``live``.
    LIVE_TRADING_ENABLED: bool = get_vyomquant_mode("") == "live"
    
    # Execution path controls
    DAG_TRADING_ENABLED: bool = os.getenv("DAG_TRADING_ENABLED", "False").lower() == "true" or get_vyomquant_mode("") == "paper"
    EVENT_LOOP_TRADING_ENABLED: bool = os.getenv("EVENT_LOOP_TRADING_ENABLED", "False").lower() == "true" or get_vyomquant_mode("") == "paper"
    API_ORDERS_ENABLED: bool = True
    
    @classmethod
    def is_enabled(cls, context: ExecutionContext) -> bool:
        """Check if execution context is enabled."""
        flag_map = {
            ExecutionContext.API_ORDERS: cls.API_ORDERS_ENABLED,
            ExecutionContext.DAG: cls.DAG_TRADING_ENABLED,
            ExecutionContext.EVENT_LOOP: cls.EVENT_LOOP_TRADING_ENABLED,
            ExecutionContext.PRODUCTION_ROUTER: cls.PRODUCTION_ROUTER_ENABLED,
        }
        return flag_map.get(context, False)
    
    @classmethod
    def get_status(cls) -> Dict[str, Any]:
        """Get current flag status for monitoring."""
        return {
            "dag_trading_enabled": cls.DAG_TRADING_ENABLED,
            "event_loop_trading_enabled": cls.EVENT_LOOP_TRADING_ENABLED,
            "production_router_enabled": cls.PRODUCTION_ROUTER_ENABLED,
            "api_orders_enabled": cls.API_ORDERS_ENABLED,
            "safe_paths_active": cls.API_ORDERS_ENABLED,
            "unsafe_paths_blocked": not any([
                cls.DAG_TRADING_ENABLED,
                cls.EVENT_LOOP_TRADING_ENABLED,
                cls.PRODUCTION_ROUTER_ENABLED
            ])
        }


class UnsafeExecutionError(Exception):
    """Raised when execution is attempted on disabled path."""
    
    def __init__(self, context: ExecutionContext, message: str = None):
        self.context = context
        self.message = message or f"Execution via {context.value} is disabled"
        super().__init__(self.message)
