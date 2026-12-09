//! Tip Jar: the sample app for the Agent Wallet.
//!
//! `tip` pulls tokens from the tipper into the jar. The tipper must authorize
//! two calls: `tip` on this contract and the nested `transfer` on the token.
//! A smart account therefore needs one rule for the jar and one for the token.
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

/// Errors of the tip jar.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum TipJarError {
    /// The amount is zero or negative.
    InvalidAmount = 9300,
}

#[contracttype]
pub enum DataKey {
    Admin,
    Token,
    Total,
    Tips(Address),
}

/// Emitted for each tip.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Tip {
    #[topic]
    pub from: Address,
    pub amount: i128,
    pub total: i128,
}

/// Emitted when the admin withdraws tips.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdraw {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contract]
pub struct TipJar;

#[contractimpl]
impl TipJar {
    /// Sets the admin and the token that the jar accepts.
    pub fn __constructor(e: &Env, admin: Address, token: Address) {
        e.storage().instance().set(&DataKey::Admin, &admin);
        e.storage().instance().set(&DataKey::Token, &token);
        e.storage().instance().set(&DataKey::Total, &0i128);
    }

    /// Moves `amount` of the token from `from` into the jar.
    pub fn tip(e: &Env, from: Address, amount: i128) {
        from.require_auth();

        if amount <= 0 {
            panic_with_error!(e, TipJarError::InvalidAmount);
        }

        let token = Self::token(e);
        token::TokenClient::new(e, &token).transfer(&from, e.current_contract_address(), &amount);

        let total = Self::total(e) + amount;
        e.storage().instance().set(&DataKey::Total, &total);

        let key = DataKey::Tips(from.clone());
        let tipped: i128 = e.storage().persistent().get(&key).unwrap_or(0);
        e.storage().persistent().set(&key, &(tipped + amount));
        e.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, EXTEND_AMOUNT);
        e.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, EXTEND_AMOUNT);

        Tip {
            from,
            amount,
            total,
        }
        .publish(e);
    }

    /// Sends `amount` of the token from the jar to `to`. Admin only.
    pub fn withdraw(e: &Env, to: Address, amount: i128) {
        Self::admin(e).require_auth();

        if amount <= 0 {
            panic_with_error!(e, TipJarError::InvalidAmount);
        }

        let token = Self::token(e);
        token::TokenClient::new(e, &token).transfer(&e.current_contract_address(), &to, &amount);

        Withdraw { to, amount }.publish(e);
    }

    /// Total amount tipped since deployment.
    pub fn total(e: &Env) -> i128 {
        e.storage().instance().get(&DataKey::Total).unwrap_or(0)
    }

    /// Total amount tipped by one address.
    pub fn tips_of(e: &Env, addr: Address) -> i128 {
        e.storage()
            .persistent()
            .get(&DataKey::Tips(addr))
            .unwrap_or(0)
    }

    /// The token that the jar accepts.
    pub fn token(e: &Env) -> Address {
        e.storage()
            .instance()
            .get(&DataKey::Token)
            .expect("token is set in the constructor")
    }

    /// The admin that can withdraw.
    pub fn admin(e: &Env) -> Address {
        e.storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("admin is set in the constructor")
    }
}
