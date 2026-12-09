//! App permission tests.
//!
//! Each test uses real signed authorization entries. No test in this file
//! uses `mock_all_auths`. The only mocked authorization is the asset admin
//! that mints test tokens during setup.

mod common;

use agent_account::{AgentAccountError, RuleInput};
use common::*;
use recipient_policy::RecipientPolicyError;
use soroban_sdk::{
    testutils::{Address as _, BytesN as _},
    vec,
    xdr::{ScAddress, ScMap, ScMapEntry, ScVal, ScVec, WriteXdr},
    Address, Bytes, BytesN, IntoVal, Map, String, Symbol, Val, Vec,
};
use stellar_accounts::smart_account::{AuthDigestPreimage, ContextRuleType, Signer};

fn default_world() -> World {
    World::installed(Setup::default())
}

// ---------------------------------------------------------------------
// Setup sanity
// ---------------------------------------------------------------------

#[test]
fn install_adds_two_rules_in_one_owner_approval() {
    let w = default_world();

    assert_eq!((w.rule_app, w.rule_token), (1, 2));
    assert_eq!(w.account_client().get_context_rules_count(), 3);

    let owner_rule = w.account_client().get_context_rule(&0);
    assert_eq!(owner_rule.context_type, ContextRuleType::Default);
    assert_eq!(owner_rule.signers, vec![&w.e, w.owner.signer.clone()]);
    assert_eq!(owner_rule.valid_until, None);

    let app_rule = w.account_client().get_context_rule(&w.rule_app);
    assert_eq!(
        app_rule.context_type,
        ContextRuleType::CallContract(w.jar.clone())
    );
    assert_eq!(app_rule.signers, vec![&w.e, w.session.signer.clone()]);
    assert!(app_rule.policies.is_empty());
    assert_eq!(app_rule.valid_until, Some(START_LEDGER + 518_400));

    let token_rule = w.account_client().get_context_rule(&w.rule_token);
    assert_eq!(
        token_rule.context_type,
        ContextRuleType::CallContract(w.token.clone())
    );
    assert_eq!(token_rule.policies.len(), 2);
    assert!(token_rule.policies.contains(&w.spending));
    assert!(token_rule.policies.contains(&w.recipient));

    let limit = w
        .spending_client()
        .get_spending_limit_data(&w.rule_token, &w.account);
    assert_eq!(limit.spending_limit, 10 * XLM);
    assert_eq!(limit.period_ledgers, 17_280);
    assert_eq!(limit.cached_total_spent, 0);

    assert_eq!(
        w.recipient_client()
            .get_recipients(&w.rule_token, &w.account),
        vec![&w.e, w.jar.clone()]
    );
}

// ---------------------------------------------------------------------
// a. Tip within the limit
// ---------------------------------------------------------------------

#[test]
fn a_session_key_tips_within_limit() {
    let w = default_world();

    assert_eq!(w.tip(3 * XLM), Ok(()));

    assert_eq!(w.balance(&w.account), 97 * XLM);
    assert_eq!(w.balance(&w.jar), 3 * XLM);
    assert_eq!(w.jar_client().total(), 3 * XLM);
    assert_eq!(w.jar_client().tips_of(&w.account), 3 * XLM);

    let limit = w
        .spending_client()
        .get_spending_limit_data(&w.rule_token, &w.account);
    assert_eq!(limit.cached_total_spent, 3 * XLM);
    assert_eq!(limit.spending_history.len(), 1);

    // A second tip up to the exact limit also passes.
    assert_eq!(w.tip(7 * XLM), Ok(()));
    let limit = w
        .spending_client()
        .get_spending_limit_data(&w.rule_token, &w.account);
    assert_eq!(limit.cached_total_spent, 10 * XLM);
    assert_eq!(w.balance(&w.jar), 10 * XLM);
}

#[test]
fn owner_is_not_limited_by_app_rules() {
    let w = default_world();

    // The owner signs both contexts under rule 0. No policy applies.
    let call = w.tip_call(&w.jar, 50 * XLM);
    assert!(w.invoke(&call, &[0, 0], &[&w.owner]).is_ok());

    assert_eq!(w.balance(&w.jar), 50 * XLM);
    let limit = w
        .spending_client()
        .get_spending_limit_data(&w.rule_token, &w.account);
    assert_eq!(limit.cached_total_spent, 0);
}

// ---------------------------------------------------------------------
// b. Tip above the limit
// ---------------------------------------------------------------------

#[test]
fn b_single_tip_above_limit_is_rejected() {
    let w = default_world();

    w.assert_auth_rejected(
        &w.tip_call(&w.jar, 10 * XLM + 1),
        &[w.rule_app, w.rule_token],
        &[&w.session],
        SPENDING_LIMIT_EXCEEDED,
    );

    assert_eq!(w.balance(&w.account), 100 * XLM);
    assert_eq!(w.balance(&w.jar), 0);
    let limit = w
        .spending_client()
        .get_spending_limit_data(&w.rule_token, &w.account);
    assert_eq!(limit.cached_total_spent, 0);
}

#[test]
fn b_cumulative_tips_above_limit_are_rejected() {
    let w = default_world();
    let rules = [w.rule_app, w.rule_token];

    assert_eq!(w.tip(6 * XLM), Ok(()));

    // 6 + 5 is above the limit of 10.
    w.assert_auth_rejected(
        &w.tip_call(&w.jar, 5 * XLM),
        &rules,
        &[&w.session],
        SPENDING_LIMIT_EXCEEDED,
    );
    assert_eq!(w.balance(&w.jar), 6 * XLM);

    // 6 + 4 is exactly the limit.
    assert_eq!(w.tip(4 * XLM), Ok(()));

    // One more stroop is above the limit.
    w.assert_auth_rejected(
        &w.tip_call(&w.jar, 1),
        &rules,
        &[&w.session],
        SPENDING_LIMIT_EXCEEDED,
    );

    assert_eq!(w.balance(&w.jar), 10 * XLM);
    assert_eq!(w.balance(&w.account), 90 * XLM);
}

#[test]
fn b_allowance_returns_after_the_period() {
    let w = World::installed(Setup {
        period_ledgers: 20,
        ..Setup::default()
    });
    let rules = [w.rule_app, w.rule_token];

    assert_eq!(w.tip(8 * XLM), Ok(()));
    w.assert_auth_rejected(
        &w.tip_call(&w.jar, 8 * XLM),
        &rules,
        &[&w.session],
        SPENDING_LIMIT_EXCEEDED,
    );

    // One ledger before the window ends, the first tip still counts.
    w.set_ledger(START_LEDGER + 19);
    w.assert_auth_rejected(
        &w.tip_call(&w.jar, 8 * XLM),
        &rules,
        &[&w.session],
        SPENDING_LIMIT_EXCEEDED,
    );

    // After 20 ledgers the first tip leaves the window.
    w.set_ledger(START_LEDGER + 20);
    assert_eq!(w.tip(8 * XLM), Ok(()));
    assert_eq!(w.balance(&w.jar), 16 * XLM);
}

// ---------------------------------------------------------------------
// c. Contract that is not installed
// ---------------------------------------------------------------------

#[test]
fn c_call_to_non_installed_contract_is_rejected() {
    let w = default_world();
    let call = w.tip_call(&w.other_jar, XLM);

    for rules in [
        [w.rule_app, w.rule_token],
        [w.rule_token, w.rule_token],
        [0, 0],
    ] {
        w.assert_auth_rejected(&call, &rules, &[&w.session], UNVALIDATED_CONTEXT);
    }

    assert_eq!(w.balance(&w.other_jar), 0);
    assert_eq!(w.balance(&w.account), 100 * XLM);
}

// ---------------------------------------------------------------------
// d. Direct token calls
// ---------------------------------------------------------------------

#[test]
fn d_direct_transfer_to_other_address_is_rejected() {
    let w = default_world();
    let stranger = Address::generate(&w.e);

    // Within the limit, so only the recipient policy can refuse it.
    w.assert_auth_rejected(
        &w.transfer_call(&stranger, XLM),
        &[w.rule_token],
        &[&w.session],
        RecipientPolicyError::RecipientNotAllowed as u32,
    );

    // The second jar is a contract, but it is not this app.
    w.assert_auth_rejected(
        &w.transfer_call(&w.other_jar, XLM),
        &[w.rule_token],
        &[&w.session],
        RecipientPolicyError::RecipientNotAllowed as u32,
    );

    assert_eq!(w.balance(&stranger), 0);
    assert_eq!(w.balance(&w.account), 100 * XLM);
    let limit = w
        .spending_client()
        .get_spending_limit_data(&w.rule_token, &w.account);
    assert_eq!(limit.cached_total_spent, 0);
}

#[test]
fn d_direct_transfer_to_app_is_allowed_and_metered() {
    let w = default_world();

    assert!(w
        .invoke(
            &w.transfer_call(&w.jar, 2 * XLM),
            &[w.rule_token],
            &[&w.session]
        )
        .is_ok());

    assert_eq!(w.balance(&w.jar), 2 * XLM);
    let limit = w
        .spending_client()
        .get_spending_limit_data(&w.rule_token, &w.account);
    assert_eq!(limit.cached_total_spent, 2 * XLM);

    // The direct transfer and the tip share one allowance.
    w.assert_auth_rejected(
        &w.tip_call(&w.jar, 9 * XLM),
        &[w.rule_app, w.rule_token],
        &[&w.session],
        SPENDING_LIMIT_EXCEEDED,
    );
    w.assert_auth_rejected(
        &w.transfer_call(&w.jar, 9 * XLM),
        &[w.rule_token],
        &[&w.session],
        SPENDING_LIMIT_EXCEEDED,
    );
}

#[test]
fn d_other_token_functions_are_rejected() {
    let w = default_world();
    let stranger = Address::generate(&w.e);
    let e = &w.e;

    let approve = w.call(
        &w.token,
        "approve",
        (
            w.account.clone(),
            stranger.clone(),
            5 * XLM,
            w.ledger() + 100,
        )
            .into_val(e),
    );
    let burn = w.call(&w.token, "burn", (w.account.clone(), XLM).into_val(e));

    for call in [approve, burn] {
        // Both policies refuse a call that is not `transfer`. The first one
        // that runs gives the error.
        let entry = w.entry(&call, &[w.rule_token], &[&w.session]);
        let cause = w.expect_auth_failure(&call, &[entry]);
        assert!(
            cause == contract_error(SPENDING_LIMIT_NOT_ALLOWED)
                || cause == contract_error(RecipientPolicyError::NotAllowed as u32),
            "unexpected cause for `{}`: {cause:?}",
            call.func
        );
    }

    assert_eq!(w.balance(&w.account), 100 * XLM);
}

// ---------------------------------------------------------------------
// e. Expiry
// ---------------------------------------------------------------------

#[test]
fn e_expired_rules_are_rejected() {
    let w = World::installed(Setup {
        valid_for_ledgers: 50,
        ..Setup::default()
    });
    let rules = [w.rule_app, w.rule_token];
    let valid_until = START_LEDGER + 50;

    // The rule is valid up to and including `valid_until`.
    w.set_ledger(valid_until);
    assert_eq!(w.tip(XLM), Ok(()));

    w.set_ledger(valid_until + 1);
    w.assert_auth_rejected(
        &w.tip_call(&w.jar, XLM),
        &rules,
        &[&w.session],
        UNVALIDATED_CONTEXT,
    );
    w.assert_auth_rejected(
        &w.transfer_call(&w.jar, XLM),
        &[w.rule_token],
        &[&w.session],
        UNVALIDATED_CONTEXT,
    );

    assert_eq!(w.balance(&w.jar), XLM);

    // The owner rule has no expiry and still works.
    assert!(w
        .invoke(&w.tip_call(&w.jar, XLM), &[0, 0], &[&w.owner])
        .is_ok());
}

// ---------------------------------------------------------------------
// f. Account management with the session key
// ---------------------------------------------------------------------

#[test]
fn f_session_key_cannot_manage_the_account() {
    let w = default_world();
    let e = &w.e;
    let stranger = Address::generate(e);

    let new_default_rule: Vec<Val> = (
        ContextRuleType::Default,
        String::from_str(e, "evil"),
        None::<u32>,
        vec![e, w.session.signer.clone()],
        Map::<Address, Val>::new(e),
    )
        .into_val(e);
    let drain_args: Vec<Val> = (w.account.clone(), stranger.clone(), 50 * XLM).into_val(e);

    let calls = [
        w.call(&w.account, "add_context_rule", new_default_rule),
        w.call(
            &w.account,
            "add_context_rules",
            (vec![e, w.app_rule(&w.other_jar)],).into_val(e),
        ),
        w.call(&w.account, "remove_context_rule", (w.rule_app,).into_val(e)),
        w.call(
            &w.account,
            "remove_context_rules",
            (vec![e, w.rule_token],).into_val(e),
        ),
        // The session key tries to remove its own expiry.
        w.call(
            &w.account,
            "update_context_rule_valid_until",
            (w.rule_app, None::<u32>).into_val(e),
        ),
        w.call(
            &w.account,
            "add_signer",
            (0u32, w.session.signer.clone()).into_val(e),
        ),
        w.call(
            &w.account,
            "batch_add_signer",
            (0u32, vec![e, w.session.signer.clone()]).into_val(e),
        ),
        w.call(
            &w.account,
            "execute",
            (w.token.clone(), Symbol::new(e, "transfer"), drain_args).into_val(e),
        ),
        w.call(
            &w.account,
            "upgrade",
            (BytesN::<32>::random(e), stranger.clone()).into_val(e),
        ),
    ];

    for call in calls.iter() {
        for rules in [[0], [w.rule_app], [w.rule_token]] {
            w.assert_auth_rejected(call, &rules, &[&w.session], UNVALIDATED_CONTEXT);
        }
    }

    assert_eq!(w.account_client().get_context_rules_count(), 3);
    assert_eq!(
        w.account_client().get_context_rule(&0).signers,
        vec![e, w.owner.signer.clone()]
    );
    assert_eq!(w.balance(&w.account), 100 * XLM);
    assert_eq!(w.balance(&stranger), 0);
}

#[test]
fn f_unknown_key_is_rejected() {
    let w = default_world();
    let stranger = key_signer(&w.e, &w.verifier, 9);

    w.assert_auth_rejected(
        &w.tip_call(&w.jar, XLM),
        &[w.rule_app, w.rule_token],
        &[&stranger],
        UNVALIDATED_CONTEXT,
    );
    w.assert_auth_rejected(
        &w.tip_call(&w.jar, XLM),
        &[0, 0],
        &[&stranger],
        UNVALIDATED_CONTEXT,
    );
}

// ---------------------------------------------------------------------
// g. Owner rule guard and batch restrictions
// ---------------------------------------------------------------------

#[test]
fn g_owner_rule_cannot_be_removed_or_expired() {
    let w = default_world();
    let e = &w.e;
    let protected = Err(contract_error(AgentAccountError::OwnerRuleProtected as u32));

    assert_eq!(
        w.owner_call("remove_context_rule", (0u32,).into_val(e))
            .map(|_| ()),
        protected
    );
    assert_eq!(
        w.owner_call(
            "update_context_rule_valid_until",
            (0u32, Some(w.ledger() + 10)).into_val(e)
        )
        .map(|_| ()),
        protected
    );
    assert_eq!(w.uninstall(vec![e, 0u32]), protected);

    // A batch with rule 0 in it removes nothing.
    assert_eq!(w.uninstall(vec![e, w.rule_app, 0u32]), protected);
    assert_eq!(w.account_client().get_context_rules_count(), 3);
    assert_eq!(
        w.account_client().get_context_rule(&w.rule_app).id,
        w.rule_app
    );

    // Clearing the expiry of rule 0 is not a lockout and is allowed.
    assert!(w
        .owner_call(
            "update_context_rule_valid_until",
            (0u32, None::<u32>).into_val(e)
        )
        .is_ok());

    let owner_rule = w.account_client().get_context_rule(&0);
    assert_eq!(owner_rule.valid_until, None);
    assert_eq!(owner_rule.signers, vec![e, w.owner.signer.clone()]);
}

#[test]
fn g_owner_rule_keeps_at_least_one_signer() {
    let w = default_world();
    let e = &w.e;
    let owner_id = w.account_client().get_signer_id(&w.owner.signer);

    assert_eq!(
        w.owner_call("remove_signer", (0u32, owner_id).into_val(e))
            .map(|_| ()),
        Err(contract_error(
            AgentAccountError::OwnerRuleLastSigner as u32
        ))
    );

    // With a second signer on rule 0, one of the two can be removed.
    let second = key_signer(e, &w.verifier, 3);
    assert!(w
        .owner_call("add_signer", (0u32, second.signer.clone()).into_val(e))
        .is_ok());
    let second_id = w.account_client().get_signer_id(&second.signer);

    // A rule without a policy needs all of its signers. One signature is
    // no longer enough.
    let remove_second = w.call(&w.account, "remove_signer", (0u32, second_id).into_val(e));
    w.assert_auth_rejected(&remove_second, &[0], &[&w.owner], UNVALIDATED_CONTEXT);

    assert!(w.invoke(&remove_second, &[0], &[&w.owner, &second]).is_ok());
    assert_eq!(
        w.account_client().get_context_rule(&0).signers,
        vec![e, w.owner.signer.clone()]
    );

    // The last signer stays protected.
    assert_eq!(
        w.owner_call("remove_signer", (0u32, owner_id).into_val(e))
            .map(|_| ()),
        Err(contract_error(
            AgentAccountError::OwnerRuleLastSigner as u32
        ))
    );
}

#[test]
fn g_batch_refuses_rules_that_could_manage_the_account() {
    let w = World::bare(Setup::default());
    let e = &w.e;

    let default_rule = RuleInput {
        context_type: ContextRuleType::Default,
        ..w.app_rule(&w.jar)
    };
    assert_eq!(
        w.install(vec![e, default_rule]),
        Err(contract_error(AgentAccountError::RuleTypeNotAllowed as u32))
    );

    let self_rule = w.app_rule(&w.account);
    assert_eq!(
        w.install(vec![e, w.app_rule(&w.jar), self_rule]),
        Err(contract_error(AgentAccountError::RuleTargetsAccount as u32))
    );

    let create_rule = RuleInput {
        context_type: ContextRuleType::CreateContract(BytesN::<32>::random(e)),
        ..w.app_rule(&w.jar)
    };
    assert_eq!(
        w.install(vec![e, create_rule]),
        Err(contract_error(AgentAccountError::RuleTypeNotAllowed as u32))
    );

    assert_eq!(
        w.install(Vec::new(e)),
        Err(contract_error(AgentAccountError::InvalidBatchSize as u32))
    );

    let mut too_many = Vec::new(e);
    for _ in 0..9 {
        too_many.push_back(w.app_rule(&Address::generate(e)));
    }
    assert_eq!(
        w.install(too_many),
        Err(contract_error(AgentAccountError::InvalidBatchSize as u32))
    );

    // Nothing was added.
    assert_eq!(w.account_client().get_context_rules_count(), 1);
}

// ---------------------------------------------------------------------
// h. Uninstall
// ---------------------------------------------------------------------

#[test]
fn h_uninstall_removes_rules_and_policy_state() {
    let w = default_world();
    let e = &w.e;
    let old_rules = [w.rule_app, w.rule_token];

    assert_eq!(w.tip(2 * XLM), Ok(()));
    assert_eq!(w.uninstall(vec![e, w.rule_app, w.rule_token]), Ok(()));

    assert_eq!(w.account_client().get_context_rules_count(), 1);
    for id in old_rules {
        assert!(matches!(
            w.account_client().try_get_context_rule(&id),
            Err(Ok(err)) if err == contract_error(CONTEXT_RULE_NOT_FOUND)
        ));
    }

    // Policy state is gone.
    assert!(matches!(
        w.spending_client().try_get_spending_limit_data(&w.rule_token, &w.account),
        Err(Ok(err)) if err == contract_error(SPENDING_LIMIT_NOT_INSTALLED)
    ));
    assert!(matches!(
        w.recipient_client().try_get_recipients(&w.rule_token, &w.account),
        Err(Ok(err)) if err == contract_error(RecipientPolicyError::NotInstalled as u32)
    ));

    // The session key is refused for the tip and for a direct transfer.
    w.assert_auth_rejected(
        &w.tip_call(&w.jar, XLM),
        &old_rules,
        &[&w.session],
        CONTEXT_RULE_NOT_FOUND,
    );
    w.assert_auth_rejected(
        &w.transfer_call(&w.jar, XLM),
        &[w.rule_token],
        &[&w.session],
        CONTEXT_RULE_NOT_FOUND,
    );
    assert_eq!(w.balance(&w.jar), 2 * XLM);

    // A new install gets new rule ids and a fresh allowance.
    let new_ids = w.install(w.app_rules(&w.jar)).unwrap();
    assert_eq!(new_ids, vec![e, 3u32, 4u32]);
    assert!(w
        .invoke(&w.tip_call(&w.jar, 10 * XLM), &[3, 4], &[&w.session])
        .is_ok());
    let limit = w.spending_client().get_spending_limit_data(&4, &w.account);
    assert_eq!(limit.cached_total_spent, 10 * XLM);
}

// ---------------------------------------------------------------------
// i. Why an install needs two rules
// ---------------------------------------------------------------------

#[test]
fn i_one_rule_alone_cannot_complete_a_tip() {
    // Token rule only.
    let w = World::bare(Setup::default());
    let token_rule = w
        .install(vec![&w.e, w.token_rule(&w.jar)])
        .unwrap()
        .get_unchecked(0);
    let tip = w.tip_call(&w.jar, XLM);

    // `tip` creates two auth contexts: the jar call and the token transfer.
    assert_eq!(w.contexts(&tip).len(), 2);
    // The token rule does not match the jar context.
    w.assert_auth_rejected(
        &tip,
        &[token_rule, token_rule],
        &[&w.session],
        UNVALIDATED_CONTEXT,
    );
    // One rule id for two contexts is refused.
    w.assert_auth_rejected(
        &tip,
        &[token_rule],
        &[&w.session],
        CONTEXT_RULE_IDS_LENGTH_MISMATCH,
    );
    assert_eq!(w.balance(&w.jar), 0);

    // App rule only.
    let w = World::bare(Setup::default());
    let app_rule = w
        .install(vec![&w.e, w.app_rule(&w.jar)])
        .unwrap()
        .get_unchecked(0);
    let tip = w.tip_call(&w.jar, XLM);

    // The app rule does not match the token context.
    w.assert_auth_rejected(
        &tip,
        &[app_rule, app_rule],
        &[&w.session],
        UNVALIDATED_CONTEXT,
    );
    w.assert_auth_rejected(
        &tip,
        &[app_rule],
        &[&w.session],
        CONTEXT_RULE_IDS_LENGTH_MISMATCH,
    );
    assert_eq!(w.balance(&w.jar), 0);
}

// ---------------------------------------------------------------------
// Auth digest
// ---------------------------------------------------------------------

#[test]
fn auth_digest_layout_matches_the_account() {
    let w = default_world();
    let e = &w.e;
    let payload = BytesN::<32>::random(e);
    let ids = [w.rule_app, w.rule_token];

    // Digest from the OpenZeppelin library type.
    let library = w.auth_digest(&payload, &ids);

    // Digest from the account's `auth_digest` view.
    let preimage = AuthDigestPreimage {
        account: w.account.clone(),
        signature_payload: payload.clone(),
        context_rule_ids: Vec::from_slice(e, &ids),
    };
    assert_eq!(w.account_client().auth_digest(&preimage), library);

    // Digest built by hand, the way a JS client builds it: sha256 of the XDR
    // of an ScVal map with symbol keys in this order.
    let symbol = |s: &str| ScVal::Symbol(s.try_into().unwrap());
    let manual = ScVal::Map(Some(ScMap(
        std::vec![
            ScMapEntry {
                key: symbol("account"),
                val: ScVal::Address(ScAddress::from(&w.account)),
            },
            ScMapEntry {
                key: symbol("context_rule_ids"),
                val: ScVal::Vec(Some(ScVec(
                    std::vec![ScVal::U32(ids[0]), ScVal::U32(ids[1])]
                        .try_into()
                        .unwrap(),
                ))),
            },
            ScMapEntry {
                key: symbol("signature_payload"),
                val: ScVal::Bytes(payload.to_array().to_vec().try_into().unwrap()),
            },
        ]
        .try_into()
        .unwrap(),
    )));
    let xdr = manual.to_xdr(soroban_sdk::xdr::Limits::none()).unwrap();
    let manual_digest: BytesN<32> = e.crypto().sha256(&Bytes::from_slice(e, &xdr)).to_bytes();
    assert_eq!(manual_digest, library);
}

#[test]
fn signature_over_raw_payload_is_rejected() {
    use ed25519_dalek::Signer as _;

    let w = default_world();
    let e = &w.e;
    let call = w.tip_call(&w.jar, XLM);
    let rule_ids = Vec::from_slice(e, &[w.rule_app, w.rule_token]);

    // Sign the host payload itself, as clients did before v0.8.0.
    let nonce = w.next_nonce();
    let expiration = w.ledger() + SIGNATURE_TTL;
    let invocation = w.invocation(&call);
    let payload = w.signature_payload(nonce, expiration, &invocation);
    let signature = w.session.key.sign(&payload.to_array()).to_bytes();

    let mut signers: Map<Signer, Bytes> = Map::new(e);
    signers.set(w.session.signer.clone(), Bytes::from_array(e, &signature));
    let auth_payload: Val = stellar_accounts::smart_account::AuthPayload {
        signers,
        context_rule_ids: rule_ids,
    }
    .into_val(e);

    let entry = w.entry_with_signature(nonce, expiration, invocation, w.to_scval(&auth_payload));
    // The Ed25519 verifier traps on a bad signature.
    assert_eq!(
        w.expect_auth_failure(&call, &[entry]),
        bad_signature_error()
    );
    assert_eq!(w.balance(&w.jar), 0);
}

#[test]
fn signature_cannot_be_reused_with_other_rule_ids() {
    let w = default_world();
    let e = &w.e;

    // The owner approves a call under rule 0. The digest binds [0, 0].
    let call = w.tip_call(&w.jar, XLM);
    let nonce = w.next_nonce();
    let expiration = w.ledger() + SIGNATURE_TTL;
    let invocation = w.invocation(&call);
    let payload = w.signature_payload(nonce, expiration, &invocation);
    let mut auth_payload = w.auth_payload(&payload, &[0, 0], &[&w.owner]);

    // The same signature is sent with other rule ids.
    auth_payload.context_rule_ids = Vec::from_slice(e, &[w.rule_app, w.rule_token]);
    let value: Val = auth_payload.into_val(e);

    let entry = w.entry_with_signature(nonce, expiration, invocation, w.to_scval(&value));
    // The owner is not a signer of the app rules.
    assert_eq!(
        w.expect_auth_failure(&call, &[entry]),
        contract_error(UNVALIDATED_CONTEXT)
    );
    assert_eq!(w.balance(&w.jar), 0);
}

// ---------------------------------------------------------------------
// Recipient policy install checks
// ---------------------------------------------------------------------

#[test]
fn recipient_policy_validates_install_params() {
    let w = World::bare(Setup::default());
    let e = &w.e;
    let invalid = Err(contract_error(
        RecipientPolicyError::InvalidRecipients as u32,
    ));

    let with_recipients = |recipients: Vec<Address>| {
        let params: Val = recipient_policy::RecipientParams { recipients }.into_val(e);
        let mut policies = Map::new(e);
        policies.set(w.recipient.clone(), params);
        RuleInput {
            policies,
            ..w.token_rule(&w.jar)
        }
    };

    // Empty list.
    assert_eq!(w.install(vec![e, with_recipients(Vec::new(e))]), invalid);

    // Duplicate entry.
    assert_eq!(
        w.install(vec![
            e,
            with_recipients(vec![e, w.jar.clone(), w.jar.clone()])
        ]),
        invalid
    );

    // More than the maximum.
    let mut many = Vec::new(e);
    for _ in 0..(recipient_policy::MAX_RECIPIENTS + 1) {
        many.push_back(Address::generate(e));
    }
    assert_eq!(w.install(vec![e, with_recipients(many)]), invalid);

    // Not a `CallContract` rule. The batch call refuses `Default`, so this
    // uses the stock `add_context_rule` call.
    let params: Val = recipient_policy::RecipientParams {
        recipients: vec![e, w.jar.clone()],
    }
    .into_val(e);
    let mut policies: Map<Address, Val> = Map::new(e);
    policies.set(w.recipient.clone(), params);
    let args: Vec<Val> = (
        ContextRuleType::Default,
        String::from_str(e, "second"),
        None::<u32>,
        vec![e, w.session.signer.clone()],
        policies,
    )
        .into_val(e);
    assert_eq!(
        w.owner_call("add_context_rule", args).map(|_| ()),
        Err(contract_error(
            RecipientPolicyError::OnlyCallContractAllowed as u32
        ))
    );

    assert_eq!(w.account_client().get_context_rules_count(), 1);
}

#[test]
fn recipient_policy_state_belongs_to_the_account() {
    let w = default_world();
    let e = &w.e;
    let stranger = Address::generate(e);

    // Nobody else can install, uninstall, or enforce for the account.
    let rule = w.account_client().get_context_rule(&w.rule_token);
    let params = recipient_policy::RecipientParams {
        recipients: vec![e, stranger.clone()],
    };
    assert!(w
        .recipient_client()
        .try_uninstall(&rule, &w.account)
        .is_err());
    assert!(w
        .recipient_client()
        .try_install(&params, &rule, &w.account)
        .is_err());

    assert_eq!(
        w.recipient_client()
            .get_recipients(&w.rule_token, &w.account),
        vec![e, w.jar.clone()]
    );

    // No state exists for another account or another rule.
    assert!(matches!(
        w.recipient_client().try_get_recipients(&w.rule_token, &stranger),
        Err(Ok(err)) if err == contract_error(RecipientPolicyError::NotInstalled as u32)
    ));
    assert!(matches!(
        w.recipient_client().try_get_recipients(&w.rule_app, &w.account),
        Err(Ok(err)) if err == contract_error(RecipientPolicyError::NotInstalled as u32)
    ));
}
