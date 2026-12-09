//! Daily Streak: a sample app for the Agent Wallet.
//!
//! An account checks in once per day and builds a streak. It costs nothing,
//! so it shows an agent acting for its owner with no payment at all.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env,
};

#[cfg(test)]
mod test;

const DAY_IN_LEDGERS: u32 = 17280;
const EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const TTL_THRESHOLD: u32 = EXTEND_AMOUNT - DAY_IN_LEDGERS;
const SECONDS_PER_DAY: u64 = 86_400;

/// Errors of the daily streak.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum DailyStreakError {
    /// The account already checked in today (UTC).
    AlreadyCheckedIn = 9350,
}

#[contracttype]
pub enum DataKey {
    Streak(Address),
}

/// One account's streak.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Streak {
    /// Days in a row, counting the last check-in.
    pub current: u32,
    /// The longest streak so far.
    pub best: u32,
    /// The UTC day number of the last check-in. Zero when there is none.
    pub last_day: u64,
}

/// Emitted for each check-in.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CheckedIn {
    #[topic]
    pub player: Address,
    pub current: u32,
    pub best: u32,
}

#[contract]
pub struct DailyStreak;

#[contractimpl]
impl DailyStreak {
    /// Checks `player` in for today (UTC). Returns the streak in days.
    pub fn check_in(e: &Env, player: Address) -> u32 {
        player.require_auth();

        let today = e.ledger().timestamp() / SECONDS_PER_DAY;
        let key = DataKey::Streak(player.clone());
        let mut streak: Streak = e.storage().persistent().get(&key).unwrap_or_default();

        if streak.current > 0 && streak.last_day == today {
            panic_with_error!(e, DailyStreakError::AlreadyCheckedIn);
        }
        // A check-in on the next day continues the streak. A gap starts it again.
        streak.current = if streak.current > 0 && streak.last_day + 1 == today {
            streak.current + 1
        } else {
            1
        };
        streak.best = streak.best.max(streak.current);
        streak.last_day = today;

        e.storage().persistent().set(&key, &streak);
        e.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, EXTEND_AMOUNT);
        e.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, EXTEND_AMOUNT);

        CheckedIn {
            player,
            current: streak.current,
            best: streak.best,
        }
        .publish(e);
        streak.current
    }

    /// One account's streak. A streak that missed a day reads as broken: `current` is zero.
    pub fn streak_of(e: &Env, player: Address) -> Streak {
        let mut streak: Streak = e
            .storage()
            .persistent()
            .get(&DataKey::Streak(player))
            .unwrap_or_default();
        let today = e.ledger().timestamp() / SECONDS_PER_DAY;
        if streak.current > 0 && streak.last_day + 1 < today {
            streak.current = 0;
        }
        streak
    }
}
