//! What the contract stores.
//!
//! Invariant: for each asset, what the contract actually holds equals the pool
//! reserve plus the sum of all account balances.

use cosmwasm_std::{Addr, Binary, Uint128};
use cw_storage_plus::{Item, Map};
use serde::{Deserialize, Serialize};

/// The chain's native coin, called MEC in the interface.
pub const NATIVE_DENOM: &str = "umec";

/// Written once at creation, never changed.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Config {
    pub demo_token: Addr,
    /// The address that created the contract. Its only power is seeding each side
    /// of the pool once.
    pub seeder: Addr,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Pool {
    pub mec_reserve: Uint128,
    pub demo_reserve: Uint128,
    pub mec_seeded: bool,
    pub demo_seeded: bool,
}

impl Pool {
    pub fn active(&self) -> bool {
        self.mec_seeded && self.demo_seeded
    }
}

pub const CONFIG: Item<Config> = Item::new("config");
pub const POOL: Item<Pool> = Item::new("pool");

/// account id (sha256 of the public key) -> public key. Never overwritten.
pub const PUBLIC_KEYS: Map<&[u8], Binary> = Map::new("pk");
/// account id -> nonce the next authorization must carry. Kept apart from the
/// public key so that bumping it does not rewrite 1312 bytes.
pub const NONCES: Map<&[u8], u64> = Map::new("nonce");
/// (account id, asset number) -> amount held for that account.
pub const BALANCES: Map<(&[u8], u8), Uint128> = Map::new("bal");
