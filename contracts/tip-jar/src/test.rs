//! Unit tests for the tip jar alone. They mock authorization, because the
//! jar has no rules of its own. The account rules are tested in the
//! `agent-wallet-tests` crate with real signatures.
extern crate std;

use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig},
    token::{StellarAssetClient, TokenClient},
    Address, Env, Error,
};

use crate::{TipJar, TipJarClient, TipJarError};

struct Fixture {
    e: Env,
    jar: Address,
    token: Address,
    admin: Address,
    tipper: Address,
}

fn fixture() -> Fixture {
    let e = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    e.mock_all_auths();

    let admin = Address::generate(&e);
    let tipper = Address::generate(&e);
    let token = e
        .register_stellar_asset_contract_v2(Address::generate(&e))
        .address();
    let jar = e.register(TipJar, (admin.clone(), token.clone()));
    StellarAssetClient::new(&e, &token).mint(&tipper, &1_000);

    Fixture {
        e,
        jar,
        token,
        admin,
        tipper,
    }
}

#[test]
fn tip_moves_tokens_and_counts_them() {
    let f = fixture();
    let jar = TipJarClient::new(&f.e, &f.jar);
    let token = TokenClient::new(&f.e, &f.token);

    jar.tip(&f.tipper, &300);
    jar.tip(&f.tipper, &200);

    assert_eq!(token.balance(&f.jar), 500);
    assert_eq!(token.balance(&f.tipper), 500);
    assert_eq!(jar.total(), 500);
    assert_eq!(jar.tips_of(&f.tipper), 500);
    assert_eq!(jar.tips_of(&f.admin), 0);
    assert_eq!(jar.token(), f.token);
    assert_eq!(jar.admin(), f.admin);
}

#[test]
fn tip_refuses_zero_and_negative_amounts() {
    let f = fixture();
    let jar = TipJarClient::new(&f.e, &f.jar);
    let invalid = Err(Ok(Error::from_contract_error(
        TipJarError::InvalidAmount as u32,
    )));

    assert_eq!(jar.try_tip(&f.tipper, &0), invalid);
    assert_eq!(jar.try_tip(&f.tipper, &-5), invalid);
    assert_eq!(jar.total(), 0);
}

#[test]
fn admin_withdraws_tips() {
    let f = fixture();
    let jar = TipJarClient::new(&f.e, &f.jar);
    let token = TokenClient::new(&f.e, &f.token);

    jar.tip(&f.tipper, &400);
    jar.withdraw(&f.admin, &150);

    assert_eq!(token.balance(&f.admin), 150);
    assert_eq!(token.balance(&f.jar), 250);
    // `total` counts tips received. A withdrawal does not change it.
    assert_eq!(jar.total(), 400);
}

#[test]
fn withdraw_needs_the_admin() {
    let f = fixture();
    let jar = TipJarClient::new(&f.e, &f.jar);
    jar.tip(&f.tipper, &400);

    // Enforcing mode with no authorization entries.
    f.e.set_auths(&[]);
    assert!(jar.try_withdraw(&f.tipper, &100).is_err());
    assert_eq!(TokenClient::new(&f.e, &f.token).balance(&f.jar), 400);
}
