//! Unit tests for the coin flip alone. They mock authorization.
extern crate std;

use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig},
    token::{StellarAssetClient, TokenClient},
    Address, Env, Error,
};

use crate::{CoinFlip, CoinFlipClient, CoinFlipError, MAX_BET, MIN_BET};

struct Fixture {
    e: Env,
    game: Address,
    token: Address,
    player: Address,
}

fn fixture(bank: i128) -> Fixture {
    let e = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    e.mock_all_auths();

    let token = e
        .register_stellar_asset_contract_v2(Address::generate(&e))
        .address();
    let game = e.register(CoinFlip, (Address::generate(&e), token.clone()));
    let player = Address::generate(&e);
    StellarAssetClient::new(&e, &token).mint(&player, &1_000_000_000);
    if bank > 0 {
        StellarAssetClient::new(&e, &token).mint(&game, &bank);
    }

    Fixture {
        e,
        game,
        token,
        player,
    }
}

#[test]
fn every_flip_pays_zero_or_double_and_money_is_conserved() {
    let f = fixture(1_000_000_000);
    let client = CoinFlipClient::new(&f.e, &f.game);
    let token = TokenClient::new(&f.e, &f.token);
    let total = token.balance(&f.player) + token.balance(&f.game);

    let (mut wins, mut losses) = (0u32, 0u32);
    for round in 0..40 {
        let before = token.balance(&f.player);
        let payout = client.flip(&f.player, &MIN_BET, &(round % 2 == 0));
        assert!(payout == 0 || payout == MIN_BET * 2);
        assert_eq!(token.balance(&f.player), before - MIN_BET + payout);
        if payout > 0 {
            wins += 1;
        } else {
            losses += 1;
        }
    }
    // Forty flips land on both sides.
    assert!(wins > 0 && losses > 0);
    assert_eq!(token.balance(&f.player) + token.balance(&f.game), total);

    let stats = client.stats(&f.player);
    assert_eq!(stats.plays, 40);
    assert_eq!(stats.wins, wins);
    assert_eq!(stats.net, token.balance(&f.player) - 1_000_000_000);
}

#[test]
fn bets_outside_the_range_are_refused() {
    let f = fixture(1_000_000_000);
    let client = CoinFlipClient::new(&f.e, &f.game);
    for amount in [0, -1, MIN_BET - 1, MAX_BET + 1] {
        assert_eq!(
            client.try_flip(&f.player, &amount, &true),
            Err(Ok(Error::from_contract_error(CoinFlipError::InvalidAmount as u32)))
        );
    }
}

#[test]
fn a_bank_that_cannot_pay_refuses_the_bet() {
    let f = fixture(MIN_BET - 1);
    let client = CoinFlipClient::new(&f.e, &f.game);
    assert_eq!(
        client.try_flip(&f.player, &MIN_BET, &true),
        Err(Ok(Error::from_contract_error(CoinFlipError::BankEmpty as u32)))
    );
    assert_eq!(TokenClient::new(&f.e, &f.token).balance(&f.player), 1_000_000_000);
}
