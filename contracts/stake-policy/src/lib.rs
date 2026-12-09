//! Stake policy for OpenZeppelin smart accounts.
//!
//! Install it alone on a `CallContract(token)` rule. It lets the rule's signers
//! do one thing with that token: `burn` from the smart account, up to a limit in
//! a rolling window of ledgers. Transfers, approvals, and every other call are
//! refused, so the token can't be moved to anyone.
//!
//! KALE Farm burns the stake inside `plant` and pays it back at `harvest`. With
//! this policy an agent can stake KALE without the power to send it anywhere.
//!
//! Known limit: a policy sees only its own call. A `burn` that is not part of a
//! `plant` also passes, within the same limit. It destroys tokens; it can't move
//! them.
//!
//! One deployed policy serves many accounts. State is keyed by
//! `(smart_account, context_rule_id)`.
#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    symbol_short, Address, Env, TryFromVal, Vec,
};
use stellar_accounts::{
    policies::Policy,
    smart_account::{ContextRule, ContextRuleType, Signer},
};

const DAY_IN_LEDGERS: u32 = 17280;
/// The longest rolling window: 30 days.
pub const MAX_PERIOD_LEDGERS: u32 = 30 * DAY_IN_LEDGERS;
/// Most burns kept in the window. One a block for a day is 288.
pub const MAX_HISTORY: u32 = 400;
/// The policy extends its entry to this TTL when it reads the entry.
pub const STAKE_POLICY_EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
/// The policy extends its entry when the TTL is below this value.
pub const STAKE_POLICY_TTL_THRESHOLD: u32 = STAKE_POLICY_EXTEND_AMOUNT - DAY_IN_LEDGERS;

/// Install parameters.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct StakeParams {
    /// Most token units that can be burned in one window.
    pub limit: i128,
    /// Length of the rolling window, in ledgers.
    pub period_ledgers: u32,
}

/// One burn in the window.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Burn {
    pub ledger: u32,
    pub amount: i128,
}

/// What the policy stores for one account and rule.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct StakeState {
    pub limit: i128,
    pub period_ledgers: u32,
    pub history: Vec<Burn>,
}

/// Errors of the stake policy.
///
/// OpenZeppelin policy errors use 3200 to 3227 and the recipient policy uses
/// 9200 to 9205. These codes do not overlap.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum StakePolicyError {
    /// The policy is not installed for this account and rule.
    NotInstalled = 9400,
    /// The policy is already installed for this account and rule.
    AlreadyInstalled = 9401,
    /// The limit or the window is out of range.
    InvalidParams = 9402,
    /// The rule is not a `CallContract` rule.
    OnlyCallContractAllowed = 9403,
    /// The call is not a `burn` from the smart account with a positive amount.
    NotAllowed = 9404,
    /// The burn goes over the limit of the window.
    StakeLimitExceeded = 9405,
    /// Too many burns in the window.
    HistoryFull = 9406,
}

#[contracttype]
pub enum StakePolicyStorageKey {
    AccountContext(Address, u32),
}

/// Emitted when the policy is installed for an account and rule.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StakePolicyInstalled {
    #[topic]
    pub smart_account: Address,
    pub context_rule_id: u32,
    pub limit: i128,
    pub period_ledgers: u32,
}

/// Emitted when the policy is removed for an account and rule.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StakePolicyUninstalled {
    #[topic]
    pub smart_account: Address,
    pub context_rule_id: u32,
}

#[contract]
pub struct StakePolicy;

#[contractimpl]
impl Policy for StakePolicy {
    type AccountParams = StakeParams;

    /// Passes only for `burn(from = smart_account, amount)` within the limit.
    /// Records the burn.
    fn enforce(
        e: &Env,
        context: Context,
        _authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();

        let key = StakePolicyStorageKey::AccountContext(smart_account.clone(), context_rule.id);
        let mut state = read_state(e, &key);

        let Context::Contract(ContractContext { fn_name, args, .. }) = context else {
            panic_with_error!(e, StakePolicyError::NotAllowed)
        };
        if fn_name != symbol_short!("burn") {
            panic_with_error!(e, StakePolicyError::NotAllowed)
        }
        let from = args.get(0).and_then(|v| Address::try_from_val(e, &v).ok());
        if from != Some(smart_account) {
            panic_with_error!(e, StakePolicyError::NotAllowed)
        }
        let amount = args
            .get(1)
            .and_then(|v| i128::try_from_val(e, &v).ok())
            .unwrap_or(0);
        if amount <= 0 {
            panic_with_error!(e, StakePolicyError::NotAllowed)
        }

        // Keep only the burns inside the window.
        let now = e.ledger().sequence();
        let window_start = now.saturating_sub(state.period_ledgers);
        let mut kept = Vec::new(e);
        let mut spent: i128 = 0;
        for burn in state.history.iter() {
            if burn.ledger > window_start {
                spent += burn.amount;
                kept.push_back(burn);
            }
        }
        if spent.checked_add(amount).map_or(true, |total| total > state.limit) {
            panic_with_error!(e, StakePolicyError::StakeLimitExceeded)
        }
        if kept.len() >= MAX_HISTORY {
            panic_with_error!(e, StakePolicyError::HistoryFull)
        }
        kept.push_back(Burn { ledger: now, amount });
        state.history = kept;
        e.storage().persistent().set(&key, &state);
    }

    /// Stores the limit for the rule.
    fn install(e: &Env, install_params: Self::AccountParams, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();

        if !matches!(context_rule.context_type, ContextRuleType::CallContract(_)) {
            panic_with_error!(e, StakePolicyError::OnlyCallContractAllowed)
        }
        let StakeParams { limit, period_ledgers } = install_params;
        if limit <= 0 || period_ledgers == 0 || period_ledgers > MAX_PERIOD_LEDGERS {
            panic_with_error!(e, StakePolicyError::InvalidParams)
        }

        let key = StakePolicyStorageKey::AccountContext(smart_account.clone(), context_rule.id);
        if e.storage().persistent().has(&key) {
            panic_with_error!(e, StakePolicyError::AlreadyInstalled)
        }
        e.storage().persistent().set(
            &key,
            &StakeState {
                limit,
                period_ledgers,
                history: Vec::new(e),
            },
        );

        StakePolicyInstalled {
            smart_account,
            context_rule_id: context_rule.id,
            limit,
            period_ledgers,
        }
        .publish(e);
    }

    /// Removes the stored state for the rule.
    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();

        let key = StakePolicyStorageKey::AccountContext(smart_account.clone(), context_rule.id);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(e, StakePolicyError::NotInstalled)
        }
        e.storage().persistent().remove(&key);

        StakePolicyUninstalled {
            smart_account,
            context_rule_id: context_rule.id,
        }
        .publish(e);
    }
}

#[contractimpl]
impl StakePolicy {
    /// The limit, the window, and the burns still inside it.
    pub fn get_stake_data(e: Env, context_rule_id: u32, smart_account: Address) -> StakeState {
        read_state(&e, &StakePolicyStorageKey::AccountContext(smart_account, context_rule_id))
    }

    /// What can still be burned in the current window.
    pub fn remaining(e: Env, context_rule_id: u32, smart_account: Address) -> i128 {
        let state = read_state(&e, &StakePolicyStorageKey::AccountContext(smart_account, context_rule_id));
        let window_start = e.ledger().sequence().saturating_sub(state.period_ledgers);
        let spent: i128 = state
            .history
            .iter()
            .filter(|burn| burn.ledger > window_start)
            .map(|burn| burn.amount)
            .sum();
        (state.limit - spent).max(0)
    }
}

fn read_state(e: &Env, key: &StakePolicyStorageKey) -> StakeState {
    let state: StakeState = e
        .storage()
        .persistent()
        .get(key)
        .unwrap_or_else(|| panic_with_error!(e, StakePolicyError::NotInstalled));
    e.storage()
        .persistent()
        .extend_ttl(key, STAKE_POLICY_TTL_THRESHOLD, STAKE_POLICY_EXTEND_AMOUNT);
    state
}
