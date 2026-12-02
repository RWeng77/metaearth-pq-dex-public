//! State-changing operations.
//!
//! Register, deposit and seeding need no post-quantum signature. Swap and withdraw
//! are authorized only by the account's ML-DSA-44 signature: who submits the
//! transaction is never looked at.

use cosmwasm_std::{
    from_json, to_json_binary, BankMsg, Binary, Coin, CosmosMsg, DepsMut, Env, MessageInfo,
    Response, Storage, Uint128, WasmMsg,
};

use crate::amm;
use crate::auth;
use crate::error::ContractError;
use crate::msg::{
    Cw20ExecuteMsg, Cw20HookMsg, Cw20ReceiveMsg, SwapAuth, WithdrawAuth, ASSET_DEMO, ASSET_MEC,
};
use crate::state::{BALANCES, CONFIG, NATIVE_DENOM, NONCES, POOL, PUBLIC_KEYS};

fn nonpayable(info: &MessageInfo) -> Result<(), ContractError> {
    if info.funds.is_empty() {
        Ok(())
    } else {
        Err(ContractError::FundsNotAccepted)
    }
}

/// The attached funds must be exactly one non-zero `umec` coin.
fn attached_mec(info: &MessageInfo) -> Result<Uint128, ContractError> {
    match info.funds.as_slice() {
        [] => Err(ContractError::ZeroAmount),
        [coin] if coin.denom == NATIVE_DENOM => {
            if coin.amount.is_zero() {
                Err(ContractError::ZeroAmount)
            } else {
                Ok(coin.amount)
            }
        }
        _ => Err(ContractError::UnsupportedAsset),
    }
}

fn check_asset(asset: u8) -> Result<(), ContractError> {
    match asset {
        ASSET_MEC | ASSET_DEMO => Ok(()),
        _ => Err(ContractError::UnsupportedAsset),
    }
}

fn require_registered(storage: &dyn Storage, account_id: &[u8]) -> Result<(), ContractError> {
    if PUBLIC_KEYS.has(storage, account_id) {
        Ok(())
    } else {
        Err(ContractError::AccountNotRegistered)
    }
}

fn credit(
    storage: &mut dyn Storage,
    account_id: &[u8],
    asset: u8,
    amount: Uint128,
) -> Result<(), ContractError> {
    let balance = BALANCES.may_load(storage, (account_id, asset))?.unwrap_or_default();
    BALANCES.save(storage, (account_id, asset), &balance.checked_add(amount).map_err(cosmwasm_std::StdError::from)?)?;
    Ok(())
}

fn debit(
    storage: &mut dyn Storage,
    account_id: &[u8],
    asset: u8,
    amount: Uint128,
) -> Result<(), ContractError> {
    let balance = BALANCES.may_load(storage, (account_id, asset))?.unwrap_or_default();
    if balance < amount {
        return Err(ContractError::InsufficientBalance {
            available: balance.to_string(),
            required: amount.to_string(),
        });
    }
    BALANCES.save(storage, (account_id, asset), &(balance - amount))?;
    Ok(())
}

pub fn register(deps: DepsMut, info: MessageInfo, public_key: Binary) -> Result<Response, ContractError> {
    nonpayable(&info)?;
    auth::parse_public_key(&public_key)?;
    let id = auth::account_id(&public_key);
    // An existing account is left untouched. In particular its nonce is never
    // reset, which would make old authorizations replayable.
    let created = !PUBLIC_KEYS.has(deps.storage, &id);
    if created {
        PUBLIC_KEYS.save(deps.storage, &id, &public_key)?;
        NONCES.save(deps.storage, &id, &0)?;
    }
    Ok(Response::new()
        .add_attribute("action", "register")
        .add_attribute("account_id", Binary::from(id).to_base64())
        .add_attribute("created", created.to_string()))
}

pub fn deposit_mec(deps: DepsMut, info: MessageInfo, account_id: Binary) -> Result<Response, ContractError> {
    let amount = attached_mec(&info)?;
    require_registered(deps.storage, &account_id)?;
    credit(deps.storage, &account_id, ASSET_MEC, amount)?;
    Ok(Response::new()
        .add_attribute("action", "deposit")
        .add_attribute("account_id", account_id.to_base64())
        .add_attribute("asset", ASSET_MEC.to_string())
        .add_attribute("amount", amount))
}

pub fn seed_mec(deps: DepsMut, info: MessageInfo) -> Result<Response, ContractError> {
    if info.sender != CONFIG.load(deps.storage)?.seeder {
        return Err(ContractError::Unauthorized);
    }
    let mut pool = POOL.load(deps.storage)?;
    if pool.mec_seeded {
        return Err(ContractError::AlreadySeeded);
    }
    let amount = attached_mec(&info)?;
    pool.mec_reserve = amount;
    pool.mec_seeded = true;
    POOL.save(deps.storage, &pool)?;
    Ok(Response::new()
        .add_attribute("action", "seed")
        .add_attribute("asset", ASSET_MEC.to_string())
        .add_attribute("amount", amount))
}

/// Handles DEMO arriving through the token contract's `send`.
pub fn receive_cw20(deps: DepsMut, info: MessageInfo, wrapper: Cw20ReceiveMsg) -> Result<Response, ContractError> {
    nonpayable(&info)?;
    let config = CONFIG.load(deps.storage)?;
    // Only the configured DEMO contract counts. Any other token is refused,
    // which makes that token's `send` fail and return the tokens to the sender.
    if info.sender != config.demo_token {
        return Err(ContractError::UnsupportedAsset);
    }
    let amount = wrapper.amount;
    if amount.is_zero() {
        return Err(ContractError::ZeroAmount);
    }
    match from_json(&wrapper.msg)? {
        Cw20HookMsg::Deposit { account_id } => {
            require_registered(deps.storage, &account_id)?;
            credit(deps.storage, &account_id, ASSET_DEMO, amount)?;
            Ok(Response::new()
                .add_attribute("action", "deposit")
                .add_attribute("account_id", account_id.to_base64())
                .add_attribute("asset", ASSET_DEMO.to_string())
                .add_attribute("amount", amount))
        }
        Cw20HookMsg::SeedDemo {} => {
            if wrapper.sender != config.seeder.as_str() {
                return Err(ContractError::Unauthorized);
            }
            let mut pool = POOL.load(deps.storage)?;
            if pool.demo_seeded {
                return Err(ContractError::AlreadySeeded);
            }
            pool.demo_reserve = amount;
            pool.demo_seeded = true;
            POOL.save(deps.storage, &pool)?;
            Ok(Response::new()
                .add_attribute("action", "seed")
                .add_attribute("asset", ASSET_DEMO.to_string())
                .add_attribute("amount", amount))
        }
    }
}

/// Steps 1 to 4 of every signed operation, cheapest first so that a stale or
/// expired authorization fails before the expensive signature check:
/// account exists, nonce matches, not expired, signature valid.
fn check_authorization(
    storage: &dyn Storage,
    env: &Env,
    account_id: &[u8],
    nonce: u64,
    deadline: u64,
    sign_bytes: impl FnOnce() -> Result<Vec<u8>, cosmwasm_std::StdError>,
    signature: &[u8],
) -> Result<(), ContractError> {
    let public_key = PUBLIC_KEYS
        .may_load(storage, account_id)?
        .ok_or(ContractError::AccountNotRegistered)?;
    let expected = NONCES.load(storage, account_id)?;
    if nonce != expected {
        return Err(ContractError::NonceMismatch { expected, got: nonce });
    }
    let block_time = env.block.time.seconds();
    if block_time > deadline {
        return Err(ContractError::Expired { deadline, block_time });
    }
    auth::verify(&public_key, &sign_bytes()?, signature)
}

/// Step 6: runs only after the action itself succeeded. A failed transaction
/// keeps no state at all, so a failed authorization does not use up its nonce.
fn consume_nonce(storage: &mut dyn Storage, account_id: &[u8], nonce: u64) -> Result<(), ContractError> {
    let next = nonce.checked_add(1).ok_or(ContractError::NonceMismatch { expected: nonce, got: nonce })?;
    NONCES.save(storage, account_id, &next)?;
    Ok(())
}

pub fn swap(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    auth: SwapAuth,
    signature: Binary,
) -> Result<Response, ContractError> {
    nonpayable(&info)?;
    // The chain ID and contract address come from the chain itself, never from the
    // transaction, so an authorization made for another chain or contract cannot match.
    check_authorization(
        deps.storage,
        &env,
        &auth.account_id,
        auth.nonce,
        auth.deadline,
        || auth::swap_sign_bytes(&env.block.chain_id, env.contract.address.as_str(), &auth),
        &signature,
    )?;

    check_asset(auth.offer_asset)?;
    let mut pool = POOL.load(deps.storage)?;
    if !pool.active() {
        return Err(ContractError::PoolNotActive);
    }
    let offer_is_mec = auth.offer_asset == ASSET_MEC;
    let (receive_asset, reserve_in, reserve_out) = if offer_is_mec {
        (ASSET_DEMO, pool.mec_reserve, pool.demo_reserve)
    } else {
        (ASSET_MEC, pool.demo_reserve, pool.mec_reserve)
    };
    let output = amm::swap_output(auth.offer_amount, reserve_in, reserve_out)?;
    if output < auth.min_receive {
        return Err(ContractError::BelowMinReceive {
            output: output.to_string(),
            min_receive: auth.min_receive.to_string(),
        });
    }

    debit(deps.storage, &auth.account_id, auth.offer_asset, auth.offer_amount)?;
    credit(deps.storage, &auth.account_id, receive_asset, output)?;
    // The whole offer, fee included, joins the pool.
    let new_in = reserve_in.checked_add(auth.offer_amount).map_err(cosmwasm_std::StdError::from)?;
    let new_out = reserve_out - output;
    if offer_is_mec {
        pool.mec_reserve = new_in;
        pool.demo_reserve = new_out;
    } else {
        pool.demo_reserve = new_in;
        pool.mec_reserve = new_out;
    }
    POOL.save(deps.storage, &pool)?;
    consume_nonce(deps.storage, &auth.account_id, auth.nonce)?;

    Ok(Response::new()
        .add_attribute("action", "swap")
        .add_attribute("account_id", auth.account_id.to_base64())
        .add_attribute("nonce", auth.nonce.to_string())
        .add_attribute("offer_asset", auth.offer_asset.to_string())
        .add_attribute("offer_amount", auth.offer_amount)
        .add_attribute("receive_asset", receive_asset.to_string())
        .add_attribute("receive_amount", output))
}

pub fn withdraw(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    auth: WithdrawAuth,
    signature: Binary,
) -> Result<Response, ContractError> {
    nonpayable(&info)?;
    check_authorization(
        deps.storage,
        &env,
        &auth.account_id,
        auth.nonce,
        auth.deadline,
        || auth::withdraw_sign_bytes(&env.block.chain_id, env.contract.address.as_str(), &auth),
        &signature,
    )?;

    check_asset(auth.asset)?;
    if auth.amount.is_zero() {
        return Err(ContractError::ZeroAmount);
    }
    let recipient = deps.api.addr_validate(&auth.recipient)?;
    debit(deps.storage, &auth.account_id, auth.asset, auth.amount)?;
    consume_nonce(deps.storage, &auth.account_id, auth.nonce)?;

    let payout: CosmosMsg = if auth.asset == ASSET_MEC {
        BankMsg::Send {
            to_address: recipient.to_string(),
            amount: vec![Coin::new(auth.amount.u128(), NATIVE_DENOM)],
        }
        .into()
    } else {
        WasmMsg::Execute {
            contract_addr: CONFIG.load(deps.storage)?.demo_token.to_string(),
            msg: to_json_binary(&Cw20ExecuteMsg::Transfer {
                recipient: recipient.to_string(),
                amount: auth.amount,
            })?,
            funds: vec![],
        }
        .into()
    };

    Ok(Response::new()
        .add_message(payout)
        .add_attribute("action", "withdraw")
        .add_attribute("account_id", auth.account_id.to_base64())
        .add_attribute("nonce", auth.nonce.to_string())
        .add_attribute("asset", auth.asset.to_string())
        .add_attribute("amount", auth.amount)
        .add_attribute("recipient", recipient))
}
