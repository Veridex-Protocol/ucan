//! Offline conformance runner for the Veridex single-proof fixture profile.
mod chain;
mod codec;
mod sign_fixture;
use anyhow::{bail, ensure, Context, Result};
use codec::*;
use ed25519_dalek::{pkcs8::DecodePublicKey, VerifyingKey};
use ipld_core::ipld::Ipld as V;
use serde_json::{json, Value};
use ucan::{cid::to_dagcbor_cid, command::Command, delegation::policy::predicate::Predicate};

fn project(v: &V, keys: &[&str]) -> Result<V> {
    let mut map = std::collections::BTreeMap::new();
    for &key in keys {
        map.insert(key.to_owned(), v.field(key)?.clone());
    }
    Ok(V::Map(map))
}
struct Order<'a> {
    root: &'a V,
    proof: V,
    request: V,
    at: u64,
    command: &'a str,
    resource: &'a str,
    quote: &'a str,
}
impl Order<'_> {
    fn authorize(&self) -> Result<(V, V, Value)> {
        let (d, first) = native(&self.proof, DLG, self.root.field("owner")?)?;
        let (i, second) = native(&self.request, INV, self.root.field("agent")?)?;
        d.size(8)?;
        i.size(8)?;
        ensure!(
            d.str("iss")? == d.str("sub")?
                && d.str("aud")? == i.str("iss")?
                && i.str("sub")? == d.str("iss")?,
            "authority"
        );
        ensure!(
            i.str("aud")? == self.root.str("executor")? && i.str("sub")? != i.str("aud")?,
            "executor"
        );
        ensure!(i.field("prf")?.list(1)?[0] == link(&self.proof), "proof");
        ensure!(
            d.str("cmd")? == self.command
                && i.str("cmd")? == self.command
                && Command::parse(self.command).is_ok(),
            "command"
        );
        ensure!(
            d.num("nbf")? <= self.at && self.at < i.num("exp")? && i.num("exp")? <= d.num("exp")?,
            "time"
        );
        let a = i.field("args")?;
        a.size(4)?;
        let (_, _, limit) = predicates(&d)?;
        for clause in d.field("pol")?.list(3)? {
            let rule = Predicate::try_from(clause.clone())
                .map_err(|e| anyhow::anyhow!("predicate {e:?}"))?;
            ensure!(matches!(rule.run(a), Ok(true)), "policy");
        }
        ensure!(
            a.str("resource")? == self.resource
                && a.str("executor")? == self.root.str("executor")?
                && a.str("quoteHash")? == self.quote,
            "scope"
        );
        ensure!(
            a.num("maxMicroUsdfc")? > 0 && limit <= 9007199254740991,
            "amount"
        );
        if self.command == "/filecoin/storage/purchase" {
            ensure!(
                limit == 1_000_000 && a.num("maxMicroUsdfc")? == limit,
                "budget"
            )
        }
        Ok((
            d,
            i,
            json!({"delegation":id(&self.proof),"invocation":id(&self.request),"ownerInput":first,"agentInput":second}),
        ))
    }
}

fn accounting(o: &V) -> Result<()> {
    let n = |key| -> Result<u64> {
        let s = o.str(key)?;
        let x = s.parse::<u64>()?;
        ensure!(
            x <= 1_000_000_000_000_000_000 && x.to_string() == s,
            "amount"
        );
        Ok(x)
    };
    ensure!(
        n("fixed")? + n("recurring")? == n("charged")?
            && n("networkFee")? + n("net")? + n("operatorCommission")? == n("charged")?,
        "charge"
    );
    ensure!(
        n("charged")? + n("locked")? + n("available")? == 1_000_000_000_000_000_000,
        "balance"
    );
    ensure!(
        n("settledUpTo")? + n("unsettledEpochs")? == n("endEpoch")?,
        "epochs"
    );
    ensure!((1..=2_000_000_000_000).contains(&n("paymentRate")?), "rate");
    let state = o.str("settlement")?;
    if n("unsettledEpochs")? > 0 {
        ensure!(state == "partial", "partial")
    } else {
        ensure!(
            state == "terminated-pending" || (state == "final" && n("locked")? == 0),
            "final"
        )
    }
    Ok(())
}
fn bundle(b: &V, v: &Value) -> Result<Value> {
    b.size(3)?;
    let a = b.field("auth")?;
    a.size(5)?;
    let o = b.field("observation")?;
    let root = a.field("root")?;
    ensure!(v["pin"] == id(root), "enrollment");
    let proof = unpack(a.bytes("proof")?)?;
    let request = unpack(a.bytes("request")?)?;
    let hold = unpack(a.bytes("hold")?)?;
    ensure!(v["invocation"] == id(&request), "invocation");
    let order = root.field("order")?;
    ensure!(
        order.num("chain")? == 314159 && order.str("pieceCid")? == o.str("pieceCid")?,
        "order"
    );
    let q = a.field("quote")?;
    q.size(6)?;
    let at = o.num("acceptedAt")?;
    let resource = format!(
        "urn:veridex:calibration:{}",
        hex::encode(sha(&pack(order)?))
    );
    ensure!(
        q.str("resource")? == resource
            && q.str("provider")? == order.str("provider")?
            && q.num("setup")? == 0
            && q.num("accrual")? == 0
            && q.num("windDown")? == 1_000_000
            && at < q.num("expires")?,
        "quote"
    );
    let quote = hex::encode(sha(&pack(q)?));
    let purchase = Order {
        root,
        proof,
        request,
        at,
        command: "/filecoin/storage/purchase",
        resource: &resource,
        quote: &quote,
    };
    let (d, i, _) = purchase.authorize()?;
    let key = VerifyingKey::from_public_key_der(root.bytes("publicKey")?)?;
    let h = service(&hold, ACK, &key)?;
    h.size(8)?;
    let executor = root.str("executor")?;
    ensure!(
        h.str("iss")? == executor
            && h.str("invocation")? == id(&purchase.request)
            && h.str("delegation")? == id(&purchase.proof)
            && h.str("quoteHash")? == quote
            && h.num("reservedMicroUsdfc")? == 1_000_000
            && h.str("outcome")? == "reserved"
            && h.str("settlement")? == "unsubmitted",
        "hold"
    );
    ensure!(
        d.num("nbf")? <= h.num("at")? && h.num("at")? <= at,
        "hold time"
    );
    let raw = unpack(b.bytes("receipt")?)?;
    let r = service(&raw, RECEIPT, &key)?;
    r.size(8)?;
    ensure!(
        r.str("iss")? == executor
            && r.str("sub")? == executor
            && r.str("cmd")? == "/ucan/assert/receipt"
            && r.bytes("nonce")?.len() == 16
            && r.num("iat")? >= at
            && r.field("exp")? == &V::Null,
        "receipt"
    );
    r.field("prf")?.list(0)?;
    let task = project(&i, &["sub", "cmd", "args", "nonce"])?;
    let args = r.field("args")?;
    args.size(2)?;
    ensure!(args.field("ran")? == &link(&task), "task");
    let out = args.field("out")?;
    out.size(1)?;
    let ok = out.field("ok")?;
    ok.size(6)?;
    for (field, value) in [
        ("invocation", &purchase.request),
        ("delegation", &purchase.proof),
        ("hold", &hold),
        ("observation", o),
    ] {
        ensure!(ok.field(field)? == &link(value), "receipt link");
    }
    ensure!(
        ok.str("result")? == "stored-and-retrieved"
            && ok.str("settlement")? == o.str("settlement")?,
        "receipt result"
    );
    ensure!(
        o.field("operatorRevoked")? == &V::Bool(true) && o.num("chain")? == 314159,
        "network"
    );
    accounting(o)?;
    Ok(
        json!({"task":to_dagcbor_cid(&task).to_string(),"receiptId":id(&raw),"settlement":o.str("settlement")?,"charged":o.str("charged")?,"locked":o.str("locked")?}),
    )
}
fn run(v: &Value) -> Result<Value> {
    let b = unpack(&hex::decode(v["data"].as_str().context("data")?)?)?;
    match v["kind"].as_str() {
        Some("pair") => Ok(Order {
            root: &b,
            proof: unpack(b.bytes("proof")?)?,
            request: unpack(b.bytes("request")?)?,
            at: b.num("at")?,
            command: "/filecoin/storage/reserve",
            resource: b.str("resource")?,
            quote: b.str("quoteHash")?,
        }
        .authorize()?
        .2),
        Some("loop-clock") => codec::shared::loop_clock(&b),
        Some("shared") => codec::shared::check(&b),
        Some("probe") => {
            let bytes = b.bytes("raw")?;
            if b.str("tag")? == DLG {
                serde_ipld_dagcbor::from_slice::<ucan::Delegation<ucan::did::Ed25519Did>>(bytes)?;
            } else {
                serde_ipld_dagcbor::from_slice::<
                    ucan::invocation::Invocation<ucan::did::Ed25519Did>,
                >(bytes)?;
            }
            Ok(json!({"decoded":"yes"}))
        }
        Some("sign") => sign_fixture::sign_fixture(&b),
        Some("chain") => chain::chain(&b),
        Some("flow") => bundle(&b, v),
        _ => bail!("unsupported vector"),
    }
}
fn main() -> Result<()> {
    let vectors: Vec<Value> = serde_json::from_reader(std::io::stdin().lock())?;
    let results: Vec<_> = vectors
        .iter()
        .map(|v| match run(v) {
            Ok(r) => json!({"id":v["id"],"result":r}),
            Err(e) => json!({"id":v["id"],"error":e.to_string()}),
        })
        .collect();
    println!("{}", serde_json::to_string(&results)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(name: &str) -> Result<Value> {
        Ok(serde_json::from_slice(&std::fs::read(format!(
            "../../fixtures/{name}.json"
        ))?)?)
    }
    #[test]
    fn signed_bytes() -> Result<()> {
        let vectors = fixture("native-v1")?;
        for kind in ["evm", "passkey"] {
            for (field, tag) in [("delegation", DLG), ("invocation", INV)] {
                let target = &vectors[kind][field];
                let raw = unpack(&hex::decode(
                    target["envelopeHex"].as_str().context("hex")?,
                )?)?;
                let input = V::Map(
                    [
                        ("tag".into(), V::String(tag.into())),
                        ("body".into(), raw.list(2)?[1].clone()),
                    ]
                    .into(),
                );
                assert_eq!(
                    sign_fixture::sign_fixture(&input)?["envelopeHex"],
                    target["envelopeHex"]
                );
                assert_eq!(id(&raw), target["cid"]);
            }
        }
        Ok(())
    }
    #[test]
    fn calibration_receipts() -> Result<()> {
        let pins = fixture("flows/pins")?;
        for method in ["evm", "passkey"] {
            let report = fixture(&format!("flows/{method}"))?;
            let mut b = unpack(&std::fs::read(format!(
                "../../fixtures/flows/{method}.cbor"
            ))?)?;
            let result = bundle(&b, &pins[method])?;
            for field in ["task", "receiptId"] {
                assert_eq!(result[field], report[field]);
            }
            for field in ["settlement", "charged", "locked"] {
                assert_eq!(result[field], report["observation"][field]);
            }
            if let V::Map(ref mut root) = b {
                if let Some(V::Map(obs)) = root.get_mut("observation") {
                    obs.insert("settlement".into(), V::String("final".into()));
                }
            }
            assert!(bundle(&b, &pins[method]).is_err());
        }
        Ok(())
    }
}
