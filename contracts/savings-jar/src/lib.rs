//! Savings Jar: a sample app for the Agent Wallet.
//!
//! Each account can set money aside and take it back. The jar only ever pays
//! an account its own savings, so an agent that can call it can't lose funds.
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

/// Errors of the savings jar.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum SavingsJarError {
    /// The amount is zero or negative.
    InvalidAmount = 9330,
    /// The account has saved less than it asks for.
    InsufficientSavings = 9331,
}

#[contracttype]
pub enum DataKey {
    Token,
    Total,
    Saved(Address),
}

/// Emitted when savings change. `amount` is negative for a withdrawal.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Saved {
    #[topic]
    pub owner: Address,
    pub amount: i128,
    pub balance: i128,
}

#[contract]
pub struct SavingsJar;

#[contractimpl]
impl SavingsJar {
    /// Sets the token that the jar holds.
    pub fn __constructor(e: &Env, token: Address) {
        e.storage().instance().set(&DataKey::Token, &token);
        e.storage().instance().set(&DataKey::Total, &0i128);
    }

    /// Moves `amount` from `owner` into the jar. Returns the owner's savings.
    pub fn deposit(e: &Env, owner: Address, amount: i128) -> i128 {
        owner.require_auth();
        if amount <= 0 {
            panic_with_error!(e, SavingsJarError::InvalidAmount);
        }
        token::TokenClient::new(e, &Self::token(e)).transfer(&owner, e.current_contract_address(), &amount);
        Self::change(e, owner, amount)
    }

    /// Moves `amount` of the owner's savings back to `owner`. Returns what is left.
    pub fn withdraw(e: &Env, owner: Address, amount: i128) -> i128 {
        owner.require_auth();
        if amount <= 0 {
            panic_with_error!(e, SavingsJarError::InvalidAmount);
        }
        if Self::balance_of(e, owner.clone()) < amount {
            panic_with_error!(e, SavingsJarError::InsufficientSavings);
        }
        token::TokenClient::new(e, &Self::token(e)).transfer(&e.current_contract_address(), owner.clone(), &amount);
        Self::change(e, owner, -amount)
    }

    /// What one account has saved.
    pub fn balance_of(e: &Env, owner: Address) -> i128 {
        e.storage()
            .persistent()
            .get(&DataKey::Saved(owner))
            .unwrap_or(0)
    }

    /// What all accounts have saved.
    pub fn total(e: &Env) -> i128 {
        e.storage().instance().get(&DataKey::Total).unwrap_or(0)
    }

    /// The token that the jar holds.
    pub fn token(e: &Env) -> Address {
        e.storage()
            .instance()
            .get(&DataKey::Token)
            .expect("token is set in the constructor")
    }

    fn change(e: &Env, owner: Address, amount: i128) -> i128 {
        let key = DataKey::Saved(owner.clone());
        let balance = Self::balance_of(e, owner.clone()) + amount;
        e.storage().persistent().set(&key, &balance);
        e.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, EXTEND_AMOUNT);
        e.storage()
            .instance()
            .set(&DataKey::Total, &(Self::total(e) + amount));
        e.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, EXTEND_AMOUNT);
        Saved {
            owner,
            amount,
            balance,
        }
        .publish(e);
        balance
    }
}
