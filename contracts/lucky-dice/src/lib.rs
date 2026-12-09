//! Lucky Dice: a sample game for the Agent Wallet.
//!
//! The player bets on one face of a die. A hit pays five times the bet from
//! the contract's own balance. The roll comes from the ledger's random number
//! source, which is fine for a testnet toy and not for real stakes.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, Env,
};

#[cfg(test)]
mod test;

const DAY_IN_LEDGERS: u32 = 17280;
const EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const TTL_THRESHOLD: u32 = EXTEND_AMOUNT - DAY_IN_LEDGERS;

/// Smallest bet: 0.1 XLM.
pub const MIN_BET: i128 = 1_000_000;
/// Largest bet: 1 XLM.
pub const MAX_BET: i128 = 10_000_000;
/// A hit pays the bet times this.
pub const PAYOUT_MULTIPLE: i128 = 5;

/// Errors of the dice game.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum LuckyDiceError {
    /// The bet is below `MIN_BET` or above `MAX_BET`.
    InvalidAmount = 9320,
    /// The guess is not a face of the die (1 to 6).
    InvalidGuess = 9321,
    /// The contract can't pay a hit of this size.
    BankEmpty = 9322,
}

#[contracttype]
pub enum DataKey {
    Admin,
    Token,
    Stats(Address),
}

/// One player's record.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Stats {
    pub plays: u32,
    pub wins: u32,
    /// Winnings minus bets.
    pub net: i128,
}

/// The outcome of one roll.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Roll {
    /// The face the die showed, 1 to 6.
    pub rolled: u32,
    /// Five times the bet on a hit, else zero.
    pub payout: i128,
}

/// Emitted for each roll.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rolled {
    #[topic]
    pub player: Address,
    pub guess: u32,
    pub rolled: u32,
    pub amount: i128,
    pub payout: i128,
}

#[contract]
pub struct LuckyDice;

#[contractimpl]
impl LuckyDice {
    /// Sets the admin and the token that the game uses.
    pub fn __constructor(e: &Env, admin: Address, token: Address) {
        e.storage().instance().set(&DataKey::Admin, &admin);
        e.storage().instance().set(&DataKey::Token, &token);
    }

    /// Bets `amount` that the die shows `guess` (1 to 6). Returns the face and the payout.
    pub fn roll(e: &Env, player: Address, amount: i128, guess: u32) -> Roll {
        player.require_auth();

        if !(MIN_BET..=MAX_BET).contains(&amount) {
            panic_with_error!(e, LuckyDiceError::InvalidAmount);
        }
        if !(1..=6).contains(&guess) {
            panic_with_error!(e, LuckyDiceError::InvalidGuess);
        }

        let token = token::TokenClient::new(e, &Self::token(e));
        let this = e.current_contract_address();
        // A hit pays the bet back plus four times the bet from the bank.
        if token.balance(&this) < amount * (PAYOUT_MULTIPLE - 1) {
            panic_with_error!(e, LuckyDiceError::BankEmpty);
        }
        token.transfer(&player, this.clone(), &amount);

        let rolled = e.prng().gen_range::<u64>(1..=6) as u32;
        let won = rolled == guess;
        let payout = if won { amount * PAYOUT_MULTIPLE } else { 0 };
        // The transfer runs on a miss too, with zero, so both outcomes cost the same.
        token.transfer(&this, player.clone(), &payout);

        let key = DataKey::Stats(player.clone());
        let mut stats: Stats = e.storage().persistent().get(&key).unwrap_or_default();
        stats.plays += 1;
        stats.wins += u32::from(won);
        stats.net += payout - amount;
        e.storage().persistent().set(&key, &stats);
        e.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, EXTEND_AMOUNT);
        e.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, EXTEND_AMOUNT);

        Rolled {
            player,
            guess,
            rolled,
            amount,
            payout,
        }
        .publish(e);

        Roll { rolled, payout }
    }

    /// Sends `amount` from the bank to `to`. Admin only.
    pub fn withdraw(e: &Env, to: Address, amount: i128) {
        Self::admin(e).require_auth();
        if amount <= 0 {
            panic_with_error!(e, LuckyDiceError::InvalidAmount);
        }
        token::TokenClient::new(e, &Self::token(e)).transfer(&e.current_contract_address(), to, &amount);
    }

    /// One player's plays, wins, and net result.
    pub fn stats(e: &Env, player: Address) -> Stats {
        e.storage()
            .persistent()
            .get(&DataKey::Stats(player))
            .unwrap_or_default()
    }

    /// What the contract holds to pay hits.
    pub fn bank(e: &Env) -> i128 {
        token::TokenClient::new(e, &Self::token(e)).balance(&e.current_contract_address())
    }

    /// The token that the game uses.
    pub fn token(e: &Env) -> Address {
        e.storage()
            .instance()
            .get(&DataKey::Token)
            .expect("token is set in the constructor")
    }

    /// The admin that can withdraw from the bank.
    pub fn admin(e: &Env) -> Address {
        e.storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("admin is set in the constructor")
    }
}
