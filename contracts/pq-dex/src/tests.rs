//! Tests that drive the contract through its entry points in the mock environment.
//! The DEMO token is played by calling `receive` as the token contract would.

use cosmwasm_std::testing::{mock_dependencies, mock_env, mock_info, MockApi, MockQuerier, MockStorage};
use cosmwasm_std::{
    coins, from_json, to_json_binary, BankMsg, Binary, Coin, CosmosMsg, Env, Order, OwnedDeps,
    Response, Uint128, WasmMsg,
};

use crate::auth::{swap_sign_bytes, withdraw_sign_bytes};
use crate::error::ContractError;
use crate::msg::*;
use crate::testutil::{vectors, TestKey};
use crate::{execute, instantiate, query};

type Deps = OwnedDeps<MockStorage, MockApi, MockQuerier>;

const DEMO_TOKEN: &str = "demotoken";
const SEEDER: &str = "seeder";
const USER_WALLET: &str = "userwallet";
const RELAYER: &str = "relayer";
const POOL_SIZE: u128 = 10_000_000_000;

fn setup() -> Deps {
    let mut deps = mock_dependencies();
    let msg = InstantiateMsg { demo_token: DEMO_TOKEN.into() };
    instantiate(deps.as_mut(), mock_env(), mock_info(SEEDER, &[]), msg).unwrap();
    deps
}

fn run(deps: &mut Deps, sender: &str, funds: &[Coin], msg: ExecuteMsg) -> Result<Response, ContractError> {
    execute(deps.as_mut(), mock_env(), mock_info(sender, funds), msg)
}

/// What the DEMO token contract does when `from` calls `send` on it.
fn demo_send(deps: &mut Deps, from: &str, amount: u128, hook: Cw20HookMsg) -> Result<Response, ContractError> {
    let wrapper = Cw20ReceiveMsg {
        sender: from.into(),
        amount: amount.into(),
        msg: to_json_binary(&hook).unwrap(),
    };
    run(deps, DEMO_TOKEN, &[], ExecuteMsg::Receive(wrapper))
}

fn seed_pool(deps: &mut Deps) {
    run(deps, SEEDER, &coins(POOL_SIZE, "umec"), ExecuteMsg::SeedMec {}).unwrap();
    demo_send(deps, SEEDER, POOL_SIZE, Cw20HookMsg::SeedDemo {}).unwrap();
}

fn register(deps: &mut Deps, key: &TestKey) {
    let msg = ExecuteMsg::Register { public_key: key.public_key.clone().into() };
    run(deps, USER_WALLET, &[], msg).unwrap();
}

fn deposit(deps: &mut Deps, id: &Binary, mec: u128, demo: u128) {
    run(deps, USER_WALLET, &coins(mec, "umec"), ExecuteMsg::DepositMec { account_id: id.clone() }).unwrap();
    demo_send(deps, USER_WALLET, demo, Cw20HookMsg::Deposit { account_id: id.clone() }).unwrap();
}

/// Pool seeded, one registered account holding 5_000_000 of each asset.
fn ready() -> (Deps, TestKey) {
    let mut deps = setup();
    seed_pool(&mut deps);
    let key = TestKey::new(1);
    register(&mut deps, &key);
    deposit(&mut deps, &key.account_id, 5_000_000, 5_000_000);
    (deps, key)
}

fn deadline() -> u64 {
    mock_env().block.time.seconds() + 600
}

fn swap_auth(key: &TestKey, nonce: u64, offer_asset: u8, offer_amount: u128, min_receive: u128) -> SwapAuth {
    SwapAuth {
        account_id: key.account_id.clone(),
        nonce,
        deadline: deadline(),
        offer_asset,
        offer_amount: offer_amount.into(),
        min_receive: min_receive.into(),
    }
}

fn withdraw_auth(key: &TestKey, nonce: u64, asset: u8, amount: u128, recipient: &str) -> WithdrawAuth {
    WithdrawAuth {
        account_id: key.account_id.clone(),
        nonce,
        deadline: deadline(),
        asset,
        amount: amount.into(),
        recipient: recipient.into(),
    }
}

fn sign_swap(key: &TestKey, env: &Env, auth: &SwapAuth) -> Binary {
    key.sign(&swap_sign_bytes(&env.block.chain_id, env.contract.address.as_str(), auth).unwrap()).into()
}

fn sign_withdraw(key: &TestKey, env: &Env, auth: &WithdrawAuth) -> Binary {
    key.sign(&withdraw_sign_bytes(&env.block.chain_id, env.contract.address.as_str(), auth).unwrap()).into()
}

/// A correctly signed swap message for the mock environment.
fn signed_swap(key: &TestKey, auth: SwapAuth) -> ExecuteMsg {
    let signature = sign_swap(key, &mock_env(), &auth);
    ExecuteMsg::Swap { auth, signature }
}

fn signed_withdraw(key: &TestKey, auth: WithdrawAuth) -> ExecuteMsg {
    let signature = sign_withdraw(key, &mock_env(), &auth);
    ExecuteMsg::Withdraw { auth, signature }
}

fn account(deps: &Deps, id: &Binary) -> AccountResponse {
    let msg = QueryMsg::Account { account_id: id.clone() };
    from_json(query(deps.as_ref(), mock_env(), msg).unwrap()).unwrap()
}

fn pool(deps: &Deps) -> PoolResponse {
    from_json(query(deps.as_ref(), mock_env(), QueryMsg::Pool {}).unwrap()).unwrap()
}

/// Every key and value the contract has stored.
fn snapshot(deps: &Deps) -> Vec<(Vec<u8>, Vec<u8>)> {
    use cosmwasm_std::Storage;
    deps.storage.range(None, None, Order::Ascending).collect()
}

/// Runs a message that must fail with `expected` and must leave storage untouched.
fn assert_rejected(deps: &mut Deps, env: Env, msg: ExecuteMsg, expected: ContractError) {
    let before = snapshot(deps);
    let err = execute(deps.as_mut(), env, mock_info(RELAYER, &[]), msg).unwrap_err();
    assert_eq!(err, expected);
    assert_eq!(snapshot(deps), before, "a rejected message changed storage");
}

// ---------------------------------------------------------------- full flow

#[test]
fn full_flow_keeps_the_books_balanced() {
    let (mut deps, key) = ready();
    let id = key.account_id.clone();
    // What the contract would actually hold on chain.
    let (mut held_mec, mut held_demo) = (POOL_SIZE + 5_000_000, POOL_SIZE + 5_000_000);
    let check_books = |deps: &Deps, held_mec: u128, held_demo: u128| {
        let (a, p) = (account(deps, &id), pool(deps));
        assert_eq!(p.mec_reserve.u128() + a.mec.u128(), held_mec);
        assert_eq!(p.demo_reserve.u128() + a.demo.u128(), held_demo);
    };
    check_books(&deps, held_mec, held_demo);

    // MEC -> DEMO. 1_000_000 * 997 * 10^10 / (10^10 * 1000 + 997_000_000) = 996_900.6
    let res = run(&mut deps, RELAYER, &[], signed_swap(&key, swap_auth(&key, 0, ASSET_MEC, 1_000_000, 996_900))).unwrap();
    assert!(res.messages.is_empty());
    let a = account(&deps, &id);
    assert_eq!((a.nonce, a.mec.u128(), a.demo.u128()), (1, 4_000_000, 5_996_900));
    let p = pool(&deps);
    assert_eq!((p.mec_reserve.u128(), p.demo_reserve.u128()), (POOL_SIZE + 1_000_000, POOL_SIZE - 996_900));
    check_books(&deps, held_mec, held_demo);

    // DEMO -> MEC, and the simulation query must predict it exactly.
    let simulate = QueryMsg::SimulateSwap { offer_asset: ASSET_DEMO, offer_amount: 2_000_000u128.into() };
    let predicted: SimulateSwapResponse = from_json(query(deps.as_ref(), mock_env(), simulate).unwrap()).unwrap();
    let product_before = p.mec_reserve.full_mul(p.demo_reserve);
    run(&mut deps, RELAYER, &[], signed_swap(&key, swap_auth(&key, 1, ASSET_DEMO, 2_000_000, 1))).unwrap();
    let a = account(&deps, &id);
    assert_eq!(a.nonce, 2);
    assert_eq!(a.demo.u128(), 3_996_900);
    assert_eq!(a.mec.u128(), 4_000_000 + predicted.receive_amount.u128());
    let p = pool(&deps);
    assert!(p.mec_reserve.full_mul(p.demo_reserve) >= product_before);
    check_books(&deps, held_mec, held_demo);

    // Withdraw MEC: the contract pays out with a bank transfer.
    let res = run(&mut deps, RELAYER, &[], signed_withdraw(&key, withdraw_auth(&key, 2, ASSET_MEC, 1_500_000, "friend"))).unwrap();
    assert_eq!(res.messages.len(), 1);
    assert_eq!(
        res.messages[0].msg,
        CosmosMsg::Bank(BankMsg::Send { to_address: "friend".into(), amount: coins(1_500_000, "umec") })
    );
    held_mec -= 1_500_000;
    check_books(&deps, held_mec, held_demo);

    // Withdraw DEMO: the contract tells the token contract to transfer.
    let res = run(&mut deps, RELAYER, &[], signed_withdraw(&key, withdraw_auth(&key, 3, ASSET_DEMO, 3_996_900, "friend"))).unwrap();
    assert_eq!(
        res.messages[0].msg,
        CosmosMsg::Wasm(WasmMsg::Execute {
            contract_addr: DEMO_TOKEN.into(),
            msg: to_json_binary(&Cw20ExecuteMsg::Transfer { recipient: "friend".into(), amount: 3_996_900u128.into() }).unwrap(),
            funds: vec![],
        })
    );
    held_demo -= 3_996_900;
    check_books(&deps, held_mec, held_demo);
    let a = account(&deps, &id);
    assert_eq!((a.nonce, a.demo.u128()), (4, 0));
}

#[test]
fn executes_authorizations_signed_by_the_browser_library() {
    let v = vectors();
    let mut deps = setup();
    seed_pool(&mut deps);
    run(&mut deps, USER_WALLET, &[], ExecuteMsg::Register { public_key: v.public_key.clone() }).unwrap();
    deposit(&mut deps, &v.account_id, 1_000_000, 1);

    run(&mut deps, RELAYER, &[], ExecuteMsg::Swap { auth: v.swap.auth, signature: v.swap.signature }).unwrap();
    let a = account(&deps, &v.account_id);
    assert_eq!((a.nonce, a.mec.u128(), a.demo.u128()), (1, 0, 996_901));

    let res = run(&mut deps, RELAYER, &[], ExecuteMsg::Withdraw { auth: v.withdraw.auth, signature: v.withdraw.signature }).unwrap();
    assert_eq!(res.messages.len(), 1);
    let a = account(&deps, &v.account_id);
    assert_eq!((a.nonce, a.demo.u128()), (2, 496_901));
}

// ---------------------------------------------------------------- register

#[test]
fn register_creates_account_once_and_never_resets_it() {
    let (mut deps, key) = ready();
    run(&mut deps, RELAYER, &[], signed_swap(&key, swap_auth(&key, 0, ASSET_MEC, 1000, 1))).unwrap();
    let before = snapshot(&deps);

    let again = ExecuteMsg::Register { public_key: key.public_key.clone().into() };
    let res = run(&mut deps, "someone-else", &[], again).unwrap();
    assert!(res.attributes.iter().any(|a| a.key == "created" && a.value == "false"));
    assert_eq!(snapshot(&deps), before);
    assert_eq!(account(&deps, &key.account_id).nonce, 1);
}

#[test]
fn register_rejects_bad_keys_and_funds() {
    let mut deps = setup();
    let key = TestKey::new(1);
    let short = ExecuteMsg::Register { public_key: key.public_key[1..].to_vec().into() };
    assert_rejected(&mut deps, mock_env(), short, ContractError::PublicKeyLength { expected: 1312, got: 1311 });

    let paid = ExecuteMsg::Register { public_key: key.public_key.clone().into() };
    assert_eq!(run(&mut deps, USER_WALLET, &coins(1, "umec"), paid).unwrap_err(), ContractError::FundsNotAccepted);
    assert!(!account(&deps, &key.account_id).registered);
}

// ---------------------------------------------------------------- deposits

#[test]
fn deposit_rules() {
    let mut deps = setup();
    let key = TestKey::new(1);
    let to = |id: &Binary| ExecuteMsg::DepositMec { account_id: id.clone() };
    let id = key.account_id.clone();

    // Not registered yet: both kinds of deposit are refused.
    assert_eq!(run(&mut deps, USER_WALLET, &coins(5, "umec"), to(&id)).unwrap_err(), ContractError::AccountNotRegistered);
    assert_eq!(
        demo_send(&mut deps, USER_WALLET, 5, Cw20HookMsg::Deposit { account_id: id.clone() }).unwrap_err(),
        ContractError::AccountNotRegistered
    );

    register(&mut deps, &key);
    let before = snapshot(&deps);
    assert_eq!(run(&mut deps, USER_WALLET, &[], to(&id)).unwrap_err(), ContractError::ZeroAmount);
    assert_eq!(run(&mut deps, USER_WALLET, &coins(0, "umec"), to(&id)).unwrap_err(), ContractError::ZeroAmount);
    assert_eq!(run(&mut deps, USER_WALLET, &coins(5, "uatom"), to(&id)).unwrap_err(), ContractError::UnsupportedAsset);
    let two = [Coin::new(5, "umec"), Coin::new(5, "uatom")];
    assert_eq!(run(&mut deps, USER_WALLET, &two, to(&id)).unwrap_err(), ContractError::UnsupportedAsset);
    assert_eq!(
        demo_send(&mut deps, USER_WALLET, 0, Cw20HookMsg::Deposit { account_id: id.clone() }).unwrap_err(),
        ContractError::ZeroAmount
    );
    // A different token contract calling `receive` is refused.
    let fake = Cw20ReceiveMsg {
        sender: USER_WALLET.into(),
        amount: 5u128.into(),
        msg: to_json_binary(&Cw20HookMsg::Deposit { account_id: id.clone() }).unwrap(),
    };
    assert_eq!(run(&mut deps, "faketoken", &[], ExecuteMsg::Receive(fake)).unwrap_err(), ContractError::UnsupportedAsset);
    assert_eq!(snapshot(&deps), before);

    // Deposits add up, and anyone may deposit to any account.
    deposit(&mut deps, &id, 7, 11);
    run(&mut deps, "stranger", &coins(3, "umec"), to(&id)).unwrap();
    let a = account(&deps, &id);
    assert_eq!((a.mec.u128(), a.demo.u128(), a.nonce), (10, 11, 0));
}

// ---------------------------------------------------------------- seeding

#[test]
fn seeding_is_seeder_only_and_once_per_side() {
    let mut deps = setup();
    let key = TestKey::new(1);
    register(&mut deps, &key);
    deposit(&mut deps, &key.account_id, 1000, 1000);

    assert_eq!(run(&mut deps, "stranger", &coins(10, "umec"), ExecuteMsg::SeedMec {}).unwrap_err(), ContractError::Unauthorized);
    assert_eq!(demo_send(&mut deps, "stranger", 10, Cw20HookMsg::SeedDemo {}).unwrap_err(), ContractError::Unauthorized);
    assert_eq!(run(&mut deps, SEEDER, &[], ExecuteMsg::SeedMec {}).unwrap_err(), ContractError::ZeroAmount);

    // Swaps wait for both sides; deposits and withdrawals do not.
    let early = signed_swap(&key, swap_auth(&key, 0, ASSET_MEC, 100, 1));
    assert_rejected(&mut deps, mock_env(), early, ContractError::PoolNotActive);
    run(&mut deps, SEEDER, &coins(500, "umec"), ExecuteMsg::SeedMec {}).unwrap();
    assert!(!pool(&deps).active);
    let half = signed_swap(&key, swap_auth(&key, 0, ASSET_MEC, 100, 1));
    assert_rejected(&mut deps, mock_env(), half, ContractError::PoolNotActive);
    run(&mut deps, RELAYER, &[], signed_withdraw(&key, withdraw_auth(&key, 0, ASSET_MEC, 1, "friend"))).unwrap();

    demo_send(&mut deps, SEEDER, 700, Cw20HookMsg::SeedDemo {}).unwrap();
    let p = pool(&deps);
    assert_eq!((p.mec_reserve.u128(), p.demo_reserve.u128(), p.active, p.fee_bps), (500, 700, true, 30));

    assert_eq!(run(&mut deps, SEEDER, &coins(1, "umec"), ExecuteMsg::SeedMec {}).unwrap_err(), ContractError::AlreadySeeded);
    assert_eq!(demo_send(&mut deps, SEEDER, 1, Cw20HookMsg::SeedDemo {}).unwrap_err(), ContractError::AlreadySeeded);
    // Seeding never touched the user's balances.
    let a = account(&deps, &key.account_id);
    assert_eq!((a.mec.u128(), a.demo.u128()), (999, 1000));
}

// ---------------------------------------------------------------- authorization

#[test]
fn tampering_with_any_swap_field_is_rejected() {
    let (mut deps, key) = ready();
    let signed = swap_auth(&key, 0, ASSET_MEC, 1_000_000, 900_000);
    let signature = sign_swap(&key, &mock_env(), &signed);
    let other = TestKey::new(2);
    register(&mut deps, &other);

    let edits: [(&str, fn(&mut SwapAuth)); 5] = [
        ("offer amount", |a| a.offer_amount = 1_000_001u128.into()),
        ("min receive", |a| a.min_receive = 1u128.into()),
        ("offer asset", |a| a.offer_asset = ASSET_DEMO),
        ("deadline", |a| a.deadline += 1),
        ("unknown asset", |a| a.offer_asset = 3),
    ];
    for (what, edit) in edits {
        let mut auth = signed.clone();
        edit(&mut auth);
        println!("tampered: {what}");
        let msg = ExecuteMsg::Swap { auth, signature: signature.clone() };
        assert_rejected(&mut deps, mock_env(), msg, ContractError::InvalidSignature);
    }
    // Pointing the same signature at another registered account fails too.
    let mut auth = signed.clone();
    auth.account_id = other.account_id.clone();
    let msg = ExecuteMsg::Swap { auth, signature: signature.clone() };
    assert_rejected(&mut deps, mock_env(), msg, ContractError::InvalidSignature);

    // The untouched authorization still works afterwards.
    run(&mut deps, RELAYER, &[], ExecuteMsg::Swap { auth: signed, signature }).unwrap();
}

#[test]
fn tampering_with_any_withdraw_field_is_rejected() {
    let (mut deps, key) = ready();
    let signed = withdraw_auth(&key, 0, ASSET_MEC, 1000, "friend");
    let signature = sign_withdraw(&key, &mock_env(), &signed);

    let edits: [fn(&mut WithdrawAuth); 4] = [
        |a| a.amount = 5_000_000u128.into(),
        |a| a.recipient = "thief".into(),
        |a| a.asset = ASSET_DEMO,
        |a| a.deadline += 1,
    ];
    for edit in edits {
        let mut auth = signed.clone();
        edit(&mut auth);
        let msg = ExecuteMsg::Withdraw { auth, signature: signature.clone() };
        assert_rejected(&mut deps, mock_env(), msg, ContractError::InvalidSignature);
    }
    run(&mut deps, RELAYER, &[], ExecuteMsg::Withdraw { auth: signed, signature }).unwrap();
}

#[test]
fn wrong_signatures_are_rejected() {
    let (mut deps, key) = ready();
    let auth = swap_auth(&key, 0, ASSET_MEC, 1000, 1);
    let env = mock_env();
    let bytes = swap_sign_bytes(&env.block.chain_id, env.contract.address.as_str(), &auth).unwrap();
    let good = key.sign(&bytes);
    let with = |signature: Vec<u8>| ExecuteMsg::Swap { auth: auth.clone(), signature: signature.into() };

    // Another key.
    assert_rejected(&mut deps, mock_env(), with(TestKey::new(2).sign(&bytes)), ContractError::InvalidSignature);
    // One flipped bit.
    let mut flipped = good.clone();
    flipped[100] ^= 0x04;
    assert_rejected(&mut deps, mock_env(), with(flipped), ContractError::InvalidSignature);
    // Right key and bytes, different context string.
    let other_context = key.sign_with_context(&bytes, b"metaearth-pq-dex/v2");
    assert_rejected(&mut deps, mock_env(), with(other_context), ContractError::InvalidSignature);
    // Wrong length, and empty.
    assert_rejected(&mut deps, mock_env(), with(good[..good.len() - 1].to_vec()), ContractError::InvalidSignature);
    assert_rejected(&mut deps, mock_env(), with(vec![]), ContractError::InvalidSignature);
    // A swap signature used for a withdrawal with the same nonce.
    let as_withdraw = ExecuteMsg::Withdraw {
        auth: withdraw_auth(&key, 0, ASSET_MEC, 1000, "friend"),
        signature: good.clone().into(),
    };
    assert_rejected(&mut deps, mock_env(), as_withdraw, ContractError::InvalidSignature);

    run(&mut deps, RELAYER, &[], with(good)).unwrap();
}

#[test]
fn authorization_for_another_chain_or_contract_is_rejected() {
    let (mut deps, key) = ready();
    let auth = swap_auth(&key, 0, ASSET_MEC, 1000, 1);

    // Signed for another chain, submitted here.
    let mut other_chain = mock_env();
    other_chain.block.chain_id = "mechain_400-1".into();
    let msg = ExecuteMsg::Swap { auth: auth.clone(), signature: sign_swap(&key, &other_chain, &auth) };
    assert_rejected(&mut deps, mock_env(), msg, ContractError::InvalidSignature);

    // Signed for another deployment of this contract, submitted here.
    let mut other_contract = mock_env();
    other_contract.contract.address = cosmwasm_std::Addr::unchecked("otherdeployment");
    let msg = ExecuteMsg::Swap { auth: auth.clone(), signature: sign_swap(&key, &other_contract, &auth) };
    assert_rejected(&mut deps, mock_env(), msg, ContractError::InvalidSignature);

    // The reverse view: signed for here, but this contract is running as the other deployment.
    let msg = signed_swap(&key, auth.clone());
    assert_rejected(&mut deps, other_contract, msg.clone(), ContractError::InvalidSignature);
    assert_rejected(&mut deps, other_chain, msg.clone(), ContractError::InvalidSignature);

    run(&mut deps, RELAYER, &[], msg).unwrap();
}

#[test]
fn replay_and_wrong_nonce_are_rejected() {
    let (mut deps, key) = ready();
    let first = signed_swap(&key, swap_auth(&key, 0, ASSET_MEC, 1000, 1));
    run(&mut deps, RELAYER, &[], first.clone()).unwrap();

    assert_rejected(&mut deps, mock_env(), first, ContractError::NonceMismatch { expected: 1, got: 0 });
    let skipped = signed_swap(&key, swap_auth(&key, 2, ASSET_MEC, 1000, 1));
    assert_rejected(&mut deps, mock_env(), skipped, ContractError::NonceMismatch { expected: 1, got: 2 });
    // A withdrawal shares the same counter.
    let stale = signed_withdraw(&key, withdraw_auth(&key, 0, ASSET_MEC, 1, "friend"));
    assert_rejected(&mut deps, mock_env(), stale, ContractError::NonceMismatch { expected: 1, got: 0 });
}

#[test]
fn expired_authorization_is_rejected() {
    let (mut deps, key) = ready();
    let now = mock_env().block.time.seconds();

    let mut auth = swap_auth(&key, 0, ASSET_MEC, 1000, 1);
    auth.deadline = now - 1;
    let msg = signed_swap(&key, auth);
    assert_rejected(&mut deps, mock_env(), msg, ContractError::Expired { deadline: now - 1, block_time: now });

    let mut auth = withdraw_auth(&key, 0, ASSET_MEC, 1, "friend");
    auth.deadline = now - 1;
    let msg = signed_withdraw(&key, auth);
    assert_rejected(&mut deps, mock_env(), msg, ContractError::Expired { deadline: now - 1, block_time: now });

    // Valid now, rejected one second after the deadline.
    let mut auth = swap_auth(&key, 0, ASSET_MEC, 1000, 1);
    auth.deadline = now;
    let msg = signed_swap(&key, auth);
    let mut later = mock_env();
    later.block.time = later.block.time.plus_seconds(1);
    assert_rejected(&mut deps, later, msg.clone(), ContractError::Expired { deadline: now, block_time: now + 1 });
    // Block time equal to the deadline is still in time.
    run(&mut deps, RELAYER, &[], msg).unwrap();
}

#[test]
fn unregistered_account_cannot_authorize() {
    let (mut deps, _) = ready();
    let ghost = TestKey::new(9);
    let msg = signed_swap(&ghost, swap_auth(&ghost, 0, ASSET_MEC, 1000, 1));
    assert_rejected(&mut deps, mock_env(), msg, ContractError::AccountNotRegistered);
    let msg = signed_withdraw(&ghost, withdraw_auth(&ghost, 0, ASSET_MEC, 1, "friend"));
    assert_rejected(&mut deps, mock_env(), msg, ContractError::AccountNotRegistered);
}

// ---------------------------------------------------------------- action failures

#[test]
fn failed_actions_change_nothing_and_keep_the_nonce() {
    let (mut deps, key) = ready();
    let balance_error = |required: u128| ContractError::InsufficientBalance {
        available: "5000000".into(),
        required: required.to_string(),
    };

    let too_much = signed_swap(&key, swap_auth(&key, 0, ASSET_MEC, 5_000_001, 1));
    assert_rejected(&mut deps, mock_env(), too_much, balance_error(5_000_001));

    // 1_000_000 in gives 996_900 out; asking for one more fails.
    let greedy = signed_swap(&key, swap_auth(&key, 0, ASSET_MEC, 1_000_000, 996_901));
    assert_rejected(
        &mut deps,
        mock_env(),
        greedy,
        ContractError::BelowMinReceive { output: "996900".into(), min_receive: "996901".into() },
    );

    let zero = signed_swap(&key, swap_auth(&key, 0, ASSET_MEC, 0, 0));
    assert_rejected(&mut deps, mock_env(), zero, ContractError::ZeroAmount);
    // Correctly signed, but for an asset that does not exist.
    let unknown = signed_swap(&key, swap_auth(&key, 0, 3, 1000, 1));
    assert_rejected(&mut deps, mock_env(), unknown, ContractError::UnsupportedAsset);

    let overdraw = signed_withdraw(&key, withdraw_auth(&key, 0, ASSET_DEMO, 5_000_001, "friend"));
    assert_rejected(&mut deps, mock_env(), overdraw, balance_error(5_000_001));
    let nothing = signed_withdraw(&key, withdraw_auth(&key, 0, ASSET_MEC, 0, "friend"));
    assert_rejected(&mut deps, mock_env(), nothing, ContractError::ZeroAmount);
    let unknown = signed_withdraw(&key, withdraw_auth(&key, 0, 0, 1, "friend"));
    assert_rejected(&mut deps, mock_env(), unknown, ContractError::UnsupportedAsset);

    // Nonce 0 was never used up, so a good authorization with nonce 0 still works.
    assert_eq!(account(&deps, &key.account_id).nonce, 0);
    run(&mut deps, RELAYER, &[], signed_swap(&key, swap_auth(&key, 0, ASSET_MEC, 1_000_000, 996_900))).unwrap();
}

#[test]
fn signed_operations_refuse_attached_funds() {
    let (mut deps, key) = ready();
    let swap = signed_swap(&key, swap_auth(&key, 0, ASSET_MEC, 1000, 1));
    assert_eq!(run(&mut deps, RELAYER, &coins(1, "umec"), swap).unwrap_err(), ContractError::FundsNotAccepted);
    let withdraw = signed_withdraw(&key, withdraw_auth(&key, 0, ASSET_MEC, 1, "friend"));
    assert_eq!(run(&mut deps, RELAYER, &coins(1, "umec"), withdraw).unwrap_err(), ContractError::FundsNotAccepted);
}

#[test]
fn submitter_identity_is_irrelevant() {
    let (mut deps, key) = ready();
    let other = TestKey::new(2);
    register(&mut deps, &other);

    for (nonce, sender) in ["relayer", "stranger", SEEDER, DEMO_TOKEN].into_iter().enumerate() {
        let msg = signed_swap(&key, swap_auth(&key, nonce as u64, ASSET_MEC, 1000, 1));
        run(&mut deps, sender, &[], msg).unwrap();
    }
    let a = account(&deps, &key.account_id);
    assert_eq!((a.nonce, a.mec.u128()), (4, 5_000_000 - 4000));
    // Only the signer's account moved.
    let b = account(&deps, &other.account_id);
    assert_eq!((b.nonce, b.mec.u128(), b.demo.u128()), (0, 0, 0));
}

// ---------------------------------------------------------------- queries

#[test]
fn queries_report_config_and_sign_bytes() {
    let (deps, key) = ready();
    let config: ConfigResponse = from_json(query(deps.as_ref(), mock_env(), QueryMsg::Config {}).unwrap()).unwrap();
    assert_eq!((config.demo_token.as_str(), config.seeder.as_str(), config.native_denom.as_str()), (DEMO_TOKEN, SEEDER, "umec"));

    let env = mock_env();
    let auth = swap_auth(&key, 0, ASSET_MEC, 1000, 1);
    let res: SignBytesResponse =
        from_json(query(deps.as_ref(), mock_env(), QueryMsg::SwapSignBytes { auth: auth.clone() }).unwrap()).unwrap();
    assert_eq!(res.sign_bytes.as_slice(), swap_sign_bytes(&env.block.chain_id, env.contract.address.as_str(), &auth).unwrap());

    let auth = withdraw_auth(&key, 0, ASSET_MEC, 1000, "friend");
    let res: SignBytesResponse =
        from_json(query(deps.as_ref(), mock_env(), QueryMsg::WithdrawSignBytes { auth: auth.clone() }).unwrap()).unwrap();
    assert_eq!(res.sign_bytes.as_slice(), withdraw_sign_bytes(&env.block.chain_id, env.contract.address.as_str(), &auth).unwrap());

    let unknown: AccountResponse = account(&deps, &Binary::from([0u8; 32]));
    assert_eq!(unknown, AccountResponse { registered: false, nonce: 0, mec: Uint128::zero(), demo: Uint128::zero() });

    let bad = QueryMsg::SimulateSwap { offer_asset: 9, offer_amount: 1u128.into() };
    assert!(query(deps.as_ref(), mock_env(), bad).is_err());
}

#[test]
fn instantiate_refuses_funds() {
    let mut deps = mock_dependencies();
    let msg = InstantiateMsg { demo_token: DEMO_TOKEN.into() };
    let err = instantiate(deps.as_mut(), mock_env(), mock_info(SEEDER, &coins(1, "umec")), msg).unwrap_err();
    assert_eq!(err, ContractError::FundsNotAccepted);
}
