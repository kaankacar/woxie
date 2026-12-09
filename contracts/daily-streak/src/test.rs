//! Unit tests for the daily streak alone. They mock authorization.
extern crate std;

use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, Ledger},
    Address, Env, Error,
};

use crate::{DailyStreak, DailyStreakClient, DailyStreakError};

const DAY: u64 = 86_400;

fn fixture() -> (Env, Address, Address) {
    let e = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    e.mock_all_auths();
    e.ledger().set_timestamp(100 * DAY + 3_600);
    let contract = e.register(DailyStreak, ());
    let player = Address::generate(&e);
    (e, contract, player)
}

#[test]
fn a_check_in_each_day_builds_the_streak() {
    let (e, contract, player) = fixture();
    let client = DailyStreakClient::new(&e, &contract);

    assert_eq!(client.check_in(&player), 1);
    e.ledger().set_timestamp(101 * DAY + 60);
    assert_eq!(client.check_in(&player), 2);
    e.ledger().set_timestamp(102 * DAY + 80_000);
    assert_eq!(client.check_in(&player), 3);

    let streak = client.streak_of(&player);
    assert_eq!((streak.current, streak.best), (3, 3));
}

#[test]
fn a_second_check_in_on_the_same_day_is_refused() {
    let (e, contract, player) = fixture();
    let client = DailyStreakClient::new(&e, &contract);
    client.check_in(&player);
    e.ledger().set_timestamp(100 * DAY + 80_000);
    assert_eq!(
        client.try_check_in(&player),
        Err(Ok(Error::from_contract_error(DailyStreakError::AlreadyCheckedIn as u32)))
    );
}

#[test]
fn a_missed_day_breaks_the_streak_but_keeps_the_best() {
    let (e, contract, player) = fixture();
    let client = DailyStreakClient::new(&e, &contract);
    client.check_in(&player);
    e.ledger().set_timestamp(101 * DAY);
    client.check_in(&player);

    e.ledger().set_timestamp(104 * DAY);
    assert_eq!(client.streak_of(&player).current, 0);
    assert_eq!(client.check_in(&player), 1);
    let streak = client.streak_of(&player);
    assert_eq!((streak.current, streak.best), (1, 2));
}
