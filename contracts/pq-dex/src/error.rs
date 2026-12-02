use cosmwasm_std::StdError;
use thiserror::Error;

/// Every way an operation can fail. The end-to-end tests match on these messages,
/// so each failure has its own distinct text.
#[derive(Error, Debug, PartialEq)]
pub enum ContractError {
    #[error("{0}")]
    Std(#[from] StdError),

    #[error("account is not registered")]
    AccountNotRegistered,

    #[error("public key must be {expected} bytes, got {got}")]
    PublicKeyLength { expected: usize, got: usize },

    #[error("public key is not a valid ML-DSA-44 encoding")]
    PublicKeyEncoding,

    #[error("nonce mismatch: account is at {expected}, authorization says {got}")]
    NonceMismatch { expected: u64, got: u64 },

    #[error("authorization expired: deadline {deadline}, block time {block_time}")]
    Expired { deadline: u64, block_time: u64 },

    #[error("signature verification failed")]
    InvalidSignature,

    #[error("insufficient balance: have {available}, need {required}")]
    InsufficientBalance { available: String, required: String },

    #[error("swap output {output} is below the minimum {min_receive}")]
    BelowMinReceive { output: String, min_receive: String },

    #[error("pool is not active: liquidity has not been seeded on both sides")]
    PoolNotActive,

    #[error("amount must not be zero")]
    ZeroAmount,

    #[error("unsupported asset")]
    UnsupportedAsset,

    #[error("this operation does not accept funds")]
    FundsNotAccepted,

    #[error("unauthorized")]
    Unauthorized,

    #[error("liquidity for this side has already been seeded")]
    AlreadySeeded,
}
