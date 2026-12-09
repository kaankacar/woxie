#![cfg(test)]
extern crate std;

use ml_dsa::{ExpandedSigningKey, MlDsa65};
use soroban_sdk::{testutils::BytesN as _, vec, Bytes, BytesN, Env};

use crate::{MlDsa65Verifier, MlDsa65VerifierClient, VerifierError, CONTEXT, PUBLIC_KEY_LEN, SIGNATURE_LEN};

/// Keys from a fixed seed, so the tests (and the client's test vector) are deterministic.
fn keypair(seed: u8) -> ExpandedSigningKey<MlDsa65> {
    ExpandedSigningKey::from_seed(&[seed; 32].into())
}

fn public_key(e: &Env, key: &ExpandedSigningKey<MlDsa65>) -> Bytes {
    Bytes::from_slice(e, key.verifying_key().encode().as_slice())
}

fn key_data(e: &Env, key: &ExpandedSigningKey<MlDsa65>) -> BytesN<32> {
    e.crypto().sha256(&public_key(e, key)).to_bytes()
}

/// `sig_data` as the client builds it: public key, then a signature over `hash` with `context`.
fn sig_data(e: &Env, key: &ExpandedSigningKey<MlDsa65>, hash: &Bytes, context: &[u8]) -> Bytes {
    let mut message = std::vec![0u8; hash.len() as usize];
    hash.copy_into_slice(&mut message);
    let signature = key.sign_deterministic(&message, context).unwrap();
    let mut data = public_key(e, key);
    data.append(&Bytes::from_slice(e, signature.encode().as_slice()));
    data
}

fn setup(e: &Env) -> MlDsa65VerifierClient<'_> {
    MlDsa65VerifierClient::new(e, &e.register(MlDsa65Verifier, ()))
}

fn random_hash(e: &Env) -> Bytes {
    BytesN::<32>::random(e).into()
}

#[test]
fn sizes_match_fips_204() {
    let e = Env::default();
    let key = keypair(0);
    assert_eq!(public_key(&e, &key).len(), PUBLIC_KEY_LEN);
    assert_eq!(sig_data(&e, &key, &random_hash(&e), CONTEXT).len(), PUBLIC_KEY_LEN + SIGNATURE_LEN);
}

#[test]
fn accepts_a_valid_signature() {
    let e = Env::default();
    let verifier = setup(&e);
    let key = keypair(0);
    let hash = random_hash(&e);
    assert!(verifier.verify(&hash, &key_data(&e, &key), &sig_data(&e, &key, &hash, CONTEXT)));
}

#[test]
fn refuses_a_signature_by_another_key_with_its_own_public_key() {
    let e = Env::default();
    let verifier = setup(&e);
    let (owner, other) = (keypair(0), keypair(1));
    let hash = random_hash(&e);
    // The other key's public key does not hash to the owner's key_data.
    let result = verifier.try_verify(&hash, &key_data(&e, &owner), &sig_data(&e, &other, &hash, CONTEXT));
    assert_eq!(result.err().unwrap().ok().unwrap(), soroban_sdk::Error::from_contract_error(VerifierError::KeyMismatch as u32));
}

#[test]
fn refuses_a_signature_by_another_key_with_the_owners_public_key() {
    let e = Env::default();
    let verifier = setup(&e);
    let (owner, other) = (keypair(0), keypair(1));
    let hash = random_hash(&e);
    // The owner's public key, followed by a signature from someone else.
    let mut forged = public_key(&e, &owner);
    let wrong = sig_data(&e, &other, &hash, CONTEXT).slice(PUBLIC_KEY_LEN..);
    forged.append(&wrong);
    assert!(verifier.try_verify(&hash, &key_data(&e, &owner), &forged).is_err());
}

#[test]
fn refuses_a_signature_over_another_hash() {
    let e = Env::default();
    let verifier = setup(&e);
    let key = keypair(0);
    let signed = random_hash(&e);
    let other = random_hash(&e);
    assert!(verifier.try_verify(&other, &key_data(&e, &key), &sig_data(&e, &key, &signed, CONTEXT)).is_err());
}

#[test]
fn refuses_another_context() {
    let e = Env::default();
    let verifier = setup(&e);
    let key = keypair(0);
    let hash = random_hash(&e);
    assert!(verifier.try_verify(&hash, &key_data(&e, &key), &sig_data(&e, &key, &hash, b"woxie")).is_err());
}

#[test]
fn refuses_malformed_input() {
    let e = Env::default();
    let verifier = setup(&e);
    let key = keypair(0);
    let hash = random_hash(&e);
    let good = sig_data(&e, &key, &hash, CONTEXT);
    let bad_sig = verifier.try_verify(&hash, &key_data(&e, &key), &good.slice(0..good.len() - 1));
    assert_eq!(bad_sig.err().unwrap().ok().unwrap(), soroban_sdk::Error::from_contract_error(VerifierError::BadSigData as u32));
    let short_hash = verifier.try_verify(&hash.slice(0..31), &key_data(&e, &key), &good);
    assert_eq!(short_hash.err().unwrap().ok().unwrap(), soroban_sdk::Error::from_contract_error(VerifierError::BadHash as u32));
}

#[test]
fn canonical_keys_are_the_hashes() {
    let e = Env::default();
    let verifier = setup(&e);
    let (a, b) = (key_data(&e, &keypair(0)), key_data(&e, &keypair(1)));
    assert_eq!(verifier.canonicalize_key(&a), Bytes::from_array(&e, &a.to_array()));
    let batch = verifier.batch_canonicalize_key(&vec![&e, a.clone(), b.clone(), a.clone()]);
    assert_eq!(batch.len(), 3);
    assert_eq!(batch.get(0), batch.get(2));
    assert_ne!(batch.get(0), batch.get(1));
}

/// A vector for the client: the key from seed [7; 32] must hash to this in JavaScript too.
#[test]
fn print_client_vector() {
    let e = Env::default();
    let key = keypair(7);
    let hash = key_data(&e, &key).to_array();
    std::println!("VECTOR seed=07*32 key_sha256={}", hash.iter().map(|b| std::format!("{b:02x}")).collect::<std::string::String>());
}
