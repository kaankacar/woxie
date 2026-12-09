//! Unit tests for the dice game alone. They mock authorization.
extern crate std;

use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig},
    token::{StellarAssetClient, TokenClient},
    Address, Env, Error,
};

use crate::{LuckyDice, LuckyDiceClient, LuckyDiceError, MAX_BET, MIN_BET, PAYOUT_MULTIPLE};

fn fixture(bank: i128) -> (Env, Address, Address, Address) {
    let e = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    e.mock_all_auths();
    let token = e
        .register_stellar_asset_contract_v2(Address::generate(&e))
        .address();
    let game = e.register(LuckyDice, (Address::generate(&e), token.clone()));
    let player = Address::generate(&e);
    StellarAssetClient::new(&e, &token).mint(&player, &1_000_000_000);
    if bank > 0 {
        StellarAssetClient::new(&e, &token).mint(&game, &bank);
    }
    (e, game, token, player)
}

#[test]
fn a_roll_shows_a_face_and_pays_only_on_a_hit() {
    let (e, game, token, player) = fixture(1_000_000_000);
    let client = LuckyDiceClient::new(&e, &game);
    let token = TokenClient::new(&e, &token);
    let total = token.balance(&player) + token.balance(&game);

    let mut hits = 0u32;
    for _ in 0..60 {
        let before = token.balance(&player);
        let roll = client.roll(&player, &MIN_BET, &3);
        assert!((1..=6).contains(&roll.rolled));
        let expected = if roll.rolled == 3 { MIN_BET * PAYOUT_MULTIPLE } else { 0 };
        assert_eq!(roll.payout, expected);
        assert_eq!(token.balance(&player), before - MIN_BET + roll.payout);
        hits += u32::from(roll.payout > 0);
    }
    // Sixty rolls hit the chosen face at least once and miss it at least once.
    assert!(hits > 0 && hits < 60);
    assert_eq!(token.balance(&player) + token.balance(&game), total);
    assert_eq!(client.stats(&player).plays, 60);
    assert_eq!(client.stats(&player).wins, hits);
}

#[test]
fn bad_bets_and_guesses_are_refused() {
    let (e, game, _, player) = fixture(1_000_000_000);
    let client = LuckyDiceClient::new(&e, &game);
    for amount in [0, MIN_BET - 1, MAX_BET + 1] {
        assert_eq!(
            client.try_roll(&player, &amount, &1),
            Err(Ok(Error::from_contract_error(LuckyDiceError::InvalidAmount as u32)))
        );
    }
    for guess in [0, 7] {
        assert_eq!(
            client.try_roll(&player, &MIN_BET, &guess),
            Err(Ok(Error::from_contract_error(LuckyDiceError::InvalidGuess as u32)))
        );
    }
}

#[test]
fn a_bank_that_cannot_pay_refuses_the_bet() {
    let (e, game, _, player) = fixture(MIN_BET * (PAYOUT_MULTIPLE - 1) - 1);
    let client = LuckyDiceClient::new(&e, &game);
    assert_eq!(
        client.try_roll(&player, &MIN_BET, &1),
        Err(Ok(Error::from_contract_error(LuckyDiceError::BankEmpty as u32)))
    );
}
