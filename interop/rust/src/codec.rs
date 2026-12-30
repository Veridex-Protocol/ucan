use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as b64, Engine};
use ipld_core::ipld::Ipld as V;
use k256::{
    ecdsa::{RecoveryId, Signature, VerifyingKey},
    pkcs8::DecodePublicKey,
};
use p256::ecdsa::signature::Verifier;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sha3::Keccak256;
use ucan::cid::to_dagcbor_cid;

pub const DLG: &str = "ucan/dlg@1.0.0";
pub const INV: &str = "ucan/inv@1.0.0";
pub const ACK: &str = "veridex/reservation@0.1.0";
pub const RECEIPT: &str = "ucan/inv@1.0.0-rc.1";

pub trait Field {
    fn field(&self, key: &str) -> Result<&V>;
    fn str(&self, key: &str) -> Result<&str>;
    fn bytes(&self, key: &str) -> Result<&[u8]>;
    fn num(&self, key: &str) -> Result<u64>;
    fn list(&self, n: usize) -> Result<&[V]>;
    fn size(&self, n: usize) -> Result<()>;
}
impl Field for V {
    fn field(&self, key: &str) -> Result<&V> {
        if let V::Map(m) = self {
            return m.get(key).context("missing field");
        }
        bail!("map")
    }
    fn str(&self, key: &str) -> Result<&str> {
        if let V::String(s) = self.field(key)? {
            return Ok(s);
        }
        bail!("string")
    }
    fn bytes(&self, key: &str) -> Result<&[u8]> {
        if let V::Bytes(s) = self.field(key)? {
            return Ok(s);
        }
        bail!("bytes")
    }
    fn num(&self, key: &str) -> Result<u64> {
        if let V::Integer(n) = self.field(key)? {
            return Ok((*n).try_into()?);
        }
        bail!("number")
    }
    fn list(&self, n: usize) -> Result<&[V]> {
        if let V::List(a) = self {
            ensure!(a.len() == n, "list length");
            return Ok(a);
        }
        bail!("list")
    }
    fn size(&self, n: usize) -> Result<()> {
        ensure!(matches!(self,V::Map(m) if m.len()==n), "map length");
        Ok(())
    }
}
pub fn unpack(b: &[u8]) -> Result<V> {
    ensure!(b.len() <= 65536, "bundle size");
    let v: V = serde_ipld_dagcbor::from_slice(b)?;
    ensure!(pack(&v)? == b, "noncanonical CBOR");
    Ok(v)
}
pub fn pack(v: &V) -> Result<Vec<u8>> {
    Ok(serde_ipld_dagcbor::to_vec(v)?)
}
pub fn sha(b: &[u8]) -> Vec<u8> {
    Sha256::digest(b).to_vec()
}
fn k(b: impl AsRef<[u8]>) -> Vec<u8> {
    Keccak256::digest(b).to_vec()
}
fn word(n: u64) -> Vec<u8> {
    [&[0u8; 24][..], &n.to_be_bytes()].concat()
}
fn base58(b: &[u8]) -> String {
    format!("z{}", bs58::encode(b).into_string())
}
pub fn id(v: &V) -> String {
    base58(&to_dagcbor_cid(v).to_bytes())
}
pub fn link(v: &V) -> V {
    V::Link(to_dagcbor_cid(v))
}
fn envelope(raw: &V, tag: &str, header: &str) -> Result<(Vec<u8>, Vec<u8>, V)> {
    let a = raw.list(2)?;
    a[1].size(2)?;
    ensure!(hex::encode(a[1].bytes("h")?) == header, "header");
    let V::Bytes(sig) = &a[0] else {
        bail!("signature")
    };
    ensure!(pack(raw)?.len() <= 8192, "envelope size");
    Ok((sig.clone(), pack(&a[1])?, a[1].field(tag)?.clone()))
}
pub fn service(raw: &V, tag: &str, key: &ed25519_dalek::VerifyingKey) -> Result<V> {
    let (sig, body, p) = envelope(raw, tag, "3401ed01ed011371")?;
    let did = format!(
        "did:key:{}",
        base58(&[&[0xed, 1][..], key.as_bytes()].concat())
    );
    ensure!(p.str("iss")? == did, "issuer");
    key.verify_strict(&body, &ed25519_dalek::Signature::from_slice(&sig)?)?;
    Ok(p)
}
pub fn predicates(d: &V) -> Result<(&str, &str, u64)> {
    let pol = d.field("pol")?.list(3)?;
    let mut values = Vec::new();
    for (v, (op, sel)) in pol.iter().zip([
        ("==", ".resource"),
        ("==", ".executor"),
        ("<=", ".maxMicroUsdfc"),
    ]) {
        let tuple = v.list(3)?;
        ensure!(
            tuple[0] == V::String(op.into()) && tuple[1] == V::String(sel.into()),
            "policy shape"
        );
        values.push(&tuple[2])
    }
    match (values[0], values[1], values[2]) {
        (V::String(r), V::String(e), V::Integer(n)) => Ok((r, e, (*n).try_into()?)),
        _ => bail!("predicate values"),
    }
}
pub fn digest(tag: &str, p: &V, body: &[u8]) -> Result<Vec<u8>> {
    let domain = k([
        k("EIP712Domain(string name,string version,uint256 chainId)"),
        k("Veridex UCAN Calibration"),
        k("1-draft"),
        word(314159),
    ]
    .concat());
    let common="(string issuer,string audience,string subject,string command,string resource,string executor,";
    let tail = "uint256 expiresAt,bytes16 nonce,bytes32 bodySha256)";
    let (name, res, executor, extra) = if tag == DLG {
        let (r, e, n) = predicates(p)?;
        (
            format!("Delegation{common}uint256 budgetMicroUSDFC,uint256 validFrom,{tail}"),
            r,
            e,
            vec![word(n), word(p.num("nbf")?)],
        )
    } else {
        let args = p.field("args")?;
        let V::Link(cid) = &p.field("prf")?.list(1)?[0] else {
            bail!("proof CID")
        };
        (
            format!(
                "Invocation{common}uint256 maxMicroUSDFC,string proofCid,bytes32 quoteHash,{tail}"
            ),
            args.str("resource")?,
            args.str("executor")?,
            vec![
                word(args.num("maxMicroUsdfc")?),
                k(base58(&cid.to_bytes())),
                hex::decode(args.str("quoteHash")?)?,
            ],
        )
    };
    let mut fields = vec![k(name)];
    for s in [
        p.str("iss")?,
        p.str("aud")?,
        p.str("sub")?,
        p.str("cmd")?,
        res,
        executor,
    ] {
        fields.push(k(s))
    }
    fields.extend(extra);
    fields.extend([
        word(p.num("exp")?),
        [p.bytes("nonce")?, &[0; 16]].concat(),
        sha(body),
    ]);
    Ok(k([vec![25, 1], domain, k(fields.concat())].concat()))
}
fn address(key: &VerifyingKey) -> String {
    let lower = hex::encode(&k(&key.to_encoded_point(false).as_bytes()[1..])[12..]);
    let hash = hex::encode(k(&lower));
    let mut out = String::from("0x");
    for (ch, h) in lower.chars().zip(hash.chars()) {
        out.push(if h >= '8' {
            ch.to_ascii_uppercase()
        } else {
            ch
        })
    }
    out
}
pub fn native(v: &V, tag: &str, key: &V) -> Result<(V, String)> {
    let kind = key.str("kind")?;
    let (sig, body, p) = envelope(
        v,
        tag,
        match kind {
            "evm" => "3401ec01e7011b8180c001",
            "passkey" => "3401ec018024128280c001",
            _ => bail!("key kind"),
        },
    )?;
    ensure!(p.bytes("nonce")?.len() == 16, "nonce");
    if kind == "evm" {
        let hash = digest(tag, &p, &body)?;
        ensure!(sig.len() == 65 && matches!(sig[64], 27 | 28), "recovery");
        let signature = Signature::from_slice(&sig[..64])?;
        ensure!(signature.normalize_s().is_none(), "signature form");
        let pubkey = VerifyingKey::recover_from_prehash(
            &hash,
            &signature,
            RecoveryId::try_from(sig[64] - 27)?,
        )?;
        let addr = address(&pubkey);
        ensure!(
            key.str("address")? == addr && p.str("iss")? == format!("did:pkh:eip155:314159:{addr}"),
            "wallet"
        );
        return Ok((p, format!("0x{}", hex::encode(hash))));
    }
    let pk = p256::ecdsa::VerifyingKey::from_public_key_der(key.bytes("spki")?)?;
    let did = base58(&[&[128, 36][..], pk.to_encoded_point(true).as_bytes()].concat());
    ensure!(p.str("iss")? == format!("did:key:{did}"), "passkey");
    let rp = key.str("rpId")?;
    let origin = key.str("origin")?;
    ensure!(
        matches!(
            (rp, origin),
            ("lab.example", "https://lab.example") | ("localhost", "http://localhost:8753")
        ),
        "fixture origin"
    );
    let a = unpack(&sig)?;
    a.size(4)?;
    let cred = key.bytes("credentialId")?;
    ensure!(
        (1..=1023).contains(&cred.len()) && a.bytes("credentialId")? == cred,
        "credential"
    );
    let auth = a.bytes("authenticatorData")?;
    ensure!(auth.len() == 37 && auth[..32] == sha(rp.as_bytes()), "RP");
    let flags = auth[32];
    ensure!(
        flags & 5 == 5 && flags & 0xe2 == 0 && (flags & 16 == 0 || flags & 8 != 0),
        "flags"
    );
    let json = a.bytes("clientDataJSON")?;
    let c: Value = serde_json::from_slice(json)?;
    ensure!(
        c["type"] == "webauthn.get"
            && c["origin"] == origin
            && c.get("crossOrigin").is_none_or(|v| v == false)
            && c.get("topOrigin").is_none(),
        "client"
    );
    let challenge = b64.encode(sha(&pack(&V::List(vec![
        V::String("veridex/webauthn/1".into()),
        V::Bytes(cred.into()),
        V::String(rp.into()),
        V::String(origin.into()),
        V::Bytes(body),
    ]))?));
    ensure!(c["challenge"] == challenge, "challenge");
    let signature = p256::ecdsa::Signature::from_slice(a.bytes("signature")?)?;
    ensure!(signature.normalize_s().is_none(), "signature form");
    pk.verify(&[auth, &sha(json)].concat(), &signature)?;
    Ok((p, challenge))
}

pub mod shared;
