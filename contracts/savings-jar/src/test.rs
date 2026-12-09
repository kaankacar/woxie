//! Unit tests for the savings jar alone. They mock authorization.
extern crate std;

use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig},
    token::{StellarAssetClient, TokenClient},
    Address, Env, Error,
};

use crate::{SavingsJar, SavingsJarClient, SavingsJarError};

fn fixture() -> (Env, Address, Address, Address) {
    let e = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    e.mock_all_auths();
    let token = e
        .register_stellar_asset_contract_v2(Address::generate(&e))
        .address();
    let jar = e.register(SavingsJar, (token.clone(),));
    let owner = Address::generate(&e);
    StellarAssetClient::new(&e, &token).mint(&owner, &1_000);
    (e, jar, token, owner)
}

#[test]
fn savings_go_in_and_come_back_to_the_same_account() {
    let (e, jar, token, owner) = fixture();
    let client = SavingsJarClient::new(&e, &jar);
    let token = TokenClient::new(&e, &token);

    assert_eq!(client.deposit(&owner, &300), 300);
    assert_eq!(client.deposit(&owner, &200), 500);
    assert_eq!(token.balance(&owner), 500);
    assert_eq!(client.total(), 500);

    assert_eq!(client.withdraw(&owner, &120), 380);
    assert_eq!(token.balance(&owner), 620);
    assert_eq!(client.balance_of(&owner), 380);
    assert_eq!(client.total(), 380);
}

#[test]
fn an_account_cannot_take_more_than_it_saved() {
    let (e, jar, token, owner) = fixture();
    let client = SavingsJarClient::new(&e, &jar);
    let other = Address::generate(&e);
    StellarAssetClient::new(&e, &token).mint(&other, &1_000);
    client.deposit(&owner, &100);
    client.deposit(&other, &900);

    assert_eq!(
        client.try_withdraw(&owner, &101),
        Err(Ok(Error::from_contract_error(SavingsJarError::InsufficientSavings as u32)))
    );
    assert_eq!(client.balance_of(&other), 900);
}

#[test]
fn zero_and_negative_amounts_are_refused() {
    let (e, jar, _, owner) = fixture();
    let client = SavingsJarClient::new(&e, &jar);
    for amount in [0, -5] {
        assert_eq!(
            client.try_deposit(&owner, &amount),
            Err(Ok(Error::from_contract_error(SavingsJarError::InvalidAmount as u32)))
        );
        assert_eq!(
            client.try_withdraw(&owner, &amount),
            Err(Ok(Error::from_contract_error(SavingsJarError::InvalidAmount as u32)))
        );
    }
}
