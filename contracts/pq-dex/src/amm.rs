//! Constant-product swap maths. Pure functions: no storage, no chain environment.

use cosmwasm_std::{Uint128, Uint256, Uint512};

use crate::error::ContractError;

/// The fee is 0.3% of the amount paid in. It stays in the pool.
pub const FEE_BPS: u64 = 30;
const FEE_KEEP: u128 = 997;
const FEE_BASE: u128 = 1000;

/// How much comes out of the pool for `offer` going in.
///
/// `out = offer * 997 * reserve_out / (reserve_in * 1000 + offer * 997)`, rounded down,
/// so rounding always favours the pool. Fails if the offer is zero, the pool is empty
/// on either side, or the result rounds down to zero.
pub fn swap_output(
    offer: Uint128,
    reserve_in: Uint128,
    reserve_out: Uint128,
) -> Result<Uint128, ContractError> {
    if offer.is_zero() {
        return Err(ContractError::ZeroAmount);
    }
    if reserve_in.is_zero() || reserve_out.is_zero() {
        return Err(ContractError::PoolNotActive);
    }
    // offer * 997 and the denominator fit in 256 bits; the numerator can need up to
    // about 266 bits, so it is computed in 512.
    let offer_after_fee = Uint256::from(offer) * Uint256::from(FEE_KEEP);
    let numerator = offer_after_fee.full_mul(Uint256::from(reserve_out));
    let denominator = Uint256::from(reserve_in) * Uint256::from(FEE_BASE) + offer_after_fee;
    // The quotient is strictly below reserve_out, so it always fits in 128 bits.
    let quotient = Uint256::try_from(numerator / Uint512::from(denominator))
        .expect("output is below reserve_out");
    let output = Uint128::try_from(quotient).expect("output is below reserve_out");
    if output.is_zero() {
        return Err(ContractError::ZeroAmount);
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn out(offer: u128, reserve_in: u128, reserve_out: u128) -> Result<u128, ContractError> {
        swap_output(offer.into(), reserve_in.into(), reserve_out.into()).map(|v| v.u128())
    }

    #[test]
    fn hand_computed_cases() {
        // 100 * 997 * 1000 / (1000 * 1000 + 100 * 997) = 99_700_000 / 1_099_700 = 90.66...
        assert_eq!(out(100, 1000, 1000), Ok(90));
        // 1_000_000 * 997 * 10^10 / (10^10 * 1000 + 997_000_000) = 996_900.6...
        assert_eq!(out(1_000_000, 10_000_000_000, 10_000_000_000), Ok(996_900));
        // Uneven pool: 500 * 997 * 3000 / (2000 * 1000 + 498_500) = 598.55...
        assert_eq!(out(500, 2000, 3000), Ok(598));
    }

    #[test]
    fn rounds_down_never_up() {
        // 3 * 997 * 1000 / (1000 * 1000 + 2991) = 2_991_000 / 1_002_991 = 2.98
        assert_eq!(out(3, 1000, 1000), Ok(2));
        // 2 * 997 * 1000 / 1_001_994 = 1.99
        assert_eq!(out(2, 1000, 1000), Ok(1));
    }

    #[test]
    fn zero_offer_and_zero_output_fail() {
        assert_eq!(out(0, 1000, 1000), Err(ContractError::ZeroAmount));
        // 1 * 997 * 1000 / 1_000_997 = 0.99 -> 0
        assert_eq!(out(1, 1000, 1000), Err(ContractError::ZeroAmount));
    }

    #[test]
    fn empty_pool_fails() {
        assert_eq!(out(10, 0, 1000), Err(ContractError::PoolNotActive));
        assert_eq!(out(10, 1000, 0), Err(ContractError::PoolNotActive));
    }

    #[test]
    fn product_never_decreases() {
        let cases = [
            (1u128, 7u128, 13u128),
            (2, 1000, 1000),
            (999, 1000, 1000),
            (123_456_789, 10_000_000_000, 250_000_000),
            (10_000_000_000_000, 5, 1_000_000_000_000),
            (u64::MAX as u128, u64::MAX as u128, u64::MAX as u128),
        ];
        for (offer, reserve_in, reserve_out) in cases {
            let Ok(output) = out(offer, reserve_in, reserve_out) else { continue };
            let before = Uint256::from(reserve_in) * Uint256::from(reserve_out);
            let after = Uint256::from(reserve_in + offer) * Uint256::from(reserve_out - output);
            assert!(after >= before, "offer {offer} into {reserve_in}/{reserve_out}");
            assert!(output < reserve_out);
        }
    }

    #[test]
    fn extreme_amounts_do_not_overflow() {
        let big = u128::MAX;
        let output = out(big, big, big).unwrap();
        // Offering the whole reserve returns just under half of the other side.
        assert!(output < big / 2 + 1);
        assert!(output > big / 2 - big / 500);
        assert!(out(big, 1, big).unwrap() < big);
    }
}
