//! Coin Flip: a sample game for the Agent Wallet.
//!
//! The player bets on heads or tails. A win pays twice the bet from the
//! contract's own balance. The result comes from the ledger's random number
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
/// Largest bet: 2 XLM.
pub const MAX_BET: i128 = 20_000_000;

/// Errors of the coin flip.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum CoinFlipError {
    /// The bet is below `MIN_BET` or above `MAX_BET`.
    InvalidAmount = 9310,
    /// The contract can't pay a win of this size.
    BankEmpty = 9311,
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

/// Emitted for each flip.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Flipped {
    #[topic]
    pub player: Address,
    pub heads: bool,
    pub won: bool,
    pub amount: i128,
    pub payout: i128,
}

#[contract]
pub struct CoinFlip;

#[contractimpl]
impl CoinFlip {
    /// Sets the admin and the token that the game uses.
    pub fn __constructor(e: &Env, admin: Address, token: Address) {
        e.storage().instance().set(&DataKey::Admin, &admin);
        e.storage().instance().set(&DataKey::Token, &token);
    }

    /// Bets `amount` on heads (`true`) or tails (`false`). Returns the payout: twice the bet, or zero.
    pub fn flip(e: &Env, player: Address, amount: i128, heads: bool) -> i128 {
        player.require_auth();

        if !(MIN_BET..=MAX_BET).contains(&amount) {
            panic_with_error!(e, CoinFlipError::InvalidAmount);
        }

        let token = token::TokenClient::new(e, &Self::token(e));
        let this = e.current_contract_address();
        // A win pays the bet back plus the same amount from the bank.
        if token.balance(&this) < amount {
            panic_with_error!(e, CoinFlipError::BankEmpty);
        }
        token.transfer(&player, this.clone(), &amount);

        let landed_heads = e.prng().gen::<u64>() % 2 == 0;
        let won = landed_heads == heads;
        let payout = if won { amount * 2 } else { 0 };
        // The transfer runs on a loss too, with zero. Both outcomes then cost the same,
        // so a transaction sized for one outcome never fails on the other.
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

        Flipped {
            player,
            heads: landed_heads,
            won,
            amount,
            payout,
        }
        .publish(e);

        payout
    }

    /// Sends `amount` from the bank to `to`. Admin only.
    pub fn withdraw(e: &Env, to: Address, amount: i128) {
        Self::admin(e).require_auth();
        if amount <= 0 {
            panic_with_error!(e, CoinFlipError::InvalidAmount);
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

    /// What the contract holds to pay wins.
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
