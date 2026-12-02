//! Read-only queries.

use cosmwasm_std::{Binary, Deps, Env, StdError, StdResult, Uint128};

use crate::amm;
use crate::auth;
use crate::msg::{
    AccountResponse, ConfigResponse, PoolResponse, SignBytesResponse, SimulateSwapResponse,
    SwapAuth, WithdrawAuth, ASSET_DEMO, ASSET_MEC,
};
use crate::state::{BALANCES, CONFIG, NATIVE_DENOM, NONCES, POOL, PUBLIC_KEYS};

pub fn account(deps: Deps, account_id: Binary) -> StdResult<AccountResponse> {
    let id = account_id.as_slice();
    Ok(AccountResponse {
        registered: PUBLIC_KEYS.has(deps.storage, id),
        nonce: NONCES.may_load(deps.storage, id)?.unwrap_or_default(),
        mec: BALANCES.may_load(deps.storage, (id, ASSET_MEC))?.unwrap_or_default(),
        demo: BALANCES.may_load(deps.storage, (id, ASSET_DEMO))?.unwrap_or_default(),
    })
}

pub fn pool(deps: Deps) -> StdResult<PoolResponse> {
    let pool = POOL.load(deps.storage)?;
    Ok(PoolResponse {
        mec_reserve: pool.mec_reserve,
        demo_reserve: pool.demo_reserve,
        fee_bps: amm::FEE_BPS,
        active: pool.active(),
    })
}

/// What a swap of this size would return right now. Uses the same function as the real swap.
pub fn simulate_swap(deps: Deps, offer_asset: u8, offer_amount: Uint128) -> StdResult<SimulateSwapResponse> {
    let pool = POOL.load(deps.storage)?;
    let as_std = |e: crate::error::ContractError| StdError::generic_err(e.to_string());
    if !pool.active() {
        return Err(as_std(crate::error::ContractError::PoolNotActive));
    }
    let (reserve_in, reserve_out) = match offer_asset {
        ASSET_MEC => (pool.mec_reserve, pool.demo_reserve),
        ASSET_DEMO => (pool.demo_reserve, pool.mec_reserve),
        _ => return Err(as_std(crate::error::ContractError::UnsupportedAsset)),
    };
    let receive_amount = amm::swap_output(offer_amount, reserve_in, reserve_out).map_err(as_std)?;
    Ok(SimulateSwapResponse { receive_amount })
}

pub fn config(deps: Deps) -> StdResult<ConfigResponse> {
    let config = CONFIG.load(deps.storage)?;
    Ok(ConfigResponse {
        demo_token: config.demo_token,
        seeder: config.seeder,
        native_denom: NATIVE_DENOM.to_string(),
    })
}

pub fn swap_sign_bytes(env: Env, auth: SwapAuth) -> StdResult<SignBytesResponse> {
    let bytes = auth::swap_sign_bytes(&env.block.chain_id, env.contract.address.as_str(), &auth)?;
    Ok(SignBytesResponse { sign_bytes: bytes.into() })
}

pub fn withdraw_sign_bytes(env: Env, auth: WithdrawAuth) -> StdResult<SignBytesResponse> {
    let bytes = auth::withdraw_sign_bytes(&env.block.chain_id, env.contract.address.as_str(), &auth)?;
    Ok(SignBytesResponse { sign_bytes: bytes.into() })
}
