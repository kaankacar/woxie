//! Golden encodings for the JS client.
//!
//! The test builds the values that the client must encode by hand and
//! compares their XDR with `fixtures/encoding_vectors.json`. A client can
//! load the same file and check its own encoders against it.
//!
//! Run with `UPDATE_VECTORS=1` to write the file again after a type change.

mod common;

use agent_account::RuleInput;
use common::*;
use ed25519_dalek::{Signer as _, SigningKey};
use recipient_policy::RecipientParams;
use soroban_sdk::{
    map,
    testutils::EnvTestConfig,
    vec,
    xdr::{Hash, Limits, ScAddress, ScVal, WriteXdr},
    Address, Bytes, BytesN, Env, IntoVal, Map, String, TryFromVal, Val, Vec,
};
use stellar_accounts::{
    policies::spending_limit::SpendingLimitAccountParams,
    smart_account::{AuthDigestPreimage, AuthPayload, ContextRuleType, Signer},
};

const VECTORS_FILE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/fixtures/encoding_vectors.json"
);

fn contract(e: &Env, byte: u8) -> Address {
    Address::try_from_val(
        e,
        &ScVal::Address(ScAddress::Contract(Hash([byte; 32]).into())),
    )
    .unwrap()
}

fn hex(bytes: &[u8]) -> std::string::String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn xdr_hex<T: IntoVal<Env, Val>>(e: &Env, value: T) -> std::string::String {
    let scval = ScVal::try_from_val(e, &value.into_val(e)).unwrap();
    hex(&scval.to_xdr(Limits::none()).unwrap())
}

fn strkey(address: &Address) -> std::string::String {
    address.to_string().to_string()
}

#[test]
fn encoding_vectors_match_the_fixture() {
    let e = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });

    let account = contract(&e, 0xA1);
    let app = contract(&e, 0xB2);
    let token = contract(&e, 0xC3);
    let verifier = contract(&e, 0xD4);
    let spending_policy = contract(&e, 0xE5);
    let recipient_policy = contract(&e, 0xF6);

    let session_key = SigningKey::from_bytes(&[2u8; 32]);
    let session_public = session_key.verifying_key().to_bytes();
    let session = Signer::External(verifier.clone(), Bytes::from_array(&e, &session_public));
    let valid_until = 519_400u32;

    let app_rule = RuleInput {
        context_type: ContextRuleType::CallContract(app.clone()),
        name: String::from_str(&e, "tipjar"),
        policies: Map::new(&e),
        signers: vec![&e, session.clone()],
        valid_until: Some(valid_until),
    };

    let limit_params = SpendingLimitAccountParams {
        spending_limit: 100_000_000,
        period_ledgers: 518_400,
    };
    let recipient_params = RecipientParams {
        recipients: vec![&e, app.clone()],
    };
    let limit_val: Val = limit_params.into_val(&e);
    let recipient_val: Val = recipient_params.clone().into_val(&e);
    let token_rule = RuleInput {
        context_type: ContextRuleType::CallContract(token.clone()),
        name: String::from_str(&e, "tipjar:xlm"),
        policies: map![
            &e,
            (spending_policy.clone(), limit_val),
            (recipient_policy.clone(), recipient_val)
        ],
        signers: vec![&e, session.clone()],
        valid_until: Some(valid_until),
    };

    let rules: Vec<RuleInput> = vec![&e, app_rule.clone(), token_rule.clone()];

    let signature_payload = BytesN::from_array(&e, &[0x11u8; 32]);
    let rule_ids: Vec<u32> = vec![&e, 1u32, 2u32];
    let preimage = AuthDigestPreimage {
        account: account.clone(),
        signature_payload: signature_payload.clone(),
        context_rule_ids: rule_ids.clone(),
    };
    let digest = preimage.digest(&e);
    let signature = session_key.sign(&digest.to_array()).to_bytes();
    let auth_payload = AuthPayload {
        signers: map![&e, (session.clone(), Bytes::from_array(&e, &signature))],
        context_rule_ids: rule_ids.clone(),
    };

    let lines = [
        ("account", strkey(&account)),
        ("app", strkey(&app)),
        ("token", strkey(&token)),
        ("verifier", strkey(&verifier)),
        ("spending_limit_policy", strkey(&spending_policy)),
        ("recipient_policy", strkey(&recipient_policy)),
        ("session_secret_seed_hex", hex(&[2u8; 32])),
        ("session_public_key_hex", hex(&session_public)),
        ("valid_until", valid_until.to_string()),
        ("spending_limit", "100000000".into()),
        ("period_ledgers", "518400".into()),
        ("signer_scval_xdr_hex", xdr_hex(&e, session.clone())),
        (
            "spending_limit_params_scval_xdr_hex",
            xdr_hex(
                &e,
                SpendingLimitAccountParams {
                    spending_limit: 100_000_000,
                    period_ledgers: 518_400,
                },
            ),
        ),
        (
            "recipient_params_scval_xdr_hex",
            xdr_hex(&e, recipient_params),
        ),
        ("app_rule_input_scval_xdr_hex", xdr_hex(&e, app_rule)),
        ("token_rule_input_scval_xdr_hex", xdr_hex(&e, token_rule)),
        ("add_context_rules_arg_scval_xdr_hex", xdr_hex(&e, rules)),
        (
            "remove_context_rules_arg_scval_xdr_hex",
            xdr_hex(&e, rule_ids.clone()),
        ),
        ("signature_payload_hex", hex(&signature_payload.to_array())),
        ("context_rule_ids", "[1, 2]".into()),
        ("auth_digest_preimage_scval_xdr_hex", xdr_hex(&e, preimage)),
        ("auth_digest_hex", hex(&digest.to_array())),
        ("session_signature_hex", hex(&signature)),
        ("auth_payload_scval_xdr_hex", xdr_hex(&e, auth_payload)),
    ];

    let mut json = std::string::String::from("{\n");
    for (i, (key, value)) in lines.iter().enumerate() {
        let comma = if i + 1 == lines.len() { "" } else { "," };
        json.push_str(&format!("  \"{key}\": \"{value}\"{comma}\n"));
    }
    json.push_str("}\n");

    if std::env::var("UPDATE_VECTORS").is_ok() {
        std::fs::write(VECTORS_FILE, &json).unwrap();
    }
    let expected = std::fs::read_to_string(VECTORS_FILE)
        .expect("fixtures/encoding_vectors.json is missing. Run with UPDATE_VECTORS=1.");
    assert_eq!(
        json, expected,
        "encodings changed. Run with UPDATE_VECTORS=1 and review the diff."
    );

    // The session key is one of the keys the other tests use.
    let _ = (wasm_mode(), XLM);
}
