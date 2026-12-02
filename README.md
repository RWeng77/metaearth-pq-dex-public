# PQ DEX: post-quantum authorized swaps on ME Hub

A swap contract for ME Hub where assets held in the contract can only be moved by an
**ML-DSA-44** (NIST FIPS 204) signature. The wallet that submits a transaction pays the
fee and nothing more: it cannot change a single field of what the account owner signed.

Entry for MetaEarth Hackathon 2026, track **On-chain Finance & Trading**.

繁體中文版：[README.zh-TW.md](README.zh-TW.md)

> Status: deployed on the **ME testnet** (`mechain_400-1`) on 2026-12-01. Contract
> addresses and transactions are listed under "Execution records". All tests pass on a
> local single-node ME Hub chain built from the official source.

## Project description

**Who it is for.** MEC holders who keep assets in an on-chain trading venue for a long
time, and developers on ME Network who want measured data on post-quantum signatures in
CosmWasm.

**The problem.** Every ME Hub account signs with secp256k1, which a large enough quantum
computer would break. NIST has standardised a replacement (ML-DSA), but there is little
public data on whether it is practical to verify inside a smart contract: how much gas,
how large the transactions, how the keys are handled by a person in a browser.

**What it does.**

- A user creates an ML-DSA-44 key in the browser. The private key is encrypted with a
  password and never leaves the device; a backup file must be downloaded before use.
- The public key is registered in the contract. The account id is its SHA-256.
- Anyone can deposit MEC or DEMO (a CW20 test token) into a registered account.
- Swapping inside the contract (constant-product pool, 0.3% fee) and withdrawing require
  the account's post-quantum signature. The signature covers the chain ID, the contract
  address, the account, a nonce, a deadline and every field of the action.
- Any wallet can relay a signed authorization. The contract never looks at who sent it.
- The web page shows exactly which fields were signed, and has three buttons that send a
  tampered, a replayed and an expired authorization so the on-chain rejection is visible.

**How it uses ME Network.**

- The contract runs on **ME Hub**'s CosmWasm module. The signature is verified inside the
  contract, in metered wasm; no chain modification or precompile is needed.
- **MEC**, the native coin, is one side of the trading pair and pays every fee. The other
  side is an MRC-20 (CW20) token deployed from the stock `cw20-base` build.
- Signed bytes include ME Hub's chain ID, so an authorization made for the testnet is
  worthless on mainnet and the other way round.
- The client handles ME Hub specifics that stock CosmJS does not: Ethermint-style
  accounts, and the 10,000 umec minimum fee (`e2e/me-client.ts`).

## Repository layout

| Path | What it is |
|---|---|
| `contracts/pq-dex/` | The contract (Rust, CosmWasm) and its unit tests |
| `e2e/auth-encoding.ts` | The bytes that get signed; shared by the tests and the web app |
| `e2e/dex.test.ts` | End-to-end test against a real chain: full flow and 26 rejected transactions |
| `e2e/deploy.ts` | Deploys the DEMO token and the contract, seeds the pool |
| `web/` | The web app (React, TypeScript, Vite) |
| `scripts/` | Docker wrappers for the Rust toolchain and the local chain |
| `docs/contract-design.md` | Contract specification (Traditional Chinese) |
| `docs/me-usage-evidence.md` | Testnet records mapped to features, with explorer links (Traditional Chinese) |

## How an authorization works

The browser signs these bytes; the contract rebuilds the same bytes from the message
fields plus the chain ID and contract address **it reads from the chain itself**, then
verifies the signature. All integers are big-endian and fixed width.

```
version(1) | action(1) | len+chain_id | len+contract_address | account_id(32) | nonce(8) | deadline(8)
swap:      offer_asset(1) | offer_amount(16) | min_receive(16)
withdraw:  asset(1) | amount(16) | len+recipient
```

Checks run in this order, cheapest first: account registered, nonce equal, not expired,
signature valid, then the action itself. The nonce advances only when everything
succeeded, so a failed transaction changes nothing.

Signatures are pure ML-DSA-44 (no pre-hash) with the context string
`metaearth-pq-dex/v1`. Contract side: the `fips204` crate. Browser side:
`@noble/post-quantum`.

## Try it

### Requirements

Docker, Node.js 22 or newer, git and curl. No Rust toolchain is needed on the host;
it runs in a container.

### Run everything locally

```bash
# Install the TypeScript dependencies.
(cd e2e && npm ci)
(cd web && npm ci)

# One-time: build a local ME Hub node image from the official source (about 10 minutes)
# and fetch the stock cw20-base contract used as the DEMO token.
scripts/localnet.sh build

# Start a single-node chain on 127.0.0.1.
scripts/localnet.sh up

# Unit tests, then build the optimized contract.
scripts/rust.sh pq-dex 'cargo test'
scripts/rust.sh pq-dex 'optimize.sh .'

# End-to-end test: deploys fresh contracts and must end with "ALL 48 CHECKS PASSED".
(cd e2e && npx tsx dex.test.ts)

# Deploy for the web app, then start it.
(cd e2e && npx tsx deploy.ts)
(cd web && npm run dev)          # http://127.0.0.1:5173
```

In the page, create a test wallet, copy its address, and give it local funds:

```bash
(cd e2e && npx tsx fund-local.ts <me1... address>)
```

Then follow the three setup steps on the page, deposit, swap and withdraw.
`scripts/localnet.sh down` removes the chain.

### Run against the ME testnet

```bash
RPC=https://beta-hub-26657.explorer-testnet.me POOL_MEC=100000000 POOL_DEMO=100000000 \
  npx tsx deploy.ts              # run inside e2e/
```

The deploying wallet is `e2e/wallet.ts`'s test wallet (its mnemonic is created on first
use under `.cache/`, which git ignores) and needs test MEC from the
[faucet](https://www.mec.me/en-US/faucet). The web app picks up
`deployments/mechain_400-1.json` automatically.

## Execution records

ME testnet, chain ID `mechain_400-1`, explorer https://www.explorer-testnet.me/

| | |
|---|---|
| pq-dex contract | `me1gmhn0khnktcfryk7rwdg8flz0g24nlc9rsr3pvfwuudamqctgu8qtcx8ke` (code id 60, no admin) |
| DEMO token (stock cw20-base v1.1.2) | `me1w0fvamykx7v2e6n5x0e2s39m0jz3krejjkpmgc3tmnqdf8p9fy5stz8nk5` (code id 59) |
| Contract wasm SHA-256 | `12ac2406dd3f48207d23d06a00fe4e8bf8a77dd825e539b66cdab2af22c508b8` |
| Upload pq-dex | [`A595174E7615…`](https://www.explorer-testnet.me/zh-TW/transactions/A595174E761586075034B04576DFCCBE1EEEA210B781D3C338751A294AF68FCC?netType=hub) |
| Instantiate pq-dex | [`74F305AF2138…`](https://www.explorer-testnet.me/zh-TW/transactions/74F305AF213878475739DDFB77E5AFBFA612C71651C286E7B1AB14E33C098C7F?netType=hub) |
| Seed the pool (1 MEC, 1 DEMO) | [`01D8B5672553…`](https://www.explorer-testnet.me/zh-TW/transactions/01D8B5672553F72AC03A0749738942383382E599A3AD7B44357C177D14B14B77?netType=hub) |

One transaction of each kind, produced by `e2e/records.ts`. The three rejected ones were
sent on purpose and failed on chain with the contract's own error.

| Operation | Outcome | Transaction | Gas used |
|---|---|---|---|
| bank transfer (baseline) | succeeded | [`5B3B1A0226C0…`](https://www.explorer-testnet.me/zh-TW/transactions/5B3B1A0226C0A615F02FC1569752B2D8B25A7C51F6974C03369502B5667AD7E0?netType=hub) | 104,057 |
| register public key | succeeded | [`B57478EDE9CC…`](https://www.explorer-testnet.me/zh-TW/transactions/B57478EDE9CC98EA32CBA7E79FBEDA94B7140D08BF5A42B25D2EFC84F7B58260?netType=hub) | 404,919 |
| deposit MEC | succeeded | [`8D7C2768A48B…`](https://www.explorer-testnet.me/zh-TW/transactions/8D7C2768A48BD68112E8786580DD3B8E62E2742C596B3B111E66716C9FF71F18?netType=hub) | 199,343 |
| deposit DEMO | succeeded | [`82A76E024C90…`](https://www.explorer-testnet.me/zh-TW/transactions/82A76E024C90F41CBED3E8BDBCB215CC6121E84E40F47C7E74C9FAF695D5E8B9?netType=hub) | 275,253 |
| swap (signed) | succeeded | [`EEF3FCB33B6A…`](https://www.explorer-testnet.me/zh-TW/transactions/EEF3FCB33B6AFC07D15A130923466813A6A4C8CF92A60354BF9ED23D903CEA95?netType=hub) | 542,391 |
| withdraw MEC (signed) | succeeded | [`652462A699A0…`](https://www.explorer-testnet.me/zh-TW/transactions/652462A699A0C1C2E0118FA22B1E147C10AFBD7E92AEA53D353DB8D925E5A584?netType=hub) | 547,032 |
| withdraw DEMO (signed) | succeeded | [`90AD4A53DF3D…`](https://www.explorer-testnet.me/zh-TW/transactions/90AD4A53DF3DF8E5EC3B9D9C7279DA1ED4723224351752DC2976D70C8E87313A?netType=hub) | 610,552 |
| tampered swap (amount raised after signing) | rejected by the contract | [`144300A459DA…`](https://www.explorer-testnet.me/zh-TW/transactions/144300A459DAE440B6FF761E6F6039637034098D08C2862E62FBD11EF565F94B?netType=hub) | 518,514 |
| replayed swap (already executed) | rejected by the contract | [`34E84BCDCF1D…`](https://www.explorer-testnet.me/zh-TW/transactions/34E84BCDCF1D5270AB23BA9CDC627400ED412DCCBF0DE4444930C796B8047E89?netType=hub) | 512,427 |
| expired swap | rejected by the contract | [`A316BD091704…`](https://www.explorer-testnet.me/zh-TW/transactions/A316BD091704BB1D40B98A8D6E225513BFB73231989E06FD4453F9E16593E18E?netType=hub) | 511,754 |

The machine-readable versions are `deployments/mechain_400-1.json` and
`deployments/mechain_400-1.records.json`.

## Measurements

Measured on the ME testnet on 2026-12-01 (`e2e/records.ts`). Time is from sending the
request to seeing the transaction in a block.

| Operation | Gas | Transaction size | Time to confirm |
|---|---|---|---|
| Bank transfer (baseline) | 104,057 | 306 bytes | 4.2 s |
| Register public key | 404,919 | 2,109 bytes | 4.7 s |
| Deposit MEC | 199,343 | 420 bytes | 4.2 s |
| Deposit DEMO | 275,253 | 540 bytes | 5.3 s |
| Swap | 542,391 | 3,746 bytes | 4.2 s |
| Withdraw MEC | 547,032 | 3,770 bytes | 4.8 s |
| Withdraw DEMO | 610,552 | 3,770 bytes | 4.7 s |

A swap costs about 5.2 times the gas of a bank transfer and is about 12 times larger.

**Where the gas goes.** ME Hub charges 100 gas per transaction byte
(`tx_size_cost_per_byte`), so the 3,746 bytes of a swap account for about 375,000 of its
542,000 gas. The ML-DSA-44 verification itself is cheap: a replayed swap, rejected before
the signature is checked, used 512,427 gas, and a tampered one, rejected by the signature
check, used 518,514. The difference, about 6,000 gas, is the cost of verifying. The price
of post-quantum authorization on this chain is the size of the signature, not the maths.

Signing takes about 6 to 9 ms in Node.js. Single measurements, not averages.

Tests: 33 contract unit tests, and 48 end-to-end checks of which 26 are transactions sent
to the chain in order to be rejected (tampered fields, wrong key, flipped signature bit,
other context string, replay, skipped nonce, expired, signed for another contract, signed
for another chain ID). Each rejection is compared against the contract's full observable
state before and after.

## What is and is not protected

- The post-quantum signature protects swaps and withdrawals of assets **already inside
  the contract**. Deposits, fees, and assets after withdrawal rely on the ordinary
  secp256k1 wallet.
- A key cannot be changed or recovered. The contract has no admin and no upgrade path.
  A lost key or password locks the account's assets for good; a leaked key cannot be
  revoked.
- A relayer can delay or drop an authorization, never alter it or use it after its
  deadline. An authorization that failed (for example on slippage) can be submitted again
  until its deadline.
- Coins sent to the contract directly, without the deposit message, belong to no account
  and cannot be retrieved.
- Neither cryptographic library has had a third-party audit, the browser library is not
  hardened against side channels, and the contract is unaudited. Test assets only.
- The ordinary wallet can be the official Meta Earth Wallet extension (testnet only; the
  extension must be switched to "Meta Earth Testnet") or an in-page test wallet whose
  mnemonic is stored unencrypted in the browser. The extension's page API is undocumented;
  the integration was written against version 3.5.10. The three attack demonstrations need
  the test wallet, because the extension simulates every transaction and will not send one
  that is bound to fail.

## Toolchain notes

- ME Hub runs wasmvm 1.4.1. The contract uses `cosmwasm-std` 1.5.11 without any 1.5-only
  features; 1.4.x crashes in the allocator when built with Rust 1.78 or newer
  (CosmWasm issue 2062, fixed in 1.5.4).
- Contracts are built with `cosmwasm/optimizer:0.16.0` (Rust 1.78), inside the
  1.75 to 1.80 range the ME documentation recommends.
