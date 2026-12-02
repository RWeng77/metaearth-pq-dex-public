//! Messages and queries the contract accepts, and what the queries return.

use cosmwasm_std::{Addr, Binary, Uint128};
use serde::{Deserialize, Serialize};

/// Asset numbers used in messages and in the signed bytes.
pub const ASSET_MEC: u8 = 1;
pub const ASSET_DEMO: u8 = 2;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct InstantiateMsg {
    /// Address of the CW20 contract used as the DEMO asset. Cannot be changed later.
    pub demo_token: String,
}

/// What the account owner signs to swap. Every field is covered by the signature,
/// together with the chain ID and this contract's address, which the contract reads itself.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SwapAuth {
    pub account_id: Binary,
    pub nonce: u64,
    /// Unix time in seconds. Valid while block time <= deadline.
    pub deadline: u64,
    pub offer_asset: u8,
    pub offer_amount: Uint128,
    pub min_receive: Uint128,
}

/// What the account owner signs to withdraw.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct WithdrawAuth {
    pub account_id: Binary,
    pub nonce: u64,
    /// Unix time in seconds. Valid while block time <= deadline.
    pub deadline: u64,
    pub asset: u8,
    pub amount: Uint128,
    pub recipient: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ExecuteMsg {
    /// Create an account for an ML-DSA-44 public key. Anyone may register any key.
    /// Registering a key that already has an account changes nothing.
    Register { public_key: Binary },
    /// Credit the attached `umec` to a registered account.
    DepositMec { account_id: Binary },
    /// Called by the DEMO token contract when someone uses its `send`.
    /// The inner message is a `Cw20HookMsg`.
    Receive(Cw20ReceiveMsg),
    /// One-time: the address that created this contract puts the attached `umec` into the pool.
    SeedMec {},
    /// Swap inside the account. Anyone may submit it; only the signature matters.
    Swap { auth: SwapAuth, signature: Binary },
    /// Pay out from the account to `auth.recipient`. Anyone may submit it.
    Withdraw { auth: WithdrawAuth, signature: Binary },
}

/// The standard CW20 "tokens were sent to you" notification.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Cw20ReceiveMsg {
    /// Who called `send` on the token contract.
    pub sender: String,
    pub amount: Uint128,
    pub msg: Binary,
}

/// What a DEMO `send` to this contract can ask for.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Cw20HookMsg {
    /// Credit the sent DEMO to a registered account.
    Deposit { account_id: Binary },
    /// One-time: the address that created this contract puts the sent DEMO into the pool.
    SeedDemo {},
}

/// The one CW20 message this contract sends: paying out DEMO on withdrawal.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Cw20ExecuteMsg {
    Transfer { recipient: String, amount: Uint128 },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum QueryMsg {
    Account { account_id: Binary },
    Pool {},
    SimulateSwap { offer_asset: u8, offer_amount: Uint128 },
    Config {},
    /// The exact bytes the contract would verify a swap signature against.
    SwapSignBytes { auth: SwapAuth },
    /// The exact bytes the contract would verify a withdrawal signature against.
    WithdrawSignBytes { auth: WithdrawAuth },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AccountResponse {
    pub registered: bool,
    /// The nonce the next authorization must carry.
    pub nonce: u64,
    pub mec: Uint128,
    pub demo: Uint128,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PoolResponse {
    pub mec_reserve: Uint128,
    pub demo_reserve: Uint128,
    /// Fee in hundredths of a percent: 30 means 0.3%.
    pub fee_bps: u64,
    /// True once both sides have been seeded; swaps fail before that.
    pub active: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SimulateSwapResponse {
    pub receive_amount: Uint128,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ConfigResponse {
    pub demo_token: Addr,
    pub seeder: Addr,
    pub native_denom: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SignBytesResponse {
    pub sign_bytes: Binary,
}
