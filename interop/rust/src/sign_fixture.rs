//! Reproduce the deterministic published fixtures using public seeds only.
use super::{codec::*, Value, V};
use anyhow::{bail, ensure, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use p256::ecdsa::signature::Signer;
use serde_json::json;

pub fn sign_fixture(input: &V) -> Result<Value> {
    let tag = input.str("tag")?;
    let seed = match tag {
        DLG => [7u8; 32],
        INV => [8u8; 32],
        _ => bail!("type"),
    };
    let body = input.field("body")?;
    let p = body.field(tag)?;
    ensure!(p.str("cmd")? == "/filecoin/storage/reserve", "test command");
    let sig = match hex::encode(body.bytes("h")?).as_str() {
        "3401ec01e7011b8180c001" => {
            let key = k256::ecdsa::SigningKey::from_slice(&seed)?;
            let (sig, recovery) = key.sign_prehash_recoverable(&digest(tag, p, &pack(body)?)?)?;
            let mut raw = sig.to_bytes().to_vec();
            raw.push(27 + recovery.to_byte());
            raw
        }
        "3401ec018024128280c001" => {
            let cred = V::Bytes(sha(&seed));
            let challenge = URL_SAFE_NO_PAD.encode(sha(&pack(&V::List(vec![
                V::String("veridex/webauthn/1".into()),
                cred.clone(),
                V::String("lab.example".into()),
                V::String("https://lab.example".into()),
                V::Bytes(pack(body)?),
            ]))?));
            let client=format!(r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"https://lab.example","crossOrigin":false}}"#).into_bytes();
            let auth = [sha(b"lab.example"), vec![5, 0, 0, 0, 1]].concat();
            let key = p256::ecdsa::SigningKey::from_slice(&seed)?;
            let sig: p256::ecdsa::Signature = key.sign(&[auth.as_slice(), &sha(&client)].concat());
            let sig = sig.normalize_s().unwrap_or(sig);
            pack(&V::Map(
                [
                    ("credentialId".into(), cred),
                    ("authenticatorData".into(), V::Bytes(auth)),
                    ("clientDataJSON".into(), V::Bytes(client)),
                    ("signature".into(), V::Bytes(sig.to_bytes().to_vec())),
                ]
                .into(),
            ))?
        }
        _ => bail!("header"),
    };
    Ok(json!({"envelopeHex":hex::encode(pack(&V::List(vec![V::Bytes(sig),body.clone()]))?)}))
}
