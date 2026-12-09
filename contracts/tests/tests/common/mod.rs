//! Shared test world.
//!
//! Every authorization in these tests goes through the real `__check_auth`
//! path. The helpers build `SorobanAuthorizationEntry` values by hand and sign
//! the OpenZeppelin v0.8.0 auth digest with real Ed25519 keys.
//!
//! The Ed25519 verifier and the spending-limit policy are the exact wasm
//! files that run on testnet (see `fixtures/README.md`).
//!
//! The three contracts of this workspace run as native Rust by default. Set
//! `CONTRACT_WASM_DIR` to a folder with `agent_account.wasm`,
//! `recipient_policy.wasm` and `tip_jar.wasm` to run the same tests against
//! the built wasm.
#![allow(dead_code)]

use std::cell::Cell;

use agent_account::{AgentAccount, AgentAccountClient, RuleInput};
use ed25519_dalek::{Signer as _, SigningKey};
use recipient_policy::{RecipientParams, RecipientPolicy, RecipientPolicyClient};
use soroban_sdk::{
    auth::{Context, ContractContext},
    map,
    testutils::{Address as _, EnvTestConfig, Ledger as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::{
        ContractEventBody, Hash as XdrHash, HashIdPreimage, HashIdPreimageSorobanAuthorization,
        InvokeContractArgs, Limits, ScErrorCode, ScErrorType, ScVal, SorobanAddressCredentials,
        SorobanAuthorizationEntry, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
        SorobanCredentials, WriteXdr,
    },
    Address, Bytes, BytesN, Env, Error, IntoVal, Map, String, Symbol, TryFromVal, Val, Vec,
};
use stellar_accounts::{
    policies::spending_limit::SpendingLimitAccountParams,
    smart_account::{AuthDigestPreimage, AuthPayload, ContextRuleType, Signer},
};
use tip_jar::{TipJar, TipJarClient};

/// Ed25519 verifier wasm behind testnet address
/// `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4`.
pub mod ed25519_verifier {
    soroban_sdk::contractimport!(file = "fixtures/ed25519_verifier.wasm");
}

/// Spending-limit policy wasm (stellar-accounts v0.8.0) behind testnet address
/// `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5`.
pub mod spending_limit_policy {
    soroban_sdk::contractimport!(file = "fixtures/spending_limit_policy.wasm");
}

pub const START_LEDGER: u32 = 1_000;
/// One XLM in stroops.
pub const XLM: i128 = 10_000_000;
/// Ledgers until a signed auth entry expires.
pub const SIGNATURE_TTL: u32 = 100;

// OpenZeppelin error codes used in assertions.
pub const CONTEXT_RULE_NOT_FOUND: u32 = 3000;
pub const UNVALIDATED_CONTEXT: u32 = 3002;
pub const CONTEXT_RULE_IDS_LENGTH_MISMATCH: u32 = 3014;
pub const SPENDING_LIMIT_NOT_INSTALLED: u32 = 3220;
pub const SPENDING_LIMIT_EXCEEDED: u32 = 3221;
pub const SPENDING_LIMIT_NOT_ALLOWED: u32 = 3223;

/// Values that differ between tests.
#[derive(Clone, Copy)]
pub struct Setup {
    /// Token amount minted to the account.
    pub funding: i128,
    /// Spending limit of the app.
    pub limit: i128,
    /// Rolling window of the spending limit, in ledgers.
    pub period_ledgers: u32,
    /// Lifetime of the app rules, in ledgers.
    pub valid_for_ledgers: u32,
}

impl Default for Setup {
    fn default() -> Self {
        Setup {
            funding: 100 * XLM,
            limit: 10 * XLM,
            period_ledgers: 17_280,
            valid_for_ledgers: 518_400,
        }
    }
}

/// A signer on the account together with its private key.
pub struct KeySigner {
    pub signer: Signer,
    pub key: SigningKey,
}

/// One contract call that the account must authorize, with nested calls.
#[derive(Clone)]
pub struct Call {
    pub contract: Address,
    pub func: &'static str,
    pub args: Vec<Val>,
    pub subs: std::vec::Vec<Call>,
}

pub struct World {
    pub e: Env,
    pub setup: Setup,
    pub account: Address,
    pub token: Address,
    pub token_admin: Address,
    pub jar: Address,
    pub other_jar: Address,
    pub jar_admin: Address,
    pub verifier: Address,
    pub spending: Address,
    pub recipient: Address,
    pub owner: KeySigner,
    pub session: KeySigner,
    /// Rule `CallContract(jar)`. Zero until the app is installed.
    pub rule_app: u32,
    /// Rule `CallContract(token)`. Zero until the app is installed.
    pub rule_token: u32,
    nonce: Cell<i64>,
}

impl World {
    /// Account with the owner rule only. No app is installed.
    pub fn bare(setup: Setup) -> Self {
        // No snapshot files. The assertions are in the tests.
        let e = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        e.ledger().set_sequence_number(START_LEDGER);

        let verifier = e.register(ed25519_verifier::WASM, ());
        let spending = e.register(spending_limit_policy::WASM, ());
        let recipient = match built_wasm("recipient_policy.wasm") {
            Some(wasm) => e.register(wasm.as_slice(), ()),
            None => e.register(RecipientPolicy, ()),
        };

        let owner = key_signer(&e, &verifier, 1);
        let session = key_signer(&e, &verifier, 2);

        let account_args = (vec![&e, owner.signer.clone()], Map::<Address, Val>::new(&e));
        let account = match built_wasm("agent_account.wasm") {
            Some(wasm) => e.register(wasm.as_slice(), account_args),
            None => e.register(AgentAccount, account_args),
        };

        let token_admin = Address::generate(&e);
        let token = e
            .register_stellar_asset_contract_v2(token_admin.clone())
            .address();

        let jar_admin = Address::generate(&e);
        let jar_wasm = built_wasm("tip_jar.wasm");
        let new_jar = || match &jar_wasm {
            Some(wasm) => e.register(wasm.as_slice(), (jar_admin.clone(), token.clone())),
            None => e.register(TipJar, (jar_admin.clone(), token.clone())),
        };
        let jar = new_jar();
        let other_jar = new_jar();

        let w = World {
            e,
            setup,
            account,
            token,
            token_admin,
            jar,
            other_jar,
            jar_admin,
            verifier,
            spending,
            recipient,
            owner,
            session,
            rule_app: 0,
            rule_token: 0,
            nonce: Cell::new(0),
        };
        w.mint(&w.account, setup.funding);
        w
    }

    /// Account with the tip jar installed the way the app installs it.
    pub fn installed(setup: Setup) -> Self {
        let mut w = Self::bare(setup);
        let ids = w.install(w.app_rules(&w.jar)).expect("install");
        w.rule_app = ids.get_unchecked(0);
        w.rule_token = ids.get_unchecked(1);
        w
    }

    // ----- clients -------------------------------------------------------

    pub fn account_client(&self) -> AgentAccountClient<'_> {
        AgentAccountClient::new(&self.e, &self.account)
    }

    pub fn jar_client(&self) -> TipJarClient<'_> {
        TipJarClient::new(&self.e, &self.jar)
    }

    pub fn spending_client(&self) -> spending_limit_policy::Client<'_> {
        spending_limit_policy::Client::new(&self.e, &self.spending)
    }

    pub fn recipient_client(&self) -> RecipientPolicyClient<'_> {
        RecipientPolicyClient::new(&self.e, &self.recipient)
    }

    pub fn balance(&self, of: &Address) -> i128 {
        TokenClient::new(&self.e, &self.token).balance(of)
    }

    /// Mints test tokens. Only the asset admin is mocked here.
    pub fn mint(&self, to: &Address, amount: i128) {
        let args = (to.clone(), amount).into_val(&self.e);
        self.e.mock_auths(&[MockAuth {
            address: &self.token_admin,
            invoke: &MockAuthInvoke {
                contract: &self.token,
                fn_name: "mint",
                args,
                sub_invokes: &[],
            },
        }]);
        StellarAssetClient::new(&self.e, &self.token).mint(to, &amount);
        // Back to enforcing mode with no entries.
        self.e.set_auths(&[]);
    }

    pub fn ledger(&self) -> u32 {
        self.e.ledger().sequence()
    }

    pub fn set_ledger(&self, sequence: u32) {
        self.e.ledger().set_sequence_number(sequence);
    }

    // ----- rule builders -------------------------------------------------

    /// The two rules of an app install: one for the app contract, one for the
    /// token with the spending limit and the recipient allowlist.
    pub fn app_rules(&self, app: &Address) -> Vec<RuleInput> {
        vec![&self.e, self.app_rule(app), self.token_rule(app)]
    }

    pub fn valid_until(&self) -> Option<u32> {
        Some(self.ledger() + self.setup.valid_for_ledgers)
    }

    pub fn app_rule(&self, app: &Address) -> RuleInput {
        RuleInput {
            context_type: ContextRuleType::CallContract(app.clone()),
            name: String::from_str(&self.e, "tipjar"),
            policies: Map::new(&self.e),
            signers: vec![&self.e, self.session.signer.clone()],
            valid_until: self.valid_until(),
        }
    }

    pub fn token_rule(&self, app: &Address) -> RuleInput {
        let limit: Val = SpendingLimitAccountParams {
            spending_limit: self.setup.limit,
            period_ledgers: self.setup.period_ledgers,
        }
        .into_val(&self.e);
        let recipients: Val = RecipientParams {
            recipients: vec![&self.e, app.clone()],
        }
        .into_val(&self.e);

        RuleInput {
            context_type: ContextRuleType::CallContract(self.token.clone()),
            name: String::from_str(&self.e, "tipjar:xlm"),
            policies: map![
                &self.e,
                (self.spending.clone(), limit),
                (self.recipient.clone(), recipients)
            ],
            signers: vec![&self.e, self.session.signer.clone()],
            valid_until: self.valid_until(),
        }
    }

    // ----- call builders -------------------------------------------------

    pub fn call(&self, contract: &Address, func: &'static str, args: Vec<Val>) -> Call {
        Call {
            contract: contract.clone(),
            func,
            args,
            subs: std::vec![],
        }
    }

    /// `jar.tip(account, amount)` with the nested `token.transfer`.
    pub fn tip_call(&self, jar: &Address, amount: i128) -> Call {
        Call {
            contract: jar.clone(),
            func: "tip",
            args: (self.account.clone(), amount).into_val(&self.e),
            subs: std::vec![self.transfer_call(jar, amount)],
        }
    }

    /// `token.transfer(account, to, amount)`.
    pub fn transfer_call(&self, to: &Address, amount: i128) -> Call {
        self.call(
            &self.token,
            "transfer",
            (self.account.clone(), to.clone(), amount).into_val(&self.e),
        )
    }

    // ----- high level actions --------------------------------------------

    /// Owner-signed `add_context_rules`.
    pub fn install(&self, rules: Vec<RuleInput>) -> Result<Vec<u32>, Error> {
        let call = self.call(
            &self.account,
            "add_context_rules",
            (rules,).into_val(&self.e),
        );
        self.invoke(&call, &[0], &[&self.owner])
            .map(|v| Vec::<u32>::try_from_val(&self.e, &v).unwrap())
    }

    /// Owner-signed `remove_context_rules`.
    pub fn uninstall(&self, ids: Vec<u32>) -> Result<(), Error> {
        let call = self.call(
            &self.account,
            "remove_context_rules",
            (ids,).into_val(&self.e),
        );
        self.invoke(&call, &[0], &[&self.owner]).map(|_| ())
    }

    /// Session-key tip on the installed jar with the two app rules.
    pub fn tip(&self, amount: i128) -> Result<(), Error> {
        self.invoke(
            &self.tip_call(&self.jar, amount),
            &[self.rule_app, self.rule_token],
            &[&self.session],
        )
        .map(|_| ())
    }

    /// Owner-signed call on the account under rule 0.
    pub fn owner_call(&self, func: &'static str, args: Vec<Val>) -> Result<Val, Error> {
        self.invoke(&self.call(&self.account, func, args), &[0], &[&self.owner])
    }

    // ----- authorization plumbing ----------------------------------------

    pub fn next_nonce(&self) -> i64 {
        let n = self.nonce.get() + 1;
        self.nonce.set(n);
        n
    }

    pub fn to_scval(&self, v: &Val) -> ScVal {
        ScVal::try_from_val(&self.e, v).unwrap()
    }

    pub fn invocation(&self, call: &Call) -> SorobanAuthorizedInvocation {
        let args: std::vec::Vec<ScVal> = call.args.iter().map(|v| self.to_scval(&v)).collect();
        SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: (&call.contract).into(),
                function_name: call.func.try_into().unwrap(),
                args: args.try_into().unwrap(),
            }),
            sub_invocations: call
                .subs
                .iter()
                .map(|c| self.invocation(c))
                .collect::<std::vec::Vec<_>>()
                .try_into()
                .unwrap(),
        }
    }

    /// Auth contexts in the order the host passes them: the call first, then
    /// its nested calls.
    pub fn contexts(&self, call: &Call) -> Vec<Context> {
        let mut out = Vec::new(&self.e);
        self.push_contexts(call, &mut out);
        out
    }

    fn push_contexts(&self, call: &Call, out: &mut Vec<Context>) {
        out.push_back(Context::Contract(ContractContext {
            contract: call.contract.clone(),
            fn_name: Symbol::new(&self.e, call.func),
            args: call.args.clone(),
        }));
        for sub in call.subs.iter() {
            self.push_contexts(sub, out);
        }
    }

    /// Hash that the host passes to `__check_auth` as `signature_payload`.
    pub fn signature_payload(
        &self,
        nonce: i64,
        expiration: u32,
        invocation: &SorobanAuthorizedInvocation,
    ) -> BytesN<32> {
        let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: XdrHash(self.e.ledger().get().network_id),
            nonce,
            signature_expiration_ledger: expiration,
            invocation: invocation.clone(),
        });
        let xdr = preimage.to_xdr(Limits::none()).unwrap();
        self.e
            .crypto()
            .sha256(&Bytes::from_slice(&self.e, &xdr))
            .to_bytes()
    }

    /// The v0.8.0 auth digest: sha256 of the XDR of
    /// `AuthDigestPreimage { account, signature_payload, context_rule_ids }`.
    pub fn auth_digest(&self, payload: &BytesN<32>, rule_ids: &[u32]) -> BytesN<32> {
        AuthDigestPreimage {
            account: self.account.clone(),
            signature_payload: payload.clone(),
            context_rule_ids: Vec::from_slice(&self.e, rule_ids),
        }
        .digest(&self.e)
    }

    /// `AuthPayload` with one real signature per signer over the auth digest.
    pub fn auth_payload(
        &self,
        payload: &BytesN<32>,
        rule_ids: &[u32],
        signers: &[&KeySigner],
    ) -> AuthPayload {
        let digest = self.auth_digest(payload, rule_ids);
        let mut map = Map::new(&self.e);
        for s in signers {
            let signature = s.key.sign(&digest.to_array()).to_bytes();
            map.set(s.signer.clone(), Bytes::from_array(&self.e, &signature));
        }
        AuthPayload {
            signers: map,
            context_rule_ids: Vec::from_slice(&self.e, rule_ids),
        }
    }

    /// Signed authorization entry for `call`.
    pub fn entry(
        &self,
        call: &Call,
        rule_ids: &[u32],
        signers: &[&KeySigner],
    ) -> SorobanAuthorizationEntry {
        let nonce = self.next_nonce();
        let expiration = self.ledger() + SIGNATURE_TTL;
        let invocation = self.invocation(call);
        let payload = self.signature_payload(nonce, expiration, &invocation);
        let auth_payload: Val = self
            .auth_payload(&payload, rule_ids, signers)
            .into_val(&self.e);
        self.entry_with_signature(nonce, expiration, invocation, self.to_scval(&auth_payload))
    }

    pub fn entry_with_signature(
        &self,
        nonce: i64,
        expiration: u32,
        invocation: SorobanAuthorizedInvocation,
        signature: ScVal,
    ) -> SorobanAuthorizationEntry {
        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: (&self.account).into(),
                nonce,
                signature_expiration_ledger: expiration,
                signature,
            }),
            root_invocation: invocation,
        }
    }

    /// Runs `call` as a transaction whose only authorization is one signed
    /// entry from the account. Returns the host error on failure.
    pub fn invoke(
        &self,
        call: &Call,
        rule_ids: &[u32],
        signers: &[&KeySigner],
    ) -> Result<Val, Error> {
        let entry = self.entry(call, rule_ids, signers);
        self.invoke_with_entries(call, &[entry])
    }

    pub fn invoke_with_entries(
        &self,
        call: &Call,
        entries: &[SorobanAuthorizationEntry],
    ) -> Result<Val, Error> {
        self.e.set_auths(entries);
        let result = self.e.try_invoke_contract::<Val, Error>(
            &call.contract,
            &Symbol::new(&self.e, call.func),
            call.args.clone(),
        );
        self.e.set_auths(&[]);
        match result {
            Ok(Ok(v)) => Ok(v),
            Err(Ok(err)) => Err(err),
            other => panic!("unexpected invoke result: {other:?}"),
        }
    }

    /// Calls `__check_auth` directly with the same signed payload a
    /// transaction carries. The host hides the cause of a failed account
    /// check behind `Error(Auth, InvalidAction)`. This call shows the cause.
    pub fn check_auth(
        &self,
        call: &Call,
        rule_ids: &[u32],
        signers: &[&KeySigner],
    ) -> Result<(), Error> {
        let invocation = self.invocation(call);
        let payload = self.signature_payload(
            self.next_nonce(),
            self.ledger() + SIGNATURE_TTL,
            &invocation,
        );
        let auth_payload = self.auth_payload(&payload, rule_ids, signers);
        match self.e.try_invoke_contract_check_auth::<Error>(
            &self.account,
            &payload,
            auth_payload.into_val(&self.e),
            &self.contexts(call),
        ) {
            Ok(()) => Ok(()),
            Err(Ok(err)) => Err(err),
            Err(Err(err)) => panic!("unexpected __check_auth result: {err:?}"),
        }
    }

    /// Looks for the host diagnostic "failed account authentication with
    /// error" for this account in the events of the last invocation. The
    /// host clears its diagnostic events at the start of each invocation.
    ///
    /// Returns `(host_error, cause)`. `host_error` is what the transaction
    /// fails with. `cause` is the error that `__check_auth` failed with.
    pub fn account_auth_failure(&self) -> Option<(Error, Error)> {
        let events = self.e.host().get_diagnostic_events().unwrap().0;
        let account = ScVal::Address((&self.account).into());

        for host_event in events.iter() {
            let ContractEventBody::V0(body) = &host_event.event.body;
            let ScVal::Vec(Some(data)) = &body.data else {
                continue;
            };
            let [ScVal::String(message), address, ScVal::Error(cause)] = data.as_slice() else {
                continue;
            };
            if message.to_utf8_string_lossy() != "failed account authentication with error"
                || address != &account
            {
                continue;
            }
            let Some(ScVal::Error(host_error)) = body.topics.get(1) else {
                continue;
            };
            return Some((Error::from(host_error.clone()), Error::from(cause.clone())));
        }
        None
    }

    /// Runs `call` with `entries` and expects the account's authorization to
    /// fail. Returns the error that `__check_auth` failed with.
    ///
    /// Two host facts apply here:
    /// - The transaction fails with `Error(Auth, InvalidAction)`. The host
    ///   records the cause in a diagnostic event.
    /// - `try_invoke_contract` reports every error that is not a contract
    ///   error as `Error(Context, InvalidAction)`.
    pub fn expect_auth_failure(&self, call: &Call, entries: &[SorobanAuthorizationEntry]) -> Error {
        let result = self.invoke_with_entries(call, entries).map(|_| ());
        assert_eq!(
            result,
            Err(Error::from_type_and_code(
                ScErrorType::Context,
                ScErrorCode::InvalidAction
            )),
            "transaction for `{}` must fail",
            call.func
        );
        let (host_error, cause) = self
            .account_auth_failure()
            .unwrap_or_else(|| panic!("`{}` did not fail in account authorization", call.func));
        assert_eq!(host_error, auth_error());
        cause
    }

    /// Asserts that the transaction is rejected by the account's
    /// authorization with contract error `code`. Also calls `__check_auth`
    /// directly and expects the same error.
    pub fn assert_auth_rejected(
        &self,
        call: &Call,
        rule_ids: &[u32],
        signers: &[&KeySigner],
        code: u32,
    ) {
        let entry = self.entry(call, rule_ids, signers);
        assert_eq!(
            self.expect_auth_failure(call, &[entry]),
            contract_error(code),
            "transaction for `{}` must be rejected with #{code}",
            call.func
        );
        assert_eq!(
            self.check_auth(call, rule_ids, signers),
            Err(contract_error(code)),
            "`__check_auth` for `{}` must fail with #{code}",
            call.func
        );
    }
}

/// Reads a built contract from `CONTRACT_WASM_DIR`, if that variable is set.
pub fn built_wasm(file: &str) -> Option<std::vec::Vec<u8>> {
    let dir = std::env::var("CONTRACT_WASM_DIR").ok()?;
    let path = std::path::Path::new(&dir).join(file);
    Some(std::fs::read(&path).unwrap_or_else(|err| panic!("can't read {}: {err}", path.display())))
}

/// True when the tests run against the built wasm of this workspace.
pub fn wasm_mode() -> bool {
    std::env::var("CONTRACT_WASM_DIR").is_ok()
}

/// Deterministic Ed25519 key as an `External` signer on `verifier`.
pub fn key_signer(e: &Env, verifier: &Address, seed: u8) -> KeySigner {
    let key = SigningKey::from_bytes(&[seed; 32]);
    let public_key = Bytes::from_array(e, key.verifying_key().as_bytes());
    KeySigner {
        signer: Signer::External(verifier.clone(), public_key),
        key,
    }
}

pub fn contract_error(code: u32) -> Error {
    Error::from_contract_error(code)
}

/// The host error of a transaction whose account authorization fails.
pub fn auth_error() -> Error {
    Error::from_type_and_code(ScErrorType::Auth, ScErrorCode::InvalidAction)
}

/// The host error of a failed Ed25519 signature check.
pub fn bad_signature_error() -> Error {
    Error::from_type_and_code(ScErrorType::Crypto, ScErrorCode::InvalidInput)
}
