//! Stake policy tests: an agent key may stake (burn) a token inside a limit, and can't move it.
//!
//! A mock farm stands in for KALE Farm: `plant(farmer, amount)` asks the farmer's
//! authorization and burns the stake from the farmer. Every authorization uses real
//! signed entries through the account's `__check_auth`.

mod common;

use agent_account::RuleInput;
use common::*;
use soroban_sdk::{
    contract, contractimpl, map, symbol_short, testutils::Address as _, token, vec, Address, Env, IntoVal,
    Map, String,
};
use stake_policy::{StakeParams, StakePolicy, StakePolicyClient, StakePolicyError};
use stellar_accounts::smart_account::ContextRuleType;

/// The part of KALE Farm that matters here: `plant` burns the stake.
#[contract]
pub struct MockFarm;

#[contractimpl]
impl MockFarm {
    pub fn __constructor(e: Env, token: Address) {
        e.storage().instance().set(&symbol_short!("token"), &token);
    }

    pub fn plant(e: Env, farmer: Address, amount: i128) {
        farmer.require_auth();
        if amount > 0 {
            let token: Address = e.storage().instance().get(&symbol_short!("token")).unwrap();
            token::Client::new(&e, &token).burn(&farmer, &amount);
        }
    }
}

const DAY: u32 = 17_280;

struct Farm {
    w: World,
    farm: Address,
    stake: Address,
    farm_rule: u32,
    stake_rule: u32,
}

/// The account holds 100 units of the token. The agent key may plant, and stake up to `limit` a day.
fn farm(limit: i128) -> Farm {
    let w = World::bare(Setup::default());
    let farm = w.e.register(MockFarm, (w.token.clone(),));
    let stake = w.e.register(StakePolicy, ());
    let farm_rule = RuleInput {
        context_type: ContextRuleType::CallContract(farm.clone()),
        name: String::from_str(&w.e, "app:kale"),
        policies: Map::new(&w.e),
        signers: vec![&w.e, w.session.signer.clone()],
        valid_until: w.valid_until(),
    };
    let stake_rule = RuleInput {
        context_type: ContextRuleType::CallContract(w.token.clone()),
        name: String::from_str(&w.e, "stk:kale"),
        policies: map![
            &w.e,
            (
                stake.clone(),
                StakeParams { limit, period_ledgers: DAY }.into_val(&w.e)
            )
        ],
        signers: vec![&w.e, w.session.signer.clone()],
        valid_until: w.valid_until(),
    };
    let ids = w.install(vec![&w.e, farm_rule, stake_rule]).expect("install");
    Farm {
        farm_rule: ids.get_unchecked(0),
        stake_rule: ids.get_unchecked(1),
        w,
        farm,
        stake,
    }
}

impl Farm {
    fn plant_call(&self, amount: i128) -> Call {
        let w = &self.w;
        Call {
            contract: self.farm.clone(),
            func: "plant",
            args: (w.account.clone(), amount).into_val(&w.e),
            subs: if amount > 0 {
                std::vec![w.call(&w.token, "burn", (w.account.clone(), amount).into_val(&w.e))]
            } else {
                std::vec![]
            },
        }
    }

    fn plant(&self, amount: i128) -> Result<(), soroban_sdk::Error> {
        let ids: &[u32] = if amount > 0 { &[self.farm_rule, self.stake_rule] } else { &[self.farm_rule] };
        self.w.invoke(&self.plant_call(amount), ids, &[&self.w.session]).map(|_| ())
    }

    fn policy(&self) -> StakePolicyClient<'_> {
        StakePolicyClient::new(&self.w.e, &self.stake)
    }
}

#[test]
fn a_stake_within_the_limit_is_burned_and_recorded() {
    let f = farm(10 * XLM);
    f.plant(4 * XLM).expect("stake 4");
    assert_eq!(f.w.balance(&f.w.account), 96 * XLM);
    assert_eq!(f.policy().remaining(&f.stake_rule, &f.w.account), 6 * XLM);
    assert_eq!(f.policy().get_stake_data(&f.stake_rule, &f.w.account).history.len(), 1);
}

#[test]
fn a_plant_with_no_stake_needs_only_the_farm_rule() {
    let f = farm(10 * XLM);
    f.plant(0).expect("plant with no stake");
    assert_eq!(f.w.balance(&f.w.account), 100 * XLM);
}

#[test]
fn stakes_over_the_limit_are_refused() {
    let f = farm(10 * XLM);
    f.plant(6 * XLM).expect("stake 6");
    f.w.assert_auth_rejected(
        &f.plant_call(5 * XLM),
        &[f.farm_rule, f.stake_rule],
        &[&f.w.session],
        StakePolicyError::StakeLimitExceeded as u32,
    );
    assert_eq!(f.w.balance(&f.w.account), 94 * XLM);
}

#[test]
fn the_limit_comes_back_after_the_window() {
    let f = farm(10 * XLM);
    f.plant(10 * XLM).expect("stake 10");
    f.w.assert_auth_rejected(
        &f.plant_call(1),
        &[f.farm_rule, f.stake_rule],
        &[&f.w.session],
        StakePolicyError::StakeLimitExceeded as u32,
    );
    f.w.set_ledger(f.w.ledger() + DAY + 1);
    f.plant(10 * XLM).expect("stake 10 the next day");
    assert_eq!(f.w.balance(&f.w.account), 80 * XLM);
}

#[test]
fn the_stake_rule_refuses_a_transfer() {
    let f = farm(10 * XLM);
    let thief = Address::generate(&f.w.e);
    let call = f.w.call(&f.w.token, "transfer", (f.w.account.clone(), thief.clone(), 1i128).into_val(&f.w.e));
    f.w.assert_auth_rejected(&call, &[f.stake_rule], &[&f.w.session], StakePolicyError::NotAllowed as u32);
    assert_eq!(f.w.balance(&thief), 0);
}

#[test]
fn the_stake_rule_refuses_an_approval() {
    let f = farm(10 * XLM);
    let spender = Address::generate(&f.w.e);
    let expiration = f.w.ledger() + 100;
    let call = f.w.call(
        &f.w.token,
        "approve",
        (f.w.account.clone(), spender, 1i128, expiration).into_val(&f.w.e),
    );
    f.w.assert_auth_rejected(&call, &[f.stake_rule], &[&f.w.session], StakePolicyError::NotAllowed as u32);
}

#[test]
fn a_stake_without_the_stake_rule_is_refused() {
    let f = farm(10 * XLM);
    // The farm rule can't cover the burn: it names another contract.
    let refused = f.w.invoke(&f.plant_call(XLM), &[f.farm_rule, f.farm_rule], &[&f.w.session]);
    assert!(refused.is_err(), "the burn must need the stake rule");
    assert_eq!(f.w.balance(&f.w.account), 100 * XLM);
}

#[test]
fn a_direct_burn_is_capped_by_the_same_limit() {
    // The known limit: the policy does not see the plant around the burn.
    // A burn on its own passes, and it counts against the same window.
    let f = farm(10 * XLM);
    let burn = |amount: i128| f.w.call(&f.w.token, "burn", (f.w.account.clone(), amount).into_val(&f.w.e));
    f.w.invoke(&burn(7 * XLM), &[f.stake_rule], &[&f.w.session]).expect("burn 7");
    f.w.assert_auth_rejected(&burn(4 * XLM), &[f.stake_rule], &[&f.w.session], StakePolicyError::StakeLimitExceeded as u32);
    assert_eq!(f.w.balance(&f.w.account), 93 * XLM);
}

#[test]
fn install_checks_its_parameters() {
    let w = World::bare(Setup::default());
    let stake = w.e.register(StakePolicy, ());
    for (limit, period) in [(0, DAY), (-1, DAY), (XLM, 0), (XLM, 31 * DAY)] {
        let rule = RuleInput {
            context_type: ContextRuleType::CallContract(w.token.clone()),
            name: String::from_str(&w.e, "stk:bad"),
            policies: map![&w.e, (stake.clone(), StakeParams { limit, period_ledgers: period }.into_val(&w.e))],
            signers: vec![&w.e, w.session.signer.clone()],
            valid_until: w.valid_until(),
        };
        assert_eq!(
            w.install(vec![&w.e, rule]),
            Err(contract_error(StakePolicyError::InvalidParams as u32)),
            "limit {limit}, period {period} must be refused"
        );
    }
}
