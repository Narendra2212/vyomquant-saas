"""BILL-TRIAL-01 edits: ``routers/billing.py``.

Eleven edits, in the order a payment travels:

  1-2  imports
  3    the trial helpers (eligibility, the authorisation lookup, the entitlement writer,
       the invoice writer, state translation, money formatting)
  4    the checkout branch that registers the mandate
  5    `is_trial: False` on the one-time response, so a client reads one field
  6    the subscription signature verifier
  7    the six-event recurring webhook branch
  8-9  cancel: provider-first ordering, restored because the gateway now recurs
  10   resume: refuses for a mandate that cannot be reinstated
  11   entitlements: the trial state, and the eligibility endpoint

The helpers deliberately end at ``_apply_billing_entitlement`` rather than writing
``profiles.subscription_tier`` themselves, so that function remains the single writer of a
plan and there is still exactly one place a tier can change.
"""

ROUTER = "backend_app/routers/billing.py"

# ──────────────────────────────────────────────────────────────────────────────────────────
# 3. The helpers
# ──────────────────────────────────────────────────────────────────────────────────────────

_HELPERS = '''

# ══════════════════════════════════════════════════════════════════════════════════════
# THE TRIAL AND THE RECURRING MANDATE (BILL-TRIAL-01)
# ══════════════════════════════════════════════════════════════════════════════════════
#
# The one-time ORDER path above and the SUBSCRIPTION path below both end at
# `_apply_billing_entitlement`, which stays the single writer of `profiles.subscription_tier`.
# What differs is who owns the PERIOD:
#
#   one-time order  ->  this platform owns it: `profiles.next_billing_date`, swept hourly by
#                       `core.plan_expiry`.
#   subscription    ->  the GATEWAY owns it: Razorpay holds the schedule and emits
#                       `subscription.charged` each cycle. `profiles.next_billing_date` is
#                       still written, as a DISCLOSURE of when the next debit falls due, but it
#                       is not what lapses the plan -- `core.plan_expiry` and
#                       `subscription_dependencies._one_time_period_has_lapsed` both skip rows
#                       carrying a `gateway_subscription_id`, because a subscription whose
#                       webhook is a few hours late must not be downgraded out from under a
#                       customer whose card was charged on time.
#
# This is why `gateway_subscription_id` is denormalised onto `profiles` rather than being read
# from `billing_subscriptions`: the decision above is made on EVERY gated request, and it has to
# be answerable from the single profile row that read already fetches.


#: Trial refusal codes. Stable strings -- the frontend branches on these to choose between
#: "Start your 10-day trial" and the plain upgrade CTA, so they are part of the API contract.
TRIAL_INELIGIBLE_ALREADY_USED = "TRIAL_ALREADY_USED"
TRIAL_INELIGIBLE_SUBSCRIPTION_LIVE = "SUBSCRIPTION_ALREADY_ACTIVE"
TRIAL_INELIGIBLE_PLAN = "PLAN_NOT_TRIAL_ELIGIBLE"
TRIAL_INELIGIBLE_UNREADABLE = "TRIAL_ELIGIBILITY_UNREADABLE"


async def _trial_eligibility(sb: Any, user_id: str) -> Dict[str, Any]:
    """Whether this account may take a trial, and if not, WHY in a code a client can branch on.

    FAILS CLOSED, AND THE REASON IS NOT SYMMETRIC WITH THE REST OF THE ENTITLEMENT LAYER.
    ``get_plan_context`` fails closed because defaulting to Free would strip a paying customer.
    Here the unreadable case denies a TRIAL, which costs the customer nothing they had: they can
    still buy the plan outright through the one-time path, which is the fallback
    ``create_checkout_session`` takes. Granting a trial on an unreadable eligibility is the
    expensive direction -- it is how one account registers a second mandate, or takes a second
    discounted trial, neither of which is reversible once the gateway has the instruction.

    This is a PRE-CHECK, not the guarantee. Two concurrent checkouts both read "eligible" and
    both proceed; ``uq_billing_subscriptions_one_trial_per_user`` and
    ``uq_billing_subscriptions_one_live_per_user`` (migration 083) are what actually stop the
    second one, inside the database, before the gateway is called. See
    ``razorpay_subscriptions.create_trial_subscription``, which treats an insert failure there as
    exactly that rule firing.
    """
    try:
        query = (
            sb.table("profiles")
            .select("trial_consumed,gateway_subscription_id,subscription_tier,subscription_status")
            .eq("id", user_id)
            .limit(1)
            .execute()
        )
        resp = await query if inspect.isawaitable(query) else query
        rows = getattr(resp, "data", None) or []
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "[TRIAL] Eligibility unreadable for %s (%s); denying the trial and leaving the "
            "ordinary checkout available.", user_id, exc,
        )
        return {
            "eligible": False,
            "reason": TRIAL_INELIGIBLE_UNREADABLE,
            "message": (
                "Your trial eligibility could not be checked just now. You can still subscribe "
                "directly, or try again in a moment."
            ),
        }

    row = rows[0] if rows else {}
    if bool(row.get("trial_consumed")):
        return {
            "eligible": False,
            "reason": TRIAL_INELIGIBLE_ALREADY_USED,
            "message": (
                f"This account has already used its {TRIAL_DAYS}-day trial. One trial per "
                f"account."
            ),
        }
    if row.get("gateway_subscription_id"):
        return {
            "eligible": False,
            "reason": TRIAL_INELIGIBLE_SUBSCRIPTION_LIVE,
            "message": (
                "There is already an active subscription on this account. Cancel it before "
                "starting a new one."
            ),
        }
    return {"eligible": True, "reason": None, "message": None}


def _subscription_row(sb: Any, subscription_id: str) -> Optional[Dict[str, Any]]:
    """The local ledger row for a gateway subscription id, or ``None``.

    THIS IS THE AUTHORISATION LOOKUP FOR EVERY RECURRING WEBHOOK, and it is the recurring
    counterpart of ``_reconcile_razorpay_payment_with_order``. On the one-time path the
    authorisation facts come from the SERVER-CREATED order, fetched from Razorpay, because a
    Standard Checkout payment's ``notes`` are attacker-influenced. Here they come from the row
    this server wrote when it created the subscription, which is strictly stronger: it needs no
    round trip, and a subscription id this platform never created has no row at all.

    ``None`` therefore means "refuse", and the caller must treat it that way. It is not an
    error to log and continue past: granting a tier from a subscription id we cannot place would
    let anyone who can forge a webhook body name their own plan.
    """
    try:
        rows = (
            sb.table("billing_subscriptions")
            .select(
                "id,user_id,plan_key,billing_interval,currency,renewal_amount_minor,"
                "is_trial,trial_amount_minor,trial_end,state,gateway_subscription_id,"
                "gateway_plan_id"
            )
            .eq("gateway", "razorpay")
            .eq("gateway_subscription_id", subscription_id)
            .limit(1)
            .execute()
        ).data or []
    except Exception as exc:  # noqa: BLE001
        # Returning None makes the caller refuse, so Razorpay retries and nothing is granted on
        # an unreadable authorisation record.
        logger.critical(
            "[TRIAL] billing_subscriptions is unreadable while resolving Razorpay subscription "
            "%s (%s: %s). The event is REFUSED rather than applied -- apply migration "
            "083_bill_trial01_trial_autopay_subscriptions.sql if the table is absent. Until "
            "this read works, recurring charges are collected with no entitlement granted.",
            subscription_id, type(exc).__name__, exc,
        )
        return None
    return rows[0] if rows else None


def _update_subscription_row(sb: Any, subscription_id: str, patch: Dict[str, Any]) -> None:
    """Advance the local subscription ledger. Best effort, logged loudly on failure.

    Best effort because every caller has already done the thing that matters -- granted the
    entitlement the customer paid for, or withdrawn the mandate. Raising here would make the
    webhook non-2xx, Razorpay would redeliver, and the grant would run again. On the trial path
    that is the difference between a stale ``state`` column and a second trial charge.
    """
    try:
        patch = {**patch, "updated_at": datetime.now(timezone.utc).isoformat()}
        (
            sb.table("billing_subscriptions")
            .update(patch)
            .eq("gateway", "razorpay")
            .eq("gateway_subscription_id", subscription_id)
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        logger.error(
            "[TRIAL] Could not update billing_subscriptions for %s with %r (%s: %s). The "
            "entitlement side of this event already applied; only the ledger state is stale.",
            subscription_id, sorted(patch), type(exc).__name__, exc,
        )


async def _apply_subscription_entitlement(
    sb: Any,
    row: Dict[str, Any],
    subscription_id: str,
    *,
    status: str,
    period_end: Optional[datetime],
    autopay_state: str,
    trial_end: Optional[datetime] = None,
) -> None:
    """Grant the plan a gateway subscription entitles, and record the mandate state.

    Routes the tier write through ``_apply_billing_entitlement`` -- the single writer -- so the
    cache invalidation, the realtime broadcast and the notification all happen exactly as they
    do for a one-time purchase, and there is still only one function in this module that can
    change a plan.

    THE SECOND UPDATE EXISTS BECAUSE ``_record_plan_period`` IS THE ONE-TIME MODEL.
    That helper writes ``next_billing_date = now + 1 period`` and ``subscription_status =
    'active'``, which is right for an order that bought one period and wrong here in two ways:
    the period belongs to the gateway, and during a trial the status is ``trialing``, not
    ``active``. So the subscription columns are written AFTER it, deliberately overwriting those
    two fields with the gateway's own facts. The alternative -- teaching ``_record_plan_period``
    about subscriptions -- would put a branch on provider shape inside the function whose
    docstring explains at length why its last such branch was removed.
    """
    user_id = str(row["user_id"])
    plan_key = str(row["plan_key"])

    await _apply_billing_entitlement(
        user_id,
        plan_key,
        discount_applied=False,
        metadata={"interval": row.get("billing_interval"), "subscription_id": subscription_id},
        provider="razorpay",
    )

    patch: Dict[str, Any] = {
        "payment_provider": "razorpay",
        "subscription_status": status,
        "cancel_at_period_end": False,
        "gateway_subscription_id": subscription_id,
        "autopay_state": autopay_state,
    }
    if period_end is not None:
        patch["next_billing_date"] = period_end.isoformat()
    if trial_end is not None:
        patch["trial_end_date"] = trial_end.isoformat()
        patch["trial_started_at"] = datetime.now(timezone.utc).isoformat()
        # Set at the moment the trial is GRANTED, not at checkout. A checkout that was never
        # authenticated must not burn the account's one trial -- the customer got nothing, and
        # charging them an opportunity cost for a payment page they closed would be indefensible.
        patch["trial_consumed"] = True

    try:
        sb.table("profiles").update(patch).eq("id", user_id).execute()
    except Exception as exc:  # noqa: BLE001
        # CRITICAL and NOT raised, for the reason `_record_plan_period` gives: the tier is
        # already granted and the customer already charged, so turning this into a failed
        # webhook would have Razorpay redeliver into a second grant. What is lost is the
        # DISCLOSURE columns -- the trial end date and the next debit date the billing page
        # shows -- so the customer may not see when they will be charged. Everything needed to
        # repair the row is in this line.
        logger.critical(
            "[TRIAL] Plan %s granted to %s from subscription %s, but the subscription columns "
            "could not be recorded (%s: %s). status=%s autopay=%s next_billing=%s trial_end=%s. "
            "The customer may not be shown their next debit date. Apply migration 083 if these "
            "columns are absent.",
            plan_key, user_id, subscription_id, type(exc).__name__, exc, status, autopay_state,
            period_end.isoformat() if period_end else None,
            trial_end.isoformat() if trial_end else None,
        )

    await invalidate_profile_cache(user_id)
    try:
        from backend_app.core.subscription_dependencies import invalidate_plan_cache

        await invalidate_plan_cache(user_id)
        await redis_manager.delete(f"billing:entitlements:{user_id}")
    except Exception as cache_err:  # noqa: BLE001
        logger.debug("[TRIAL] cache invalidation error: %s", cache_err)


def rzp_subs_map_state(gateway_status: Any) -> Optional[str]:
    """Razorpay's subscription status -> this platform's state. Thin re-export.

    Named rather than imported inline so the webhook handler reads as one flow. The mapping and
    the reasoning behind it live in ``core.razorpay_subscriptions._STATE_MAP``; duplicating the
    table here is exactly the kind of second catalogue this codebase keeps refusing to create.
    """
    from backend_app.core.razorpay_subscriptions import map_state

    return map_state(gateway_status)


def _format_minor(amount_minor: Any, currency: Any) -> str:
    """``(99900, "INR")`` -> ``"\u20b9999.00"``, for a sentence a customer reads.

    Used in the trial notification, which must state the exact figure that will be debited.
    Falls back to ``"<code> <major>"`` when no symbol is known, and to a plain description when
    the amount cannot be read at all -- "your plan price" is honest, while a fabricated figure in
    a pre-debit notice would be worse than no figure.

    Every chargeable currency is two-decimal (``fx_service.DEFAULT_RAZORPAY_CHECKOUT_CURRENCIES``
    excludes the others precisely so arithmetic like this is safe), so the divisor is 100 rather
    than a per-currency exponent lookup.
    """
    try:
        minor = int(amount_minor)
    except (TypeError, ValueError):
        return "your plan price"
    if minor <= 0:
        return "your plan price"
    code = str(currency or PRICE_BASE_CURRENCY).strip().upper()
    major = Decimal(minor) / Decimal(100)
    try:
        from backend_app.core.fx_service import FXService

        symbol = FXService.get_currency_symbol(code)
    except Exception:  # noqa: BLE001 - a missing symbol must not break a notification
        symbol = ""
    return f"{symbol}{major:.2f}" if symbol else f"{code} {major:.2f}"


async def _record_subscription_invoice(
    user_id: str,
    subscription_id: str,
    plan_key: str,
    payment_id: Optional[str],
    amount_minor: Any,
    currency: str,
    kind: str,
) -> None:
    """File a ``billing_invoices`` row for a subscription charge.

    SAME FAILURE POLICY AS THE ONE-TIME INVOICE WRITE, and for the same reasons (BILL-07):

    * A unique violation is SUCCESS. ``uq_billing_invoices_provider_payment`` means a previous
      delivery of this event already filed the row; the desired end state is reached.
    * Any other failure is CRITICAL and is NOT raised. Raising would return non-2xx, Razorpay
      would redeliver, and ``_apply_subscription_entitlement`` would run again -- which on the
      charge path extends the paid period a second time for one payment. A lost ledger row is
      recoverable from this log line; a doubled entitlement is not.

    ``provider_payment_id`` is NULL rather than ``""`` when the event carries no payment id, for
    the reason migration 070 records: the empty string is a real value that identifies nothing,
    satisfies the unique index, and so would let the first id-less charge block every later one.
    """
    code = str(currency or PRICE_BASE_CURRENCY).strip().upper()
    amount = _amount_in_declared_currency(amount_minor, code)
    try:
        sb_inv = _background_sb()
        sb_inv.table("billing_invoices").insert(
            {
                "user_id": user_id,
                "provider": "razorpay",
                "provider_payment_id": payment_id or None,
                "gateway_subscription_id": subscription_id,
                "kind": kind,
                "amount": str(amount) if amount is not None else None,
                # MC-04's rule, unchanged: the per-currency columns are set only when they
                # describe this charge. Zero USD is a true statement about a non-USD capture.
                "amount_usd": str(amount) if code == "USD" and amount is not None else 0,
                "amount_inr": str(amount) if code == "INR" and amount is not None else None,
                "currency": code,
                "status": "paid",
                "plan": plan_key,
                "created_at": datetime.now(timezone.utc).isoformat(),
            }
        ).execute()
    except Exception as inv_err:  # noqa: BLE001
        if _is_duplicate_invoice(inv_err):
            logger.info(
                "[TRIAL] BILL-07: invoice for razorpay payment %s (subscription %s) already on "
                "file; redelivery de-duplicated.", payment_id, subscription_id,
            )
            return
        logger.critical(
            "[TRIAL] BILL-07: invoice NOT recorded for razorpay subscription %s "
            "(user=%s plan=%s kind=%s payment=%s amount=%s currency=%s status=paid): %s: %s. "
            "The charge and the entitlement both stand. Reconcile by inserting this row "
            "manually; every field needed is in this line. If the failure names `kind` or "
            "`gateway_subscription_id`, apply migration 083.",
            subscription_id, user_id, plan_key, kind, payment_id,
            amount if amount is not None else "unreadable", code,
            type(inv_err).__name__, inv_err,
        )'''


# ──────────────────────────────────────────────────────────────────────────────────────────
# 4. The checkout branch
# ──────────────────────────────────────────────────────────────────────────────────────────

_CHECKOUT = '''    if amount <= 0:
        raise HTTPException(400, "Calculated checkout amount must be greater than zero.")

    # ══════════════════════════════════════════════════════════════════════════════════
    # STEP 4b: THE TRIAL PATH (BILL-TRIAL-01)
    # ══════════════════════════════════════════════════════════════════════════════════
    #
    # A Razorpay SUBSCRIPTION rather than a one-time order: the gateway's minimum charge now,
    # the mandate armed now, and `amount` above debited every period from day TRIAL_DAYS.
    #
    # WHY INELIGIBILITY FALLS THROUGH TO THE ORDINARY CHECKOUT INSTEAD OF REFUSING
    # ----------------------------------------------------------------------------
    # The client asks for a trial; the server decides whether one is available. A customer who
    # has used their trial and presses a stale "Start trial" button wants the plan -- refusing
    # would make them hunt for a second button to buy the thing they just asked for. So the
    # request degrades to the one-time purchase it is a variant of, and the response says which
    # happened (`is_trial`) and why (`trial_unavailable_reason`) so the UI can explain the
    # charge it is about to show. The one thing that must never happen is the reverse: a
    # checkout that silently becomes a trial, or a mandate registered for a caller that did not
    # ask for one -- which is why `CheckoutRequest.start_trial` defaults to False.
    trial_requested = bool(getattr(body, "start_trial", False)) and not body.is_addon
    trial_unavailable_reason: Optional[str] = None
    trial_unavailable_message: Optional[str] = None

    if trial_requested:
        _trial_plan = SubscriptionEngine.get_plan_config(item_key)
        if not _trial_plan or not _trial_plan.trial_eligible:
            # Free and the sales-led tier. Both are already refused above ("Cannot checkout for
            # free tier" / PLAN_REQUIRES_SALES_CONTACT), so this is unreachable today. It is
            # kept because this path registers a STANDING DEBIT INSTRUCTION, and the cost of
            # those two earlier refusals being reordered or relaxed is a mandate against a plan
            # with no published price.
            trial_requested = False
            trial_unavailable_reason = TRIAL_INELIGIBLE_PLAN
            trial_unavailable_message = (
                f"{_trial_plan.name if _trial_plan else item_key} is not available as a trial."
            )
        else:
            eligibility = await _trial_eligibility(supabase, user["id"])
            if not eligibility["eligible"]:
                trial_requested = False
                trial_unavailable_reason = eligibility["reason"]
                trial_unavailable_message = eligibility["message"]

    if trial_requested:
        # THE DISCOUNT IS NOT APPLIED TO A TRIAL. `discount_applied` above reduced `amount` by
        # 10%, and on this path `amount` is what the mandate debits EVERY PERIOD FOREVER -- so
        # leaving it discounted would turn a one-time discount into a permanent price cut.
        # Burning the discount against a floor-priced authentication charge would also save the
        # customer about ten paise and consume it, which is worse for them than not using it. So
        # it is restored to the undiscounted figure and the flag cleared before `amount` is used.
        if discount_applied:
            logger.info(
                "[TRIAL] User %s has an available discount; it is NOT consumed by the trial "
                "authentication charge and remains available for a later purchase.", user["id"],
            )
            amount = localized.checkout_amount_minor
            discount_applied = False

        if amount < RAZORPAY_MIN_AMOUNT_MINOR:
            raise HTTPException(
                400,
                f"Razorpay requires at least {RAZORPAY_MIN_AMOUNT_MINOR} minor units of "
                f"{checkout_currency}; the recurring amount for this plan computed {amount}.",
            )

        _validate_keys("razorpay")
        from backend_app.core import razorpay_subscriptions as rzp_subs

        try:
            subscription = await rzp_subs.create_trial_subscription(
                sb=_background_sb(),
                user_id=user["id"],
                user_email=user.get("email"),
                plan_key=item_key,
                billing_interval=interval,
                currency=checkout_currency,
                renewal_amount_minor=amount,
                notes={
                    "fx_rate": str(localized.fx_rate),
                    "price_source": localized.price_source,
                },
            )
        except rzp_subs.SubscriptionsNotEnabled as exc:
            # An operator fault with a dashboard fix, and its own status for that reason: the
            # customer did nothing wrong and retrying cannot help, but the platform is not
            # broken either -- one product is not switched on. 503 rather than 500 so it reads
            # as "temporarily unavailable" to anything watching, and the message tells the
            # customer the plan is still buyable the ordinary way.
            logger.critical("[TRIAL] %s", exc)
            raise HTTPException(
                503,
                {
                    "error": "TRIAL_UNAVAILABLE_GATEWAY_NOT_CONFIGURED",
                    "message": (
                        "The trial option is temporarily unavailable. You can still subscribe "
                        "to this plan directly."
                    ),
                },
            ) from exc
        except rzp_subs.RazorpaySubscriptionError as exc:
            logger.error("[TRIAL] Subscription creation failed for %s: %s", user["id"], exc)
            raise HTTPException(
                502,
                {
                    "error": "TRIAL_SETUP_FAILED",
                    "message": (
                        "Your trial could not be set up and you have not been charged. "
                        "Please try again, or subscribe directly."
                    ),
                },
            ) from exc

        trial_amount = subscription.trial_amount_minor or trial_price_minor(checkout_currency)
        return {
            # Razorpay's hosted authentication page for the mandate. Unlike the order path
            # there is no Standard Checkout fallback assembled from an id alone: a subscription
            # authentication needs `subscription_id` in `options`, which the client has below,
            # so the modal remains available when this is null.
            "checkoutUrl": subscription.short_url,
            "checkout_url": subscription.short_url,
            "subscription_id": subscription.subscription_id,
            "key_id": os.environ["RAZORPAY_KEY_ID"],
            "razorpay_key": os.environ["RAZORPAY_KEY_ID"],
            "provider": "razorpay",
            "currency": checkout_currency,
            # WHAT IS CHARGED NOW. Named `amount` to match the order path's response, because
            # the client renders "you will be charged <amount> <currency>" from this field and a
            # trial that reported the RECURRING figure here would tell the customer they are
            # about to be debited the full plan price.
            "amount": trial_amount,
            "interval": interval,
            "price_source": localized.price_source,
            # ── The trial disclosure. These travel together; see `trial_terms`. ──
            "is_trial": True,
            "trial_days": TRIAL_DAYS,
            "trial_amount": trial_amount,
            "trial_price_source": "gateway_minimum",
            "renewal_amount": amount,
            "renewal_currency": checkout_currency,
            "trial_end": subscription.trial_end.isoformat() if subscription.trial_end else None,
            "autopay": True,
        }

    try:
        if provider == "razorpay":'''


# ──────────────────────────────────────────────────────────────────────────────────────────
# 6. The subscription signature verifier
# ──────────────────────────────────────────────────────────────────────────────────────────

_VERIFIER = '''# ── POST /api/billing/verify-subscription ─────────────────────────────────────
@router.post("/verify-subscription")
@limiter.limit("20/minute")
async def verify_razorpay_subscription(
    request: Request,
    body: RazorpaySubscriptionVerificationRequest,
    user: dict = Depends(get_current_user),
):
    """Confirm that a Razorpay SUBSCRIPTION authentication callback is authentic.

    BILL-TRIAL-01. The recurring counterpart of :func:`verify_razorpay_payment`, and separate
    from it for one concrete reason: Razorpay signs a subscription callback over
    ``"<payment_id>|<subscription_id>"`` -- the opposite field order from an order's
    ``"<order_id>|<payment_id>"``. Reusing the order verifier would compute a mismatch on every
    genuine mandate authorisation and log each one as a possible forgery.

    THIS ENDPOINT GRANTS NO ENTITLEMENT, FOR THE REASONS THE ORDER VERIFIER GIVES AT LENGTH.
    A valid signature proves the callback came from Razorpay and was not edited in the browser.
    It does not prove the mandate was registered, that the upfront amount was captured, or that
    the subscription is in a state that entitles anything. The trial is granted by
    ``subscription.authenticated`` in :func:`razorpay_webhook`, which is the only path holding
    the pieces that must move together -- the ``billing_subscriptions`` state transition, the
    ``billing_invoices`` row, the ``profiles`` write and the two-phase idempotency lock that
    makes a redelivery safe. Granting here as well would be two writers with no shared lock.

    So this answers one question -- *is this callback genuine?* -- and the UI uses the answer to
    choose between "mandate authorised, activating shortly" and "that did not verify".
    """
    secret = os.environ.get("RAZORPAY_KEY_SECRET")
    if not secret or secret == "dummy_secret":
        logger.error(
            "[BILLING] Razorpay subscription verification requested but RAZORPAY_KEY_SECRET is "
            "not configured."
        )
        raise HTTPException(500, "Payment verification is not configured.")

    # Razorpay's documented subscription payload: HMAC-SHA256 over
    # "<payment_id>|<subscription_id>", keyed with the API key SECRET. Note the order --
    # payment first -- which is NOT the order-callback order. Deliberately not
    # RAZORPAY_WEBHOOK_SECRET; that one signs the raw webhook body and is a different
    # credential.
    expected_signature = hmac.new(
        secret.encode(),
        f"{body.razorpay_payment_id}|{body.razorpay_subscription_id}".encode(),
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected_signature.encode(), body.razorpay_signature.encode()):
        logger.warning(
            "[BILLING] Razorpay subscription signature mismatch for subscription %s payment %s "
            "(user %s). Nothing recorded as paid.",
            body.razorpay_subscription_id,
            body.razorpay_payment_id,
            user["id"],
        )
        raise HTTPException(
            400,
            "Subscription signature verification failed. Nothing has been recorded -- do not "
            "retry; contact support if you were charged.",
        )

    logger.info(
        "[BILLING] Razorpay subscription signature verified for %s payment %s (user %s). "
        "Entitlement awaits the subscription.authenticated webhook.",
        body.razorpay_subscription_id,
        body.razorpay_payment_id,
        user["id"],
    )
    return {
        "status": "ok",
        "verified": True,
        "subscription_id": body.razorpay_subscription_id,
        "payment_id": body.razorpay_payment_id,
        "entitlement_pending": True,
        "detail": (
            f"Mandate authorised. Your {TRIAL_DAYS}-day trial activates once the gateway "
            f"confirms it, usually within a few seconds."
        ),
    }


# ── POST /api/billing/webhook/razorpay ──────────────────────────────────
@router.post("/webhook/razorpay")'''


EDITS = [
    # ── 1. The catalogue import ──────────────────────────────────────────────────────────
    (
        ROUTER,
        "from backend_app.core.subscription_engine import PRICE_BASE_CURRENCY, Plan, SubscriptionEngine",
        """from backend_app.core.subscription_engine import (
    PRICE_BASE_CURRENCY,
    TRIAL_DAYS,
    Plan,
    SubscriptionEngine,
    trial_price_minor,
)""",
    ),
    # ── 2. The verifier's request model ──────────────────────────────────────────────────
    (
        ROUTER,
        "from backend_app.core.schemas import CheckoutRequest, RazorpayVerificationRequest",
        """from backend_app.core.schemas import (
    CheckoutRequest,
    RazorpaySubscriptionVerificationRequest,
    RazorpayVerificationRequest,
)""",
    ),
    # ── 3. The helpers ───────────────────────────────────────────────────────────────────
    (
        ROUTER,
        '''async def _process_razorpay_entitlement(user_id: str, item_key: str, discount_applied: bool = False, metadata: dict = None) -> None:
    await _apply_billing_entitlement(user_id, item_key, discount_applied, metadata or {}, provider="razorpay")
    logger.info(f"Razorpay: Processed '{item_key}' for user {user_id} (Discount: {discount_applied})")''',
        '''async def _process_razorpay_entitlement(user_id: str, item_key: str, discount_applied: bool = False, metadata: dict = None) -> None:
    await _apply_billing_entitlement(user_id, item_key, discount_applied, metadata or {}, provider="razorpay")
    logger.info(f"Razorpay: Processed '{item_key}' for user {user_id} (Discount: {discount_applied})")
'''
        + _HELPERS,
    ),
    # ── 4. The checkout branch ───────────────────────────────────────────────────────────
    (
        ROUTER,
        """    if amount <= 0:
        raise HTTPException(400, "Calculated checkout amount must be greater than zero.")

    try:
        if provider == "razorpay":""",
        _CHECKOUT,
    ),
    # ── 5. `is_trial: False` on the one-time response ────────────────────────────────────
    (
        ROUTER,
        """                "amount": amount,
                "interval": interval,
                "price_source": localized.price_source,
            }
        else:
            raise HTTPException(500, f"Unsupported payment provider for currency: {checkout_currency}")""",
        """                "amount": amount,
                "interval": interval,
                "price_source": localized.price_source,
                # BILL-TRIAL-01. Always present and always false on this path, so a client
                # reads one field rather than inferring from the absence of `subscription_id`.
                # One period, no mandate, nothing recurs.
                "is_trial": False,
                "autopay": False,
                # Populated only when a trial WAS asked for and was not available, so the UI
                # can say why the customer is being shown a full charge after pressing a trial
                # button. Null on an ordinary purchase that never asked.
                "trial_unavailable_reason": trial_unavailable_reason,
                "trial_unavailable_message": trial_unavailable_message,
            }
        else:
            raise HTTPException(500, f"Unsupported payment provider for currency: {checkout_currency}")""",
    ),
    # ── 6. The subscription verifier ─────────────────────────────────────────────────────
    (
        ROUTER,
        """# ── POST /api/billing/webhook/razorpay ──────────────────────────────────
@router.post("/webhook/razorpay")""",
        _VERIFIER,
    ),
]

MARKERS = {
    ROUTER: [
        "TRIAL_DAYS,",
        "trial_price_minor,",
        "RazorpaySubscriptionVerificationRequest",
        "TRIAL_INELIGIBLE_ALREADY_USED",
        "async def _trial_eligibility",
        "def _subscription_row",
        "def _update_subscription_row",
        "async def _apply_subscription_entitlement",
        "def rzp_subs_map_state",
        "def _format_minor",
        "async def _record_subscription_invoice",
        "trial_requested",
        "create_trial_subscription",
        "TRIAL_UNAVAILABLE_GATEWAY_NOT_CONFIGURED",
        "TRIAL_SETUP_FAILED",
        '"is_trial": True',
        '"is_trial": False',
        '@router.post("/verify-subscription")',
    ],
}
