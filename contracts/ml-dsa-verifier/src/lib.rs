//! ML-DSA-65 verifier for OpenZeppelin smart accounts (`stellar-accounts` 0.8.0).
//!
//! A smart account holds an ML-DSA signer as `Signer::External(this contract, key_data)`. When it
//! checks an authorization it calls `verify(hash, key_data, sig_data)` here. The signature check is
//! the one in the Stellar docs' ML-DSA account example: a pure ML-DSA-65 (FIPS 204) signature over
//! the raw 32-byte payload, with the empty context, through the Protocol 30 host function (CAP-87).
//!
//! An ML-DSA-65 public key is 1952 bytes, and the account accepts at most 256 bytes of `key_data`.
//! So the account stores the key's SHA-256, and each signature brings the key along:
//!  - `key_data` = SHA-256(public key), 32 bytes;
//!  - `sig_data` = public key (1952 bytes) followed by the signature (3309 bytes).
//!
//! The contract has no state, no admin, and no upgrade function.
#![no_std]

use soroban_sdk::{contract, contracterror, contractimpl, panic_with_error, Bytes, BytesN, Env, Vec};

/// Size of an encoded ML-DSA-65 public key (FIPS 204).
pub const PUBLIC_KEY_LEN: u32 = 1952;
/// Size of an encoded ML-DSA-65 signature (FIPS 204).
pub const SIGNATURE_LEN: u32 = 3309;
/// The FIPS 204 context the signer uses: empty, as in the docs example.
pub const CONTEXT: &[u8] = b"";

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum VerifierError {
    /// The signed hash is not 32 bytes.
    BadHash = 4200,
    /// `sig_data` is not a public key followed by a signature.
    BadSigData = 4201,
    /// The public key in `sig_data` does not hash to `key_data`.
    KeyMismatch = 4202,
}

#[contract]
pub struct MlDsa65Verifier;

#[contractimpl]
impl MlDsa65Verifier {
    /// Returns true when `sig_data` holds the public key whose SHA-256 is `key_data` and a valid
    /// ML-DSA-65 signature by it over `hash`. A signature that is not valid stops the call inside
    /// the host function, so it never returns false.
    pub fn verify(e: Env, hash: Bytes, key_data: BytesN<32>, sig_data: Bytes) -> bool {
        if hash.len() != 32 {
            panic_with_error!(&e, VerifierError::BadHash);
        }
        if sig_data.len() != PUBLIC_KEY_LEN + SIGNATURE_LEN {
            panic_with_error!(&e, VerifierError::BadSigData);
        }
        let key_bytes = sig_data.slice(0..PUBLIC_KEY_LEN);
        if e.crypto().sha256(&key_bytes).to_bytes() != key_data {
            panic_with_error!(&e, VerifierError::KeyMismatch);
        }
        let public_key: BytesN<1952> = key_bytes.try_into().unwrap_or_else(|_| panic_with_error!(&e, VerifierError::BadSigData));
        let signature: BytesN<3309> = sig_data
            .slice(PUBLIC_KEY_LEN..)
            .try_into()
            .unwrap_or_else(|_| panic_with_error!(&e, VerifierError::BadSigData));
        // Panics when the signature is not valid, which fails the account's authorization.
        e.crypto().ml_dsa_65_verify(&public_key, &hash, &signature, &Bytes::from_slice(&e, CONTEXT));
        true
    }

    /// The key as the account compares it for duplicates: the 32-byte hash itself.
    pub fn canonicalize_key(e: Env, key_data: BytesN<32>) -> Bytes {
        Bytes::from_array(&e, &key_data.to_array())
    }

    pub fn batch_canonicalize_key(e: Env, key_data: Vec<BytesN<32>>) -> Vec<Bytes> {
        Vec::from_iter(&e, key_data.iter().map(|key| Bytes::from_array(&e, &key.to_array())))
    }
}

mod test;
