"""BILL-TRIAL-01 edits: ``routers/billing.py``, part two — the lifecycle after checkout.

Split from ``edits_router.py`` only for file size. These five edits are what happens once a
mandate exists: the webhook that drives it, the cancellation that withdraws it, the resume that
honestly refuses, and the two reads that disclose it to the customer.
"""

ROUTER = "backend_app/routers/billing.py"

# ──────────────────────────────────────────────────────────────────────────────────────────
# The six-event recurring webhook branch
# ──────────────────────────────────────────────────────────────────────────────────────────

_WEBHOOK = '''        elif str(payload.get("event") or "").startswith("subscription."):
            # ══════════════════════════════════════════════════════════════════════════
            # BILL-TRIAL-01: THE RECURRING LIFECYCLE
            # ══════════════════════════════════════════════════════════════════════════
            #
            # Six events matter. They are handled in ONE branch rather than six because they
            # share the thing that must not be duplicated: the authorisation lookup. Every one
            # of them identifies itself by subscription id alone, and every one must resolve
            # that id through `billing_subscriptions` -- the row this server wrote -- before it
            # is allowed to change anything. Six branches would be six chances to omit it.
            #
            #   subscription.authenticated  the mandate is registered and the floor charge
            #                               collected. GRANTS THE PLAN -- a trial begins here.
            #   subscription.charged        a full period was debited. Extends the period.
            #   subscription.pending        a debit failed; Razorpay is retrying.
            #   subscription.halted         Razorpay has given up. Customer action needed.
            #   subscription.cancelled      the mandate is withdrawn.
            #   subscription.completed      total_count reached. See `_TOTAL_COUNT`.
            #
            # WHY `authenticated` GRANTS AND `activated` IS NOT HANDLED
            # ---------------------------------------------------------
            # `authenticated` is the event that means the customer completed the authentication
            # transaction: the trial amount was taken and the mandate exists. `activated` fires
            # later, when the first real cycle begins, and by then the customer has already had
            # their ten days -- granting there would mean the trial bought nothing until the
            # moment it ended. The first real cycle's charge arrives as `subscription.charged`,
            # which is where the period extension belongs.
            event_name = str(payload.get("event"))
            entity = (payload.get("payload", {}).get("subscription", {}) or {}).get("entity", {}) or {}
            subscription_id = str(entity.get("id") or "").strip()

            if not subscription_id:
                logger.error(
                    "[TRIAL] Razorpay %s carries no subscription id. Nothing can be resolved "
                    "from it, so nothing is applied.", event_name,
                )
                raise HTTPException(400, "Subscription event carries no subscription id")

            sb_sub = _background_sb()
            sub_row = _subscription_row(sb_sub, subscription_id)
            if not sub_row:
                # REFUSED, NOT SILENTLY IGNORED. A subscription id with no local row was not
                # created by this platform, so there is no user to grant to and no plan to
                # grant. Marked completed so Razorpay stops redelivering an event this server
                # can never act on -- redelivering forever would bury the real events in the
                # log without ever resolving.
                logger.critical(
                    "[TRIAL] Razorpay %s for subscription %s has NO row in "
                    "billing_subscriptions. This platform did not create it, so no entitlement "
                    "is granted and no money is recorded. If this subscription is genuine, the "
                    "ledger row was lost -- see the CRITICAL from create_trial_subscription.",
                    event_name, subscription_id,
                )
                if idempotency_key:
                    await redis_manager.set(idempotency_key, "completed", ex=86400)
                if event_id:
                    await mark_webhook_completed("razorpay", event_id)
                return {"status": "ignored", "reason": "unknown_subscription"}

            user_id = str(sub_row["user_id"])
            gateway_status = entity.get("status")
            mapped = rzp_subs_map_state(gateway_status)

            from backend_app.core.billing_lifecycle import BillingLifecycle, SubscriptionStatus

            if event_name == "subscription.authenticated":
                # The trial begins. `trial_end` is the date STORED AT CREATION, not recomputed
                # from now: the customer was told that date, the gateway holds it as `start_at`,
                # and recomputing here would produce a third value drifting from both by however
                # long authentication took.
                trial_end = None
                raw_trial_end = sub_row.get("trial_end")
                if raw_trial_end:
                    try:
                        trial_end = datetime.fromisoformat(
                            str(raw_trial_end).replace("Z", "+00:00")
                        )
                        if trial_end.tzinfo is None:
                            trial_end = trial_end.replace(tzinfo=timezone.utc)
                    except ValueError:
                        # The stored date is unreadable. Fall back to the calendar answer rather
                        # than granting with no end date at all -- a trial with no recorded end
                        # is a mandate whose debit date the customer cannot be shown.
                        trial_end = BillingLifecycle.trial_end()
                        logger.error(
                            "[TRIAL] trial_end %r on subscription %s is unparseable; using %s. "
                            "The gateway's own start_at remains authoritative for the DEBIT; "
                            "this date is what the customer is shown.",
                            raw_trial_end, subscription_id, trial_end.isoformat(),
                        )
                elif sub_row.get("is_trial"):
                    trial_end = BillingLifecycle.trial_end()

                is_trial = bool(sub_row.get("is_trial"))
                await _apply_subscription_entitlement(
                    sb_sub,
                    sub_row,
                    subscription_id,
                    status=(
                        SubscriptionStatus.TRIALING if is_trial else SubscriptionStatus.ACTIVE
                    ),
                    # The next debit IS the trial end for a trial. For a non-trial subscription
                    # authenticated without one the gateway starts charging immediately, and
                    # `subscription.charged` carries the real period.
                    period_end=trial_end if is_trial else None,
                    autopay_state="authenticated",
                    trial_end=trial_end if is_trial else None,
                )
                _update_subscription_row(
                    sb_sub,
                    subscription_id,
                    {
                        "state": "trialing" if is_trial else "active",
                        "gateway_state": gateway_status,
                        "authenticated_at": datetime.now(timezone.utc).isoformat(),
                    },
                )

                # The floor authentication charge, filed as its own KIND of invoice so a
                # customer looking at a one-rupee line in their history can see what it was for.
                await _record_subscription_invoice(
                    user_id=user_id,
                    subscription_id=subscription_id,
                    plan_key=str(sub_row["plan_key"]),
                    payment_id=entity.get("payment_id") or None,
                    amount_minor=sub_row.get("trial_amount_minor"),
                    currency=str(sub_row.get("currency") or PRICE_BASE_CURRENCY),
                    kind="trial_authentication",
                )

                try:
                    from backend_app.core.notification_dispatcher import dispatch_user_notification

                    plan_name = _plan_display_name(str(sub_row["plan_key"]))
                    await dispatch_user_notification(
                        user_id=user_id,
                        event_type="trial_started",
                        category="billing",
                        severity="info",
                        title=f"Your {TRIAL_DAYS}-day {plan_name} trial has started",
                        # The debit amount and date, in the notification itself. A trial notice
                        # that omits them is the dark pattern this feature is shaped to avoid:
                        # the customer must be able to find the date without going looking.
                        message=(
                            f"{plan_name} is active. On "
                            f"{trial_end.strftime('%d %b %Y') if trial_end else 'the trial end date'}"
                            f" your payment method will be charged automatically: "
                            f"{_format_minor(sub_row.get('renewal_amount_minor'), sub_row.get('currency'))}"
                            f". Cancel any time before then and you will not be charged."
                        ),
                        metadata={
                            "action_url": "/app/billing",
                            "subscription_id": subscription_id,
                            "trial_end": trial_end.isoformat() if trial_end else None,
                            "idempotency_key": f"trial_started:{subscription_id}",
                        },
                    )
                except Exception as notif_err:  # noqa: BLE001
                    logger.debug("[TRIAL] trial_started notification error: %s", notif_err)

            elif event_name == "subscription.charged":
                # A full period was debited. This is the conversion event on the first cycle and
                # the renewal event on every one after; they are the same operation, so there is
                # no branch between them.
                payment = (
                    (payload.get("payload", {}).get("payment", {}) or {}).get("entity", {}) or {}
                )
                charge_currency = str(
                    payment.get("currency") or sub_row.get("currency") or PRICE_BASE_CURRENCY
                ).strip().upper()

                # The gateway's own next-due date, authoritative for a subscription. Falls back
                # to the calendar calculation only when the payload omits it, because an absent
                # next-charge date would otherwise be written as "no period" and the expiry
                # sweep would read the account as lapsed.
                period_end = _epoch_instant(entity.get("current_end")) or (
                    BillingLifecycle.add_billing_period(
                        datetime.now(timezone.utc), sub_row.get("billing_interval")
                    )
                )

                await _apply_subscription_entitlement(
                    sb_sub,
                    sub_row,
                    subscription_id,
                    status=SubscriptionStatus.ACTIVE,
                    period_end=period_end,
                    autopay_state="active",
                )
                _update_subscription_row(
                    sb_sub,
                    subscription_id,
                    {
                        "state": "active",
                        "gateway_state": gateway_status,
                        "activated_at": datetime.now(timezone.utc).isoformat(),
                        "last_payment_id": payment.get("id") or None,
                        "last_charged_at": datetime.now(timezone.utc).isoformat(),
                    },
                )

                payment_amount = _amount_in_declared_currency(
                    payment.get("amount"), charge_currency
                )
                await _record_subscription_invoice(
                    user_id=user_id,
                    subscription_id=subscription_id,
                    plan_key=str(sub_row["plan_key"]),
                    payment_id=payment.get("id") or None,
                    amount_minor=payment.get("amount"),
                    currency=charge_currency,
                    kind="subscription_cycle",
                )

                # REF-CCY-01: a recurring charge earns a referral commission exactly as a
                # one-time one does. It is the same money arriving on a different schedule, and
                # omitting it here is how a referrer would earn on a customer's first month and
                # nothing after. The floor authentication charge deliberately earns nothing -- a
                # commission on a gateway-minimum charge is noise, and the obligation ledger
                # would fill with sub-rupee rows.
                if payment_amount is not None and payment_amount > 0:
                    await _record_referral_obligation(
                        provider="razorpay",
                        payment_id=str(payment.get("id") or f"sub:{subscription_id}"),
                        user_id=user_id,
                        amount=payment_amount,
                        currency=charge_currency,
                        subscription_tier=str(sub_row["plan_key"]),
                        reason_code="SUBSCRIPTION_CHARGED",
                        detail={
                            "handler": "razorpay_webhook",
                            "event": event_name,
                            "subscription_id": subscription_id,
                        },
                    )

                try:
                    from backend_app.core.notification_dispatcher import dispatch_user_notification

                    await dispatch_user_notification(
                        user_id=user_id,
                        event_type="payment_succeeded",
                        category="billing",
                        severity="info",
                        title="Subscription payment received",
                        message=(
                            f"{_plan_display_name(str(sub_row['plan_key']))} renewed. "
                            f"Next charge: {period_end.strftime('%d %b %Y')}."
                        ),
                        metadata={
                            "subscription_id": subscription_id,
                            "payment_id": payment.get("id"),
                            "idempotency_key": f"sub_charged:{payment.get('id') or subscription_id}",
                        },
                    )
                except Exception as notif_err:  # noqa: BLE001
                    logger.debug("[TRIAL] renewal notification error: %s", notif_err)

            elif event_name in ("subscription.pending", "subscription.halted"):
                # A debit failed. NO ENTITLEMENT IS REVOKED HERE, deliberately: Razorpay retries
                # on its own schedule (T+1/T+2/T+3) and the customer may simply have a card that
                # needs re-authorising. `_REVOKING_STATUSES` in subscription_dependencies holds
                # only `expired`, so the plan keeps working while collection is attempted --
                # which is the existing dunning behaviour for `past_due`, applied unchanged to
                # its recurring equivalent.
                halted = event_name == "subscription.halted"
                state = "halted" if halted else "past_due"
                try:
                    sb_sub.table("profiles").update(
                        {
                            "subscription_status": (
                                SubscriptionStatus.HALTED if halted
                                else SubscriptionStatus.PAST_DUE
                            ),
                            "autopay_state": state,
                        }
                    ).eq("id", user_id).execute()
                except Exception as exc:  # noqa: BLE001
                    logger.error(
                        "[TRIAL] Could not record %s for user %s on subscription %s: %s",
                        state, user_id, subscription_id, exc,
                    )
                _update_subscription_row(
                    sb_sub,
                    subscription_id,
                    {"state": state, "gateway_state": gateway_status},
                )
                await invalidate_profile_cache(user_id)

                try:
                    from backend_app.core.notification_dispatcher import dispatch_user_notification

                    await dispatch_user_notification(
                        user_id=user_id,
                        event_type="payment_failed",
                        category="billing",
                        severity="critical" if halted else "warning",
                        title=(
                            "Subscription payment failed - action needed" if halted
                            else "Subscription payment failed"
                        ),
                        message=(
                            "We could not collect your subscription payment and have stopped "
                            "retrying. Your plan will lapse unless you subscribe again."
                            if halted else
                            "We could not collect your subscription payment. We will retry "
                            "automatically over the next few days; your plan stays active."
                        ),
                        metadata={
                            "action_url": "/app/billing",
                            "subscription_id": subscription_id,
                            "idempotency_key": f"sub_{state}:{subscription_id}",
                        },
                    )
                except Exception as notif_err:  # noqa: BLE001
                    logger.debug("[TRIAL] dunning notification error: %s", notif_err)

            elif event_name in ("subscription.cancelled", "subscription.completed"):
                # The mandate is gone. The plan is NOT revoked here: the customer has paid for
                # the period they are in, and `cancel_at_period_end` plus `next_billing_date` is
                # what sees them out. `core.plan_expiry` lapses them when that date passes -- and
                # now can, because clearing `gateway_subscription_id` removes the exemption that
                # kept the sweep off gateway-owned rows.
                #
                # A CANCELLATION INSIDE THE TRIAL keeps the tier to the trial end on purpose:
                # the customer paid for exactly those ten days and asked only not to be charged
                # again. What must NOT happen is `cancel_at_period_end: false`, which would read
                # as a live subscription.
                terminal = "cancelled" if event_name == "subscription.cancelled" else "completed"
                try:
                    sb_sub.table("profiles").update(
                        {
                            "subscription_status": SubscriptionStatus.CANCELLED,
                            "cancel_at_period_end": True,
                            "gateway_subscription_id": None,
                            "autopay_state": terminal,
                        }
                    ).eq("id", user_id).execute()
                except Exception as exc:  # noqa: BLE001
                    logger.critical(
                        "[TRIAL] Subscription %s is %s at the gateway but user %s's profile "
                        "could not be updated (%s). The mandate is GONE, so no further charge "
                        "will arrive, but this profile still claims an active gateway "
                        "subscription and so is exempt from the expiry sweep. Clear "
                        "gateway_subscription_id by hand.",
                        subscription_id, terminal, user_id, exc,
                    )
                _update_subscription_row(
                    sb_sub,
                    subscription_id,
                    {
                        "state": terminal,
                        "gateway_state": gateway_status,
                        "cancelled_at": (
                            datetime.now(timezone.utc).isoformat()
                            if terminal == "cancelled" else None
                        ),
                        "ended_at": datetime.now(timezone.utc).isoformat(),
                    },
                )
                await invalidate_profile_cache(user_id)
                try:
                    from backend_app.core.subscription_dependencies import invalidate_plan_cache

                    await invalidate_plan_cache(user_id)
                except Exception:  # noqa: BLE001
                    pass

            else:
                # A subscription event this build does not act on (`activated`, `paused`,
                # `resumed`, `updated`). The gateway's state word is still RECORDED, because an
                # unhandled event is not an uninteresting one -- it is how an operator sees that
                # a subscription was paused from the Dashboard. `mapped` is None for a status
                # outside `_STATE_MAP`, and then `state` is left alone rather than written to
                # something guessed.
                _patch: Dict[str, Any] = {"gateway_state": gateway_status}
                if mapped:
                    _patch["state"] = mapped
                _update_subscription_row(sb_sub, subscription_id, _patch)
                logger.info(
                    "[TRIAL] Razorpay %s for subscription %s recorded (gateway_state=%r) "
                    "without an entitlement change.",
                    event_name, subscription_id, gateway_status,
                )

        elif payload.get("event") in ("refund.processed", "refund.failed"):
            # Handle Razorpay refunds - reverse referral commission
            refund = payload.get("payload", {}).get("refund", {}).get("entity", {})'''


# ──────────────────────────────────────────────────────────────────────────────────────────
# Cancel: provider-first ordering
# ──────────────────────────────────────────────────────────────────────────────────────────

_CANCEL_HEAD = '''    try:
        from backend_app.core.billing_lifecycle import BillingLifecycle
        sb = _background_sb()

        # ══════════════════════════════════════════════════════════════════════════════
        # BILL-05 / BILL-TRIAL-01: THE PROVIDER IS CALLED FIRST AGAIN, BECAUSE THE
        # GATEWAY NOW RECURS.
        # ══════════════════════════════════════════════════════════════════════════════
        #
        # The block below was removed when Stripe was, and the comment that replaced it stated
        # the exact condition for its return: "If a recurring gateway is ever added back, the
        # provider-first ordering has to come back WITH it. Do not treat this as licence to
        # cancel locally on a provider that recurs." BILL-TRIAL-01 added that gateway.
        #
        # THE DEFECT THIS ORDERING PREVENTS, concretely: a Razorpay Subscription holds a
        # standing debit instruction. Writing `cancel_at_period_end` locally without
        # withdrawing it means the billing page says "cancelled" while the card keeps being
        # charged every period -- the precise failure the Stripe-era code carried, and the
        # worst outcome available on this route, because the customer believes they have
        # stopped paying and has no reason to look again.
        #
        # So: withdraw at the gateway, and only on success move local state. A gateway failure
        # is a 502 saying nothing was cancelled, which is true and actionable, rather than a
        # 200 that is false.
        #
        # A profile with no `gateway_subscription_id` is a one-time-order subscriber. For those
        # there is genuinely no standing instruction to withdraw -- `core.plan_expiry` lapses
        # them when `next_billing_date` passes -- so cancellation remains a local state change,
        # exactly as it was. Both paths exist because both kinds of subscriber exist.
        gateway_subscription_id = None
        profile_status = None
        profile_trial_end = None
        try:
            _cancel_rows = (
                sb.table("profiles")
                .select("gateway_subscription_id,subscription_status,trial_end_date")
                .eq("id", user_id)
                .limit(1)
                .execute()
            ).data or []
            if _cancel_rows:
                gateway_subscription_id = _cancel_rows[0].get("gateway_subscription_id") or None
                profile_status = _cancel_rows[0].get("subscription_status")
                profile_trial_end = _cancel_rows[0].get("trial_end_date")
        except Exception as read_err:  # noqa: BLE001
            # REFUSE. An unreadable profile means this route cannot tell whether a mandate
            # exists, and the two branches are not interchangeable: taking the local-only path
            # on a subscriber who HAS a mandate is the charge-after-cancellation defect above.
            # A 503 asks the customer to retry; a wrong branch bills them silently.
            logger.error(
                "[BILLING] Cancel refused for %s: could not read the subscription state (%s). "
                "Proceeding would risk a local-only cancellation on a live mandate.",
                user_id, read_err,
            )
            raise HTTPException(
                503,
                {
                    "error": "CANCEL_STATE_UNREADABLE",
                    "message": (
                        "Your subscription state could not be read just now, so nothing was "
                        "changed. Please try again in a moment."
                    ),
                },
            ) from read_err

        in_trial = BillingLifecycle.is_in_trial(profile_status, profile_trial_end)

        if gateway_subscription_id:
            from backend_app.core import razorpay_subscriptions as rzp_subs

            # `at_cycle_end=False` DURING THE TRIAL, AND THAT IS NOT A STYLE CHOICE.
            # Inside the trial the "cycle end" IS the moment of the first full debit, so
            # cancelling at cycle end would let that debit happen -- the customer asked not to
            # be charged and would be charged anyway, which is the single thing this feature
            # promises will not occur. After conversion, at-cycle-end is correct: there is a
            # paid period to see out and no further debit is wanted.
            try:
                await rzp_subs.cancel_subscription(
                    gateway_subscription_id, at_cycle_end=not in_trial
                )
            except rzp_subs.RazorpaySubscriptionError as exc:
                logger.error(
                    "[BILLING] Razorpay refused cancellation of subscription %s for user %s: "
                    "%s. NO local state was changed, so the page keeps showing the "
                    "subscription as active -- which is the truth.",
                    gateway_subscription_id, user_id, exc,
                )
                raise HTTPException(
                    502,
                    {
                        "error": "PROVIDER_CANCEL_FAILED",
                        "message": (
                            "We could not cancel your subscription with the payment provider, "
                            "so nothing has changed and your mandate is still active. Please "
                            "try again. If this keeps happening, contact support before your "
                            "next billing date."
                        ),
                    },
                ) from exc

            _update_subscription_row(
                sb,
                gateway_subscription_id,
                {
                    "state": "cancelled",
                    "cancelled_at": datetime.now(timezone.utc).isoformat(),
                    # `ended_at` is left unset on a cancel-at-cycle-end: the subscription has
                    # not ended, it has stopped renewing. The gateway's
                    # `subscription.cancelled` webhook sets it when it actually ends.
                    **({"ended_at": datetime.now(timezone.utc).isoformat()} if in_trial else {}),
                },
            )

        # BILL-05 USED TO CALL THE PROVIDER HERE, AND NO LONGER NEEDS TO.'''


_CANCEL_TAIL = '''        result = await BillingLifecycle.cancel_subscription(
            user_id=user_id,
            cancel_at_period_end=True,
            supabase=sb,
            # Only once the mandate is actually gone. On the local-only path there was never a
            # gateway subscription to clear.
            clear_gateway_subscription=bool(gateway_subscription_id),
        )
        await invalidate_profile_cache(user_id)
        try:
            from backend_app.core.subscription_dependencies import invalidate_plan_cache

            await invalidate_plan_cache(user_id)
        except Exception:  # noqa: BLE001
            pass
        # Broadcast via WebSocket
        await RealtimeSync.sync_subscription_change(
            user_id, "subscription_cancelled",
            {"cancel_at_period_end": True, "status": "cancelled", "was_in_trial": in_trial}
        )
        # Dispatch cancellation notification
        try:
            from backend_app.core.notification_dispatcher import dispatch_user_notification
            await dispatch_user_notification(
                user_id=user_id,
                event_type="subscription_cancelled",
                category="billing",
                severity="warning",
                title=(
                    "Trial cancelled - you will not be charged" if in_trial
                    else "Subscription Cancellation Scheduled"
                ),
                message=(
                    # The thing a trial canceller most needs confirmed, said first.
                    "Your trial is cancelled and the scheduled automatic payment has been "
                    "stopped. You will not be charged. Your access continues until the end "
                    "of the trial period."
                    if in_trial else
                    "Your subscription will be cancelled at the end of the current billing "
                    "period and will not renew. You can resume anytime before then."
                ),
                metadata={"action_url": "/app/billing"},
            )
        except Exception as notif_err:
            logger.debug(f"[BILLING] cancellation notification error: {notif_err}")
        return {
            "status": "ok",
            "detail": (
                "Trial cancelled. The scheduled automatic payment has been stopped and you "
                "will not be charged."
                if in_trial else result.get("message", "Cancellation scheduled")
            ),
            "cancel_at_period_end": True,
            "was_in_trial": in_trial,
            # Positively confirms the mandate is gone, so the UI can state it rather than
            # implying it. False on the one-time path, where there was never one.
            "autopay_stopped": bool(gateway_subscription_id),
        }'''


# ──────────────────────────────────────────────────────────────────────────────────────────
# Resume: an honest refusal
# ──────────────────────────────────────────────────────────────────────────────────────────

_RESUME = '''        # BILL-TRIAL-01: A WITHDRAWN RAZORPAY MANDATE CANNOT BE REINSTATED, AND THIS ROUTE
        # MUST NOT PRETEND OTHERWISE.
        # ------------------------------------------------------------------------------
        # Cancelling a Razorpay Subscription is TERMINAL -- there is no un-cancel API, and the
        # subscription id is dead once the gateway has processed it. So for a subscriber whose
        # mandate `cancel_subscription` withdrew, clearing `cancel_at_period_end` here would
        # produce a profile that says "active, renewing" with nothing at the gateway to renew
        # it. The customer would then simply stop having a plan on their next billing date,
        # having been told their subscription was resumed.
        #
        # That is the mirror image of the defect the provider-first cancel ordering prevents,
        # and just as expensive: a false statement about billing state that the customer has no
        # reason to re-check. So this route refuses and names re-subscribing as the path --
        # which is honest, and is one checkout away.
        #
        # The local-only path (a one-time-order subscriber) is unchanged and still resumes
        # exactly as before: there was no standing instruction to withdraw, so there is none to
        # reinstate, and `cancel_at_period_end` was the whole of the cancellation.
        try:
            _resume_rows = (
                sb.table("profiles")
                .select("gateway_subscription_id")
                .eq("id", user_id)
                .limit(1)
                .execute()
            ).data or []
            had_gateway_subscription = bool(
                _resume_rows and _resume_rows[0].get("gateway_subscription_id")
            )
        except Exception as read_err:  # noqa: BLE001
            logger.error(
                "[BILLING] Resume refused for %s: subscription state unreadable (%s).",
                user_id, read_err,
            )
            raise HTTPException(
                503,
                {
                    "error": "RESUME_STATE_UNREADABLE",
                    "message": (
                        "Your subscription state could not be read just now, so nothing was "
                        "changed. Please try again in a moment."
                    ),
                },
            ) from read_err

        if had_gateway_subscription:
            # The column is still populated, which means the mandate was NOT withdrawn -- this
            # is a cancel-at-period-end on a converted subscription that Razorpay has not yet
            # processed, so there is nothing local to reverse either. Refused with the reason,
            # rather than writing a status the gateway will contradict.
            raise HTTPException(
                409,
                {
                    "error": "SUBSCRIPTION_CANNOT_BE_RESUMED",
                    "message": (
                        "This subscription is scheduled to stop at the payment provider and "
                        "cannot be reinstated. Your plan stays active until the end of the "
                        "period you have paid for; to continue after that, subscribe again."
                    ),
                },
            )

        # No provider call on this path: a Razorpay ORDER carries no standing instruction to
        # reinstate. Clearing `cancel_at_period_end` locally is the whole operation.
        sb.table("profiles").update({'''


# ──────────────────────────────────────────────────────────────────────────────────────────
# The eligibility endpoint
# ──────────────────────────────────────────────────────────────────────────────────────────

_ELIGIBILITY = '''# ── GET /api/billing/trial-eligibility ──────────────────────────────────
@router.get("/trial-eligibility")
@limiter.limit("30/minute")
async def get_trial_eligibility(
    request: Request,
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
):
    """Whether this account may still take the trial, and the terms if so.

    WHY A SEPARATE ENDPOINT WHEN `/entitlements` ALREADY CARRIES `trial_consumed`
    ----------------------------------------------------------------------------
    `/entitlements` is cached (deliberately -- it is read on every page) and answers "what can
    this account do". This answers "what is this account offered", which changes at a different
    moment: the instant a trial is authenticated. A stale cached `trial_consumed` would leave a
    trial CTA on screen for a customer who just used it, and pressing it would produce an
    ordinary charge where they expected the trial price.

    So this read is uncached and narrow. The pricing page uses `/plans` (which carries the
    per-plan `trial` terms, for an anonymous visitor who has no eligibility yet); the billing
    page and the upgrade prompts use this.

    `eligible_plans` is the CATALOGUE's answer, not a per-account one: it lists which plans can
    be trialled at all. Intersecting it with eligibility would conflate two different facts and
    leave a client unable to say "you have used your trial" about a plan that does offer one.
    """
    eligibility = await _trial_eligibility(supabase, user["id"])
    currency = (
        await _resolve_checkout_currency(supabase, user, request)
    ) or PRICE_BASE_CURRENCY
    return {
        **eligibility,
        "trial_days": TRIAL_DAYS,
        "eligible_plans": SubscriptionEngine.trial_eligible_plans(),
        # The floor charge in the currency this caller would be CHARGED in, so a CTA can quote
        # the figure the gateway will actually take. Resolved through the same path a checkout
        # takes, so the two cannot disagree.
        "trial_amount_minor": trial_price_minor(currency),
        "trial_currency": currency,
    }


async def _resolve_checkout_currency(
    supabase: Any, user: dict, request: Optional[Request] = None
) -> Optional[str]:
    """The currency this caller would be CHARGED in, or ``None`` when it cannot be resolved.

    Delegates to the same two services a checkout uses -- ``PricingService`` for the caller's
    display currency and ``FXService`` for which currency the gateway can actually take it in --
    so the figure quoted in a trial CTA is resolved by the same path that will charge it. A
    second, simpler rule here (such as "always INR") is how a customer gets quoted one rupee and
    debited one dollar.

    ``None`` on any failure rather than a default, so the caller substitutes the base currency
    explicitly and visibly instead of inheriting a guess from this function.
    """
    try:
        from backend_app.core.fx_service import FXService
        from backend_app.core.pricing_service import PricingService

        context = await PricingService.determine_pricing_context(
            user_id=user.get("id"), supabase=supabase, request=request
        )
        _, checkout_currency = FXService.resolve_checkout_provider_and_currency(
            context.get("currency") or PRICE_BASE_CURRENCY
        )
        return checkout_currency
    except Exception as exc:  # noqa: BLE001
        logger.debug("[TRIAL] Could not resolve the checkout currency: %s", exc)
        return None


# ── GET /api/billing/plan ────────────────────────────────────────────────
@router.get("/plan")'''


# ──────────────────────────────────────────────────────────────────────────────────────────
# Entitlements: the trial state
# ──────────────────────────────────────────────────────────────────────────────────────────

_ENT_COLUMNS = '''        # BILL-TRIAL-01 adds the trial/mandate columns to the WIDEST set only. They arrive with
        # migration 083, and the existing degrade-by-column ladder is exactly the mechanism that
        # keeps this endpoint working against a database that has not run it: the widest select
        # fails on the undefined column, the next one down omits them, and the page renders
        # without a trial panel instead of 500ing. That is why they go at the top of the ladder
        # rather than being appended to every row.
        trial_end_date = None
        autopay_state = None
        gateway_subscription_id = None
        trial_consumed = False
        for _columns in (
            "subscription_status,next_billing_date,cancel_at_period_end,billing_interval,"
            "trial_end_date,autopay_state,gateway_subscription_id,trial_consumed",
            "subscription_status,next_billing_date,cancel_at_period_end,billing_interval",
            "subscription_status,next_billing_date,cancel_at_period_end",
        ):
            try:
                if not supabase:
                    break
                profile_res = supabase.table("profiles").select(_columns).eq(
                    "id", user["id"]
                ).execute()
                profile_resp = await profile_res if inspect.isawaitable(profile_res) else profile_res
                if profile_resp and profile_resp.data:
                    row = profile_resp.data[0]
                    subscription_status = row.get("subscription_status") or "active"
                    renewal_date = row.get("next_billing_date")
                    cancel_at_period_end = bool(row.get("cancel_at_period_end", False))
                    billing_interval = row.get("billing_interval")
                    trial_end_date = row.get("trial_end_date")
                    autopay_state = row.get("autopay_state")
                    gateway_subscription_id = row.get("gateway_subscription_id")
                    trial_consumed = bool(row.get("trial_consumed", False))
                break'''


_ENT_PAYLOAD = '''        # ── BILL-TRIAL-01: what the mandate will actually debit, and when ──
        #
        # Read from `billing_subscriptions.renewal_amount_minor`, recorded when the subscription
        # was created, rather than recomputed from the catalogue. Three reasons, the third
        # being the one that matters:
        #
        #   * The catalogue price can CHANGE after a customer subscribes. Their mandate still
        #     debits the figure their gateway plan was created with (a Razorpay Plan amount is
        #     immutable), so quoting today's catalogue price would show an amount they will not
        #     be charged.
        #   * For a currency the catalogue does not publish, the figure is an FX conversion made
        #     at checkout time. Re-converting now would produce a different number.
        #   * It is the number the customer is about to be debited, and the one place it is
        #     authoritative is the row the charge will be taken against.
        #
        # Only read when there IS a gateway subscription, so this costs nothing for the
        # one-time-order and free populations. Failure is null, not a guess: `resolveTrialState`
        # renders no trial panel at all without an amount, which is the correct refusal -- a
        # trial must never be described without the charge that follows it.
        next_charge_amount_minor = None
        next_charge_currency = None
        if gateway_subscription_id and supabase:
            try:
                sub_res = (
                    supabase.table("billing_subscriptions")
                    .select("renewal_amount_minor,currency")
                    .eq("gateway_subscription_id", gateway_subscription_id)
                    .limit(1)
                    .execute()
                )
                sub_resp = await sub_res if inspect.isawaitable(sub_res) else sub_res
                if sub_resp and sub_resp.data:
                    next_charge_amount_minor = sub_resp.data[0].get("renewal_amount_minor")
                    next_charge_currency = sub_resp.data[0].get("currency")
            except Exception as sub_err:  # noqa: BLE001
                logger.warning(
                    "[TRIAL] Could not read the renewal amount for %s (subscription %s): %s. "
                    "The billing page will not show a trial panel, which is correct: it must "
                    "not describe a trial without the charge that follows it.",
                    user["id"], gateway_subscription_id, sub_err,
                )

        # ── BILL-TRIAL-01: the trial countdown, computed on the SERVER's clock ──
        #
        # `trial_days_remaining` IS COMPUTED HERE AND NOT IN THE BROWSER. A countdown derived in
        # the client is derived against the client's clock, which a trader can set -- and the
        # number it produces is the one telling them how long they have to cancel before being
        # charged. It also has to agree with the date the gateway will actually debit on. One
        # clock, the server's, so the two cannot disagree.
        from backend_app.core.billing_lifecycle import BillingLifecycle as _BL

        is_trialing = _BL.is_in_trial(subscription_status, trial_end_date)
        trial_days_remaining = None
        if trial_end_date:
            try:
                _end = datetime.fromisoformat(str(trial_end_date).replace("Z", "+00:00"))
                if _end.tzinfo is None:
                    _end = _end.replace(tzinfo=timezone.utc)
                _seconds = int((_end - datetime.now(timezone.utc)).total_seconds())
                # CEILING, not floor: with 18 hours left a trader has "1 day", not "0 days".
                # Rounding down would tell someone their last day is already over while they
                # can still cancel -- the one direction this number must never err in, because
                # the number is what they decide against. `-(-a // b)` is integer ceiling.
                trial_days_remaining = max(0, -(-_seconds // 86400))
            except ValueError:
                # Null rather than a guess. The UI renders the absence; a fabricated countdown
                # on a page about an imminent charge would be worse than no countdown.
                trial_days_remaining = None

        res_data = {
            "plan": entitlements.plan,
            "features": entitlements.features,
            "quotas": entitlements.quotas,
            "usage": entitlements.usage,
            "subscription_status": subscription_status,
            "renewal_date": renewal_date,
            "cancel_at_period_end": cancel_at_period_end,
            # ── The trial and the mandate (BILL-TRIAL-01) ──
            #
            # `is_trialing` and `next_charge_amount_minor` travel together on purpose: a surface
            # that renders the trial badge without the amount is the dark pattern this feature
            # is shaped against. See `SubscriptionEngine.trial_terms` and `lib/trialState.js`.
            "is_trialing": is_trialing,
            "trial_end_date": trial_end_date,
            "trial_days_remaining": trial_days_remaining,
            "trial_consumed": trial_consumed,
            "next_charge_amount_minor": next_charge_amount_minor,
            "next_charge_currency": next_charge_currency,
            # Whether a standing debit instruction exists at the gateway. Distinct from
            # `subscription_status`: a subscription can be `active` with a `halted` mandate
            # after repeated debit failures, and the customer has to be told which.
            "autopay_state": autopay_state,
            "autopay_active": bool(gateway_subscription_id) and autopay_state not in (
                "cancelled", "completed", None,
            ),
            # Lets the UI tell a gateway subscriber (whose period Razorpay owns, and whose
            # cancellation is terminal) from a one-time-order subscriber. Deliberately a
            # BOOLEAN, not the id: the id is a gateway handle with no use in the browser, and
            # shipping it would put a payment-system identifier in a page the customer can
            # screenshot into a support ticket.
            "has_gateway_subscription": bool(gateway_subscription_id),'''


EDITS = [
    (
        ROUTER,
        """        elif payload.get("event") in ("refund.processed", "refund.failed"):
            # Handle Razorpay refunds - reverse referral commission
            refund = payload.get("payload", {}).get("refund", {}).get("entity", {})""",
        _WEBHOOK,
    ),
    (
        ROUTER,
        """    try:
        from backend_app.core.billing_lifecycle import BillingLifecycle
        sb = _background_sb()
        # BILL-05 USED TO CALL THE PROVIDER HERE, AND NO LONGER NEEDS TO.""",
        _CANCEL_HEAD,
    ),
    (
        ROUTER,
        """        result = await BillingLifecycle.cancel_subscription(
            user_id=user_id,
            cancel_at_period_end=True,
            supabase=sb,
        )
        await invalidate_profile_cache(user_id)
        # Broadcast via WebSocket
        await RealtimeSync.sync_subscription_change(
            user_id, "subscription_cancelled",
            {"cancel_at_period_end": True, "status": "cancelled"}
        )
        # Dispatch cancellation notification
        try:
            from backend_app.core.notification_dispatcher import dispatch_user_notification
            await dispatch_user_notification(
                user_id=user_id,
                event_type="subscription_cancelled",
                category="billing",
                severity="warning",
                title="Subscription Cancellation Scheduled",
                message="Your subscription will be cancelled at the end of the current billing period. You can resume anytime.",
                metadata={"action_url": "/app/billing"},
            )
        except Exception as notif_err:
            logger.debug(f"[BILLING] cancellation notification error: {notif_err}")
        return {"status": "ok", "detail": result.get("message", "Cancellation scheduled"), "cancel_at_period_end": True}""",
        _CANCEL_TAIL,
    ),
    (
        ROUTER,
        """        # No provider call on resume, for the reason given in `cancel_subscription`: a
        # Razorpay order carries no standing instruction to reinstate. Clearing
        # `cancel_at_period_end` locally is the whole operation.
        sb.table("profiles").update({""",
        _RESUME,
    ),
    (
        ROUTER,
        """# ── GET /api/billing/plan ────────────────────────────────────────────────
@router.get("/plan")""",
        _ELIGIBILITY,
    ),
    (
        ROUTER,
        """        for _columns in (
            "subscription_status,next_billing_date,cancel_at_period_end,billing_interval",
            "subscription_status,next_billing_date,cancel_at_period_end",
        ):
            try:
                if not supabase:
                    break
                profile_res = supabase.table("profiles").select(_columns).eq(
                    "id", user["id"]
                ).execute()
                profile_resp = await profile_res if inspect.isawaitable(profile_res) else profile_res
                if profile_resp and profile_resp.data:
                    row = profile_resp.data[0]
                    subscription_status = row.get("subscription_status") or "active"
                    renewal_date = row.get("next_billing_date")
                    cancel_at_period_end = bool(row.get("cancel_at_period_end", False))
                    billing_interval = row.get("billing_interval")
                break""",
        _ENT_COLUMNS,
    ),
    (
        ROUTER,
        """        res_data = {
            "plan": entitlements.plan,
            "features": entitlements.features,
            "quotas": entitlements.quotas,
            "usage": entitlements.usage,
            "subscription_status": subscription_status,
            "renewal_date": renewal_date,
            "cancel_at_period_end": cancel_at_period_end,""",
        _ENT_PAYLOAD,
    ),
]

MARKERS = {
    ROUTER: [
        'subscription.authenticated"',
        'subscription.charged"',
        'subscription.halted"',
        'subscription.cancelled"',
        "CANCEL_STATE_UNREADABLE",
        "PROVIDER_CANCEL_FAILED",
        "at_cycle_end=not in_trial",
        "clear_gateway_subscription=bool",
        "autopay_stopped",
        "SUBSCRIPTION_CANNOT_BE_RESUMED",
        '"is_trialing": is_trialing',
        '"next_charge_amount_minor"',
        '"autopay_active"',
        '"has_gateway_subscription"',
        '@router.get("/trial-eligibility")',
        "async def _resolve_checkout_currency",
    ],
}
