// Offline draft fixtures, domain pinned by the harness.
// Decode and hash the received DAG-CBOR independently of TypeScript.
use super::*;
use serde_json::json;

const DELEGATION:&str="UcanDelegation(bytes32 sigPayloadHash,string iss,string aud,string sub,string cmd,bytes nonce,uint64 nbf,uint64 exp,bytes32 policyHash,bytes32 metaHash)";

const INVOCATION:&str="UcanInvocation(bytes32 sigPayloadHash,string iss,string sub,string aud,string cmd,bytes nonce,uint64 exp,uint64 iat,bytes32 argsHash,bytes32 prfHash)";

pub fn check(b: &V) -> Result<Value> {
    let tag = b.str("tag")?;
    ensure!(matches!(tag, DLG | INV), "tag");
    let (sig, body, p) = envelope(&unpack(b.bytes("raw")?)?, tag, "3401ec01e7011b92ce03")?;
    let V::Map(map) = &p else { bail!("map") };
    let time = |key: &str| -> Result<u64> {
        if matches!(map.get(key), None | Some(V::Null)) {
            return Ok(0);
        }
        let n = p.num(key)?;
        ensure!(n < 1 << 53, "time");
        Ok(n)
    };
    let chain = b.num("chain")?;
    let contract = b.bytes("contract")?;
    ensure!(contract.len() == 20, "contract");
    let domain = k([
        k("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
        k("UCAN"),
        k("1"),
        word(chain),
        [&[0u8; 12][..], contract].concat(),
    ]
    .concat());
    let iss = p.str("iss")?;
    let cmd = k(p.str("cmd")?);
    let nonce = k(p.bytes("nonce")?);
    let exp = word(time("exp")?);
    let fields = if tag == DLG {
        let sub = if p.field("sub")? == &V::Null {
            ""
        } else {
            p.str("sub")?
        };
        let meta = match map.get("meta") {
            Some(v) => k(pack(v)?),
            None => word(0),
        };
        [
            k(DELEGATION),
            k(&body),
            k(iss),
            k(p.str("aud")?),
            k(sub),
            cmd,
            nonce,
            word(time("nbf")?),
            exp,
            k(pack(p.field("pol")?)?),
            meta,
        ]
    } else {
        let aud = if map.contains_key("aud") {
            p.str("aud")?
        } else {
            ""
        };
        let proof = p.field("prf")?;
        ensure!(
            matches!(proof,V::List(links) if links.iter().all(|l| matches!(l,V::Link(_)))),
            "links"
        );
        [
            k(INVOCATION),
            k(&body),
            k(iss),
            k(p.str("sub")?),
            k(aud),
            cmd,
            nonce,
            exp,
            word(time("iat")?),
            k(pack(p.field("args")?)?),
            k(pack(proof)?),
        ]
    };
    let digest = k([vec![25, 1], domain, k(fields.concat())].concat());
    ensure!(sig.len() == 65 && matches!(sig[64], 27 | 28), "recovery");
    let signature = Signature::from_slice(&sig[..64])?;
    ensure!(signature.normalize_s().is_none(), "signature form");
    let key = VerifyingKey::recover_from_prehash(
        &digest,
        &signature,
        RecoveryId::try_from(sig[64] - 27)?,
    )?;
    let signer = address(&key);
    ensure!(
        iss.strip_prefix(&format!("did:pkh:eip155:{chain}:"))
            .is_some_and(|a| a.eq_ignore_ascii_case(&signer)),
        "signer_mismatch"
    );
    if tag == DLG {
        let now = b.num("at")?;
        ensure!(time("nbf")? <= now, "not_yet_valid");
        ensure!(
            p.field("exp")? == &V::Null || now <= time("exp")?,
            "expired"
        );
    }
    Ok(
        json!({"digest":format!("0x{}",hex::encode(digest)),"signer":signer,"sigPayloadHash":format!("0x{}",hex::encode(k(body)))}),
    )
}

// Exact clocks for the single-proof Loop fixtures. Signature checks run separately.
pub fn loop_clock(b: &V) -> Result<Value> {
    let header = "3401ec01e7011b92ce03";
    let (_, _, request) = envelope(&unpack(b.bytes("raw")?)?, INV, header)?;
    let proof = unpack(b.bytes("proof")?)?;
    let (_, _, grant) = envelope(&proof, DLG, header)?;
    ensure!(
        request.field("prf")?.list(1)?[0] == link(&proof),
        "proof_mismatch"
    );
    let now = b.num("at")?;
    let current =
        |v: &V| -> Result<bool> { Ok(v.field("exp")? == &V::Null || now <= v.num("exp")?) };
    ensure!(current(&request)?, "expired");
    if let V::Map(map) = &grant {
        if map.contains_key("nbf") {
            ensure!(now >= grant.num("nbf")?, "proof_not_yet_valid");
        }
    }
    ensure!(current(&grant)?, "proof_expired");
    Ok(json!({"clock":"valid"}))
}
