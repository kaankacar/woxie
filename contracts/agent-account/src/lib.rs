//! Agent Wallet smart account.
//!
//! A thin wrapper on the OpenZeppelin `stellar-accounts` smart account.
//! It adds two things to the stock example account:
//!
//! 1. Batch calls to add and remove context rules. One owner approval installs
//!    or removes all rules of an app.
//! 2. An onchain guard for rule 0, the owner rule. The account refuses to
//!    remove it, to give it an expiry, or to remove its last signer.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    panic_with_error, Address, BytesN, Env, Map, String, Symbol, Val, Vec,
};
// `AuthDigestPreimage` and `Symbol` are used by the code that
// `#[contractimpl(contracttrait)]` generates for the default trait methods.
use stellar_accounts::smart_account::{
    self, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, ExecutionEntryPoint,
    Signer, SmartAccount, SmartAccountError,
};
use stellar_contract_utils::upgradeable::{self as upgradeable, Upgradeable};

/// Id of the owner rule. The constructor creates it first, so it is always 0.
pub const OWNER_RULE_ID: u32 = 0;

/// Maximum number of rules in one batch call.
pub const MAX_BATCH_RULES: u32 = 8;

/// Errors of the Agent Wallet account wrapper.
///
/// OpenZeppelin account errors use 3000 to 3227. These codes do not overlap.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AgentAccountError {
    /// The call tries to remove rule 0 or to give it an expiry.
    OwnerRuleProtected = 9100,
    /// The call tries to remove the last signer of rule 0.
    OwnerRuleLastSigner = 9101,
    /// A batch rule has a type other than `CallContract`.
    RuleTypeNotAllowed = 9102,
    /// A batch rule targets the account contract itself.
    RuleTargetsAccount = 9103,
    /// The batch is empty or has more than `MAX_BATCH_RULES` items.
    InvalidBatchSize = 9104,
}

/// One context rule to add in a batch.
///
/// The fields match the arguments of the stock `add_context_rule` call.
#[contracttype]
#[derive(Clone)]
pub struct RuleInput {
    /// Must be `CallContract(address)` with an address other than the account.
    pub context_type: ContextRuleType,
    /// Rule name, at most 20 bytes.
    pub name: String,
    /// Policy address to install parameters. At most 5 policies.
    pub policies: Map<Address, Val>,
    /// Signers that can use the rule. At most 15 signers.
    pub signers: Vec<Signer>,
    /// Last ledger sequence at which the rule is valid. `None` means no expiry.
    pub valid_until: Option<u32>,
}

#[contract]
pub struct AgentAccount;

#[contractimpl]
impl AgentAccount {
    /// Creates the owner rule (rule 0, type `Default`, no expiry).
    ///
    /// The signature equals the OpenZeppelin example account. A client that
    /// deploys the example account can deploy this contract without changes.
    pub fn __constructor(e: &Env, signers: Vec<Signer>, policies: Map<Address, Val>) {
        smart_account::add_context_rule(
            e,
            &ContextRuleType::Default,
            &String::from_str(e, "owner"),
            None,
            &signers,
            &policies,
        );
    }

    /// Adds several signers to one rule. Same as the OpenZeppelin example.
    pub fn batch_add_signer(e: &Env, context_rule_id: u32, signers: Vec<Signer>) {
        e.current_contract_address().require_auth();

        smart_account::batch_add_signer(e, context_rule_id, &signers);
    }

    /// Adds several context rules in one call and returns their ids.
    ///
    /// Only `CallContract` rules are accepted, and they must not target this
    /// account. A rule added here can never authorize account management.
    pub fn add_context_rules(e: &Env, rules: Vec<RuleInput>) -> Vec<u32> {
        e.current_contract_address().require_auth();

        if rules.is_empty() || rules.len() > MAX_BATCH_RULES {
            panic_with_error!(e, AgentAccountError::InvalidBatchSize);
        }

        let this = e.current_contract_address();
        let mut ids = Vec::new(e);

        for rule in rules.iter() {
            match &rule.context_type {
                ContextRuleType::CallContract(target) => {
                    if target == &this {
                        panic_with_error!(e, AgentAccountError::RuleTargetsAccount);
                    }
                }
                _ => panic_with_error!(e, AgentAccountError::RuleTypeNotAllowed),
            }

            let added = smart_account::add_context_rule(
                e,
                &rule.context_type,
                &rule.name,
                rule.valid_until,
                &rule.signers,
                &rule.policies,
            );
            ids.push_back(added.id);
        }

        ids
    }

    /// Removes several context rules in one call. Rule 0 is refused.
    pub fn remove_context_rules(e: &Env, ids: Vec<u32>) {
        e.current_contract_address().require_auth();

        if ids.is_empty() || ids.len() > MAX_BATCH_RULES {
            panic_with_error!(e, AgentAccountError::InvalidBatchSize);
        }

        for id in ids.iter() {
            if id == OWNER_RULE_ID {
                panic_with_error!(e, AgentAccountError::OwnerRuleProtected);
            }
            smart_account::remove_context_rule(e, id);
        }
    }
}

#[contractimpl]
impl CustomAccountInterface for AgentAccount {
    type Error = SmartAccountError;
    type Signature = AuthPayload;

    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        smart_account::do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
    }
}

/// Stock OpenZeppelin smart account interface, with the owner-rule guard on
/// the three calls that can lock the account.
#[contractimpl(contracttrait)]
impl SmartAccount for AgentAccount {
    fn remove_context_rule(e: &Env, context_rule_id: u32) {
        e.current_contract_address().require_auth();

        if context_rule_id == OWNER_RULE_ID {
            panic_with_error!(e, AgentAccountError::OwnerRuleProtected);
        }
        smart_account::remove_context_rule(e, context_rule_id);
    }

    fn update_context_rule_valid_until(
        e: &Env,
        context_rule_id: u32,
        valid_until: Option<u32>,
    ) -> ContextRule {
        e.current_contract_address().require_auth();

        if context_rule_id == OWNER_RULE_ID && valid_until.is_some() {
            panic_with_error!(e, AgentAccountError::OwnerRuleProtected);
        }
        smart_account::update_context_rule_valid_until(e, context_rule_id, valid_until)
    }

    fn remove_signer(e: &Env, context_rule_id: u32, signer_id: u32) {
        e.current_contract_address().require_auth();

        if context_rule_id == OWNER_RULE_ID {
            let owner_rule = smart_account::get_context_rule(e, OWNER_RULE_ID);
            if owner_rule.signers.len() <= 1 {
                panic_with_error!(e, AgentAccountError::OwnerRuleLastSigner);
            }
        }
        smart_account::remove_signer(e, context_rule_id, signer_id);
    }
}

#[contractimpl(contracttrait)]
impl ExecutionEntryPoint for AgentAccount {}

#[contractimpl]
impl Upgradeable for AgentAccount {
    fn upgrade(e: &Env, new_wasm_hash: BytesN<32>, _operator: Address) {
        e.current_contract_address().require_auth();
        upgradeable::upgrade(e, &new_wasm_hash);
    }
}
