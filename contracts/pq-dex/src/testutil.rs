//! Helpers shared by the unit tests.

use cosmwasm_std::{from_json, Binary};
use fips204::ml_dsa_44;
use fips204::traits::{KeyGen, SerDes, Signer};
use serde::Deserialize;

use crate::auth::{account_id, CONTEXT};
use crate::msg::{SwapAuth, WithdrawAuth};

/// A deterministic ML-DSA-44 key pair for tests.
pub struct TestKey {
    pub public_key: Vec<u8>,
    pub account_id: Binary,
    private_key: ml_dsa_44::PrivateKey,
}

impl TestKey {
    pub fn new(seed: u8) -> Self {
        let (public, private_key) = ml_dsa_44::KG::keygen_from_seed(&[seed; 32]);
        let public_key = public.into_bytes().to_vec();
        let account_id = Binary::from(account_id(&public_key));
        TestKey { public_key, account_id, private_key }
    }

    pub fn sign(&self, message: &[u8]) -> Vec<u8> {
        self.sign_with_context(message, CONTEXT)
    }

    pub fn sign_with_context(&self, message: &[u8], context: &[u8]) -> Vec<u8> {
        self.private_key
            .try_sign_with_seed(&[9u8; 32], message, context)
            .unwrap()
            .to_vec()
    }
}

/// Authorizations encoded and signed by `e2e/gen-vector.ts` with @noble/post-quantum,
/// the library the browser uses. They target the mock environment's chain ID and
/// contract address, so the unit tests can execute them.
#[derive(Deserialize)]
pub struct Vectors {
    pub context: Binary,
    pub chain_id: String,
    pub contract: String,
    pub public_key: Binary,
    pub account_id: Binary,
    pub swap: SignedVector<SwapAuth>,
    pub withdraw: SignedVector<WithdrawAuth>,
}

#[derive(Deserialize)]
pub struct SignedVector<T> {
    pub auth: T,
    pub sign_bytes: Binary,
    pub signature: Binary,
}

pub fn vectors() -> Vectors {
    from_json(include_bytes!("../testdata/auth-vectors.json")).unwrap()
}
