//! Post-quantum authorized DEX for ME Hub.
//!
//! Users deposit MEC (native `umec`) and DEMO (a CW20 token) into accounts identified
//! by an ML-DSA-44 public key. Swapping and withdrawing need a signature from that key;
//! the wallet that submits the transaction only pays the fee and has no say.
//!
//! The contract has no admin and no way to change a key, the token, or the pool.

pub mod amm;
pub mod auth;
pub mod error;
pub mod execute;
pub mod msg;
pub mod query;
pub mod state;

#[cfg(test)]
mod testutil;
#[cfg(test)]
mod tests;

use cosmwasm_std::{
    entry_point, to_json_binary, Binary, Deps, DepsMut, Env, MessageInfo, Response, StdResult,
};

use crate::error::ContractError;
use crate::msg::{ExecuteMsg, InstantiateMsg, QueryMsg};
use crate::state::{Config, Pool, CONFIG, POOL};

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn instantiate(
    deps: DepsMut,
    _env: Env,
    info: MessageInfo,
    msg: InstantiateMsg,
) -> Result<Response, ContractError> {
    if !info.funds.is_empty() {
        return Err(ContractError::FundsNotAccepted);
    }
    let config = Config {
        demo_token: deps.api.addr_validate(&msg.demo_token)?,
        seeder: info.sender,
    };
    CONFIG.save(deps.storage, &config)?;
    POOL.save(deps.storage, &Pool::default())?;
    Ok(Response::new()
        .add_attribute("action", "instantiate")
        .add_attribute("demo_token", config.demo_token)
        .add_attribute("seeder", config.seeder))
}

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn execute(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    msg: ExecuteMsg,
) -> Result<Response, ContractError> {
    match msg {
        ExecuteMsg::Register { public_key } => execute::register(deps, info, public_key),
        ExecuteMsg::DepositMec { account_id } => execute::deposit_mec(deps, info, account_id),
        ExecuteMsg::Receive(wrapper) => execute::receive_cw20(deps, info, wrapper),
        ExecuteMsg::SeedMec {} => execute::seed_mec(deps, info),
        ExecuteMsg::Swap { auth, signature } => execute::swap(deps, env, info, auth, signature),
        ExecuteMsg::Withdraw { auth, signature } => execute::withdraw(deps, env, info, auth, signature),
    }
}

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn query(deps: Deps, env: Env, msg: QueryMsg) -> StdResult<Binary> {
    match msg {
        QueryMsg::Account { account_id } => to_json_binary(&query::account(deps, account_id)?),
        QueryMsg::Pool {} => to_json_binary(&query::pool(deps)?),
        QueryMsg::SimulateSwap { offer_asset, offer_amount } => {
            to_json_binary(&query::simulate_swap(deps, offer_asset, offer_amount)?)
        }
        QueryMsg::Config {} => to_json_binary(&query::config(deps)?),
        QueryMsg::SwapSignBytes { auth } => to_json_binary(&query::swap_sign_bytes(env, auth)?),
        QueryMsg::WithdrawSignBytes { auth } => to_json_binary(&query::withdraw_sign_bytes(env, auth)?),
    }
}
