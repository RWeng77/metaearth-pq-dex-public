//! Post-quantum authorization: the bytes that get signed, and signature verification.
//! Pure functions: no storage, no chain environment.
//!
//! `e2e/auth-encoding.ts` builds the same bytes on the signing side. The two must
//! match byte for byte; `testdata/auth-vectors.json` pins that.

use cosmwasm_std::StdError;
use fips204::ml_dsa_44;
use fips204::traits::{SerDes, Verifier};
use sha2::{Digest, Sha256};

use crate::error::ContractError;
use crate::msg::{SwapAuth, WithdrawAuth};

/// FIPS 204 context string. A signature made with any other context never verifies here.
pub const CONTEXT: &[u8] = b"metaearth-pq-dex/v1";

pub const FORMAT_VERSION: u8 = 1;
pub const ACTION_SWAP: u8 = 1;
pub const ACTION_WITHDRAW: u8 = 2;
pub const ACCOUNT_ID_LEN: usize = 32;

/// The account id of a public key: its SHA-256.
pub fn account_id(public_key: &[u8]) -> Vec<u8> {
    Sha256::digest(public_key).to_vec()
}

/// Checks that the bytes are a well-formed ML-DSA-44 public key.
pub fn parse_public_key(bytes: &[u8]) -> Result<ml_dsa_44::PublicKey, ContractError> {
    let array: [u8; ml_dsa_44::PK_LEN] =
        bytes.try_into().map_err(|_| ContractError::PublicKeyLength {
            expected: ml_dsa_44::PK_LEN,
            got: bytes.len(),
        })?;
    ml_dsa_44::PublicKey::try_from_bytes(array).map_err(|_| ContractError::PublicKeyEncoding)
}

/// Pure ML-DSA-44 verification (no pre-hash) with the fixed context string.
/// A signature of the wrong length is simply invalid.
pub fn verify(public_key: &[u8], message: &[u8], signature: &[u8]) -> Result<(), ContractError> {
    let key = parse_public_key(public_key)?;
    let signature: [u8; ml_dsa_44::SIG_LEN] =
        signature.try_into().map_err(|_| ContractError::InvalidSignature)?;
    if key.verify(message, &signature, CONTEXT) {
        Ok(())
    } else {
        Err(ContractError::InvalidSignature)
    }
}

/// Text with a 2-byte big-endian length in front.
fn put_text(out: &mut Vec<u8>, text: &str) -> Result<(), StdError> {
    let len = u16::try_from(text.len())
        .map_err(|_| StdError::generic_err("text field is longer than 65535 bytes"))?;
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(text.as_bytes());
    Ok(())
}

/// Fields shared by every action, in signing order.
fn header(
    action: u8,
    chain_id: &str,
    contract: &str,
    account_id: &[u8],
    nonce: u64,
    deadline: u64,
) -> Result<Vec<u8>, StdError> {
    if account_id.len() != ACCOUNT_ID_LEN {
        return Err(StdError::generic_err("account id must be 32 bytes"));
    }
    let mut out = Vec::with_capacity(192);
    out.push(FORMAT_VERSION);
    out.push(action);
    put_text(&mut out, chain_id)?;
    put_text(&mut out, contract)?;
    out.extend_from_slice(account_id);
    out.extend_from_slice(&nonce.to_be_bytes());
    out.extend_from_slice(&deadline.to_be_bytes());
    Ok(out)
}

/// The bytes a swap signature covers. All integers are big-endian and fixed width.
pub fn swap_sign_bytes(chain_id: &str, contract: &str, auth: &SwapAuth) -> Result<Vec<u8>, StdError> {
    let mut out = header(ACTION_SWAP, chain_id, contract, &auth.account_id, auth.nonce, auth.deadline)?;
    out.push(auth.offer_asset);
    out.extend_from_slice(&auth.offer_amount.to_be_bytes());
    out.extend_from_slice(&auth.min_receive.to_be_bytes());
    Ok(out)
}

/// The bytes a withdrawal signature covers.
pub fn withdraw_sign_bytes(
    chain_id: &str,
    contract: &str,
    auth: &WithdrawAuth,
) -> Result<Vec<u8>, StdError> {
    let mut out =
        header(ACTION_WITHDRAW, chain_id, contract, &auth.account_id, auth.nonce, auth.deadline)?;
    out.push(auth.asset);
    out.extend_from_slice(&auth.amount.to_be_bytes());
    put_text(&mut out, &auth.recipient)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{vectors, TestKey};
    use cosmwasm_std::{Binary, Uint128};

    fn swap_auth() -> SwapAuth {
        SwapAuth {
            account_id: Binary::from([0xabu8; 32]),
            nonce: 7,
            deadline: 1_800_000_000,
            offer_asset: 1,
            offer_amount: Uint128::new(1_000_000),
            min_receive: Uint128::new(990_000),
        }
    }

    #[test]
    fn swap_layout_is_exactly_as_documented() {
        let bytes = swap_sign_bytes("chain-1", "me1contract", &swap_auth()).unwrap();
        let mut expected = vec![1u8, 1];
        expected.extend([0, 7]);
        expected.extend(b"chain-1");
        expected.extend([0, 11]);
        expected.extend(b"me1contract");
        expected.extend([0xab; 32]);
        expected.extend(7u64.to_be_bytes());
        expected.extend(1_800_000_000u64.to_be_bytes());
        expected.push(1);
        expected.extend(1_000_000u128.to_be_bytes());
        expected.extend(990_000u128.to_be_bytes());
        assert_eq!(bytes, expected);
        assert_eq!(bytes.len(), 2 + 9 + 13 + 32 + 16 + 1 + 32);
    }

    #[test]
    fn withdraw_layout_is_exactly_as_documented() {
        let auth = WithdrawAuth {
            account_id: Binary::from([0xcdu8; 32]),
            nonce: 0,
            deadline: 5,
            asset: 2,
            amount: Uint128::new(42),
            recipient: "me1friend".into(),
        };
        let bytes = withdraw_sign_bytes("c", "k", &auth).unwrap();
        let mut expected = vec![1u8, 2, 0, 1, b'c', 0, 1, b'k'];
        expected.extend([0xcd; 32]);
        expected.extend(0u64.to_be_bytes());
        expected.extend(5u64.to_be_bytes());
        expected.push(2);
        expected.extend(42u128.to_be_bytes());
        expected.extend([0, 9]);
        expected.extend(b"me1friend");
        assert_eq!(bytes, expected);
    }

    #[test]
    fn every_field_changes_the_bytes() {
        let base = swap_sign_bytes("chain-1", "me1contract", &swap_auth()).unwrap();
        let mut variants = vec![
            swap_sign_bytes("chain-2", "me1contract", &swap_auth()).unwrap(),
            swap_sign_bytes("chain-1", "me1contracu", &swap_auth()).unwrap(),
        ];
        let edits: [fn(&mut SwapAuth); 6] = [
            |a| a.account_id = Binary::from([0xacu8; 32]),
            |a| a.nonce += 1,
            |a| a.deadline += 1,
            |a| a.offer_asset = 2,
            |a| a.offer_amount += Uint128::one(),
            |a| a.min_receive += Uint128::one(),
        ];
        for edit in edits {
            let mut auth = swap_auth();
            edit(&mut auth);
            variants.push(swap_sign_bytes("chain-1", "me1contract", &auth).unwrap());
        }
        for (i, variant) in variants.iter().enumerate() {
            assert_ne!(variant, &base, "variant {i}");
        }
    }

    #[test]
    fn length_prefix_stops_text_fields_from_sliding_into_each_other() {
        let a = swap_sign_bytes("ab", "c", &swap_auth()).unwrap();
        let b = swap_sign_bytes("a", "bc", &swap_auth()).unwrap();
        assert_ne!(a, b);
    }

    #[test]
    fn swap_and_withdraw_bytes_never_collide() {
        let swap = swap_sign_bytes("c", "k", &swap_auth()).unwrap();
        assert_eq!(swap[1], ACTION_SWAP);
        let auth = WithdrawAuth {
            account_id: swap_auth().account_id,
            nonce: 7,
            deadline: 1_800_000_000,
            asset: 1,
            amount: Uint128::new(1_000_000),
            recipient: String::new(),
        };
        assert_eq!(withdraw_sign_bytes("c", "k", &auth).unwrap()[1], ACTION_WITHDRAW);
    }

    #[test]
    fn rejects_account_id_of_wrong_length() {
        let mut auth = swap_auth();
        auth.account_id = Binary::from([1u8; 31]);
        assert!(swap_sign_bytes("c", "k", &auth).is_err());
    }

    #[test]
    fn encoding_matches_the_typescript_side() {
        let v = vectors();
        assert_eq!(v.context.as_slice(), CONTEXT);
        assert_eq!(account_id(&v.public_key), v.account_id.as_slice());
        assert_eq!(
            swap_sign_bytes(&v.chain_id, &v.contract, &v.swap.auth).unwrap(),
            v.swap.sign_bytes.as_slice()
        );
        assert_eq!(
            withdraw_sign_bytes(&v.chain_id, &v.contract, &v.withdraw.auth).unwrap(),
            v.withdraw.sign_bytes.as_slice()
        );
    }

    #[test]
    fn accepts_signatures_made_by_the_browser_library() {
        let v = vectors();
        assert_eq!(verify(&v.public_key, &v.swap.sign_bytes, &v.swap.signature), Ok(()));
        assert_eq!(verify(&v.public_key, &v.withdraw.sign_bytes, &v.withdraw.signature), Ok(()));
        // A signature for one action is not valid for the other.
        assert_eq!(
            verify(&v.public_key, &v.swap.sign_bytes, &v.withdraw.signature),
            Err(ContractError::InvalidSignature)
        );
    }

    #[test]
    fn rejects_bit_flips_wrong_key_and_wrong_length() {
        let key = TestKey::new(1);
        let other = TestKey::new(2);
        let message = b"authorization bytes".to_vec();
        let signature = key.sign(&message);
        assert_eq!(verify(&key.public_key, &message, &signature), Ok(()));

        for i in 0..message.len() {
            let mut m = message.clone();
            m[i] ^= 0x01;
            assert_eq!(verify(&key.public_key, &m, &signature), Err(ContractError::InvalidSignature));
        }
        let len = signature.len();
        for i in (0..len).step_by(53).chain([len - 1]) {
            let mut s = signature.clone();
            s[i] ^= 0x01;
            assert_eq!(verify(&key.public_key, &message, &s), Err(ContractError::InvalidSignature));
        }
        assert_eq!(
            verify(&other.public_key, &message, &signature),
            Err(ContractError::InvalidSignature)
        );
        assert_eq!(
            verify(&key.public_key, &message, &signature[1..]),
            Err(ContractError::InvalidSignature)
        );
        assert!(matches!(
            verify(&key.public_key[1..], &message, &signature),
            Err(ContractError::PublicKeyLength { .. })
        ));
    }
}
