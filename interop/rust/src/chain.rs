//! Ed25519 did:key subset exercised by the pinned Working Group fixtures.
use super::{codec::*, Command, Predicate, Value, VerifyingKey, V};
use anyhow::{bail, ensure, Context, Result};
use serde_json::json;

fn signed(raw: &V, tag: &str) -> Result<V> {
    let iss = raw.list(2)?[1].field(tag)?.str("iss")?;
    let bytes = bs58::decode(iss.strip_prefix("did:key:z").context("DID")?).into_vec()?;
    ensure!(bytes.len() == 34 && bytes[..2] == [237, 1], "Ed25519 DID");
    let key = VerifyingKey::from_bytes(bytes[2..].try_into()?)?;
    service(raw, tag, &key)
}
fn active(p: &V, at: u64) -> Result<()> {
    if let V::Map(m) = p {
        if m.contains_key("nbf") {
            ensure!(p.num("nbf")? <= at, "inactive")
        }
        if p.field("exp")? != &V::Null {
            ensure!(at < p.num("exp")?, "expired")
        }
    }
    Ok(())
}
pub fn chain(b: &V) -> Result<Value> {
    let tag = b.str("tag")?;
    ensure!(matches!(tag, INV | DLG | ACK), "tag");
    let raw = unpack(b.bytes("raw")?)?;
    let p = signed(&raw, tag)?;
    if tag == INV {
        let at = b.num("at")?;
        active(&p, at)?;
        let V::List(proofs) = b.field("proofs")? else {
            bail!("proofs")
        };
        let links = p.field("prf")?.list(proofs.len())?;
        let mut next = p.str("sub")?.to_owned();
        let cmd = Command::parse(p.str("cmd")?)?;
        for (n, proof) in proofs.iter().enumerate() {
            let V::Bytes(bytes) = proof else {
                bail!("proof bytes")
            };
            let raw = unpack(bytes)?;
            ensure!(links[n] == link(&raw), "link");
            let d = signed(&raw, DLG)?;
            active(&d, at)?;
            ensure!(d.str("iss")? == next, "principal");
            ensure!(
                d.field("sub")? == p.field("sub")? || (n > 0 && d.field("sub")? == &V::Null),
                "subject"
            );
            next = d.str("aud")?.to_owned();
            ensure!(cmd.starts_with(&Command::parse(d.str("cmd")?)?), "scope");
            let V::List(pol) = d.field("pol")? else {
                bail!("policy")
            };
            for clause in pol {
                let pred = Predicate::try_from(clause.clone())
                    .map_err(|_| anyhow::anyhow!("predicate"))?;
                ensure!(matches!(pred.run(p.field("args")?), Ok(true)), "policy");
            }
        }
        ensure!(next == p.str("iss")?, "invoker");
    }
    Ok(json!({"cid":id(&raw)}))
}
