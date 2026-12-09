//! Recipient allowlist policy for OpenZeppelin smart accounts.
//!
//! Install it on a `CallContract(token)` rule next to the OpenZeppelin
//! spending-limit policy. The spending-limit policy caps the amount. This
//! policy fixes where the tokens can go: only `transfer` calls from the smart
//! account to an allowed recipient pass.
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

/// Maximum number of recipients for one rule.
pub const MAX_RECIPIENTS: u32 = 10;

const DAY_IN_LEDGERS: u32 = 17280;
/// The policy extends its entry to this TTL when it reads the entry.
pub const RECIPIENT_POLICY_EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
/// The policy extends its entry when the TTL is below this value.
pub const RECIPIENT_POLICY_TTL_THRESHOLD: u32 = RECIPIENT_POLICY_EXTEND_AMOUNT - DAY_IN_LEDGERS;

/// Install parameters: the addresses that can receive transfers.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct RecipientParams {
    pub recipients: Vec<Address>,
}

/// Errors of the recipient policy.
///
/// OpenZeppelin policy errors use 3200 to 3227. These codes do not overlap.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum RecipientPolicyError {
    /// The policy is not installed for this account and rule.
    NotInstalled = 9200,
    /// The policy is already installed for this account and rule.
    AlreadyInstalled = 9201,
    /// The recipient list is empty, too long, or has a duplicate.
    InvalidRecipients = 9202,
    /// The rule is not a `CallContract` rule.
    OnlyCallContractAllowed = 9203,
    /// The call is not a `transfer` from the smart account.
    NotAllowed = 9204,
    /// The `transfer` recipient is not in the allowed list.
    RecipientNotAllowed = 9205,
}

#[contracttype]
pub enum RecipientPolicyStorageKey {
    AccountContext(Address, u32),
}

/// Emitted when the policy is installed for an account and rule.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecipientPolicyInstalled {
    #[topic]
    pub smart_account: Address,
    pub context_rule_id: u32,
    pub recipients: Vec<Address>,
}

/// Emitted when the policy is removed for an account and rule.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecipientPolicyUninstalled {
    #[topic]
    pub smart_account: Address,
    pub context_rule_id: u32,
}

#[contract]
pub struct RecipientPolicy;

#[contractimpl]
impl Policy for RecipientPolicy {
    type AccountParams = RecipientParams;

    /// Passes only for `transfer(from = smart_account, to = allowed, ..)`.
    fn enforce(
        e: &Env,
        context: Context,
        _authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();

        let recipients = read_recipients(e, context_rule.id, &smart_account);

        let Context::Contract(ContractContext { fn_name, args, .. }) = context else {
            panic_with_error!(e, RecipientPolicyError::NotAllowed)
        };

        if fn_name != symbol_short!("transfer") {
            panic_with_error!(e, RecipientPolicyError::NotAllowed)
        }

        let from = args.get(0).and_then(|v| Address::try_from_val(e, &v).ok());
        if from != Some(smart_account) {
            panic_with_error!(e, RecipientPolicyError::NotAllowed)
        }

        // A muxed or malformed recipient does not convert and is refused.
        let to = args.get(1).and_then(|v| Address::try_from_val(e, &v).ok());
        match to {
            Some(to) if recipients.contains(&to) => {}
            _ => panic_with_error!(e, RecipientPolicyError::RecipientNotAllowed),
        }
    }

    /// Stores the allowed recipients for the rule.
    fn install(
        e: &Env,
        install_params: Self::AccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();

        if !matches!(context_rule.context_type, ContextRuleType::CallContract(_)) {
            panic_with_error!(e, RecipientPolicyError::OnlyCallContractAllowed)
        }

        let recipients = install_params.recipients;
        if recipients.is_empty() || recipients.len() > MAX_RECIPIENTS {
            panic_with_error!(e, RecipientPolicyError::InvalidRecipients)
        }
        for i in 0..recipients.len() {
            for j in (i + 1)..recipients.len() {
                if recipients.get_unchecked(i) == recipients.get_unchecked(j) {
                    panic_with_error!(e, RecipientPolicyError::InvalidRecipients)
                }
            }
        }

        let key = RecipientPolicyStorageKey::AccountContext(smart_account.clone(), context_rule.id);
        if e.storage().persistent().has(&key) {
            panic_with_error!(e, RecipientPolicyError::AlreadyInstalled)
        }
        e.storage().persistent().set(&key, &recipients);

        RecipientPolicyInstalled {
            smart_account,
            context_rule_id: context_rule.id,
            recipients,
        }
        .publish(e);
    }

    /// Removes the stored recipients for the rule.
    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();

        let key = RecipientPolicyStorageKey::AccountContext(smart_account.clone(), context_rule.id);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(e, RecipientPolicyError::NotInstalled)
        }
        e.storage().persistent().remove(&key);

        RecipientPolicyUninstalled {
            smart_account,
            context_rule_id: context_rule.id,
        }
        .publish(e);
    }
}

#[contractimpl]
impl RecipientPolicy {
    /// Returns the allowed recipients for an account and rule.
    pub fn get_recipients(e: Env, context_rule_id: u32, smart_account: Address) -> Vec<Address> {
        read_recipients(&e, context_rule_id, &smart_account)
    }
}

fn read_recipients(e: &Env, context_rule_id: u32, smart_account: &Address) -> Vec<Address> {
    let key = RecipientPolicyStorageKey::AccountContext(smart_account.clone(), context_rule_id);
    let recipients: Vec<Address> = e
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| panic_with_error!(e, RecipientPolicyError::NotInstalled));
    e.storage().persistent().extend_ttl(
        &key,
        RECIPIENT_POLICY_TTL_THRESHOLD,
        RECIPIENT_POLICY_EXTEND_AMOUNT,
    );
    recipients
}
