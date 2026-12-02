import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import testnetRecords from '../../deployments/mechain_400-1.records.json';
import { ASSET_DEMO, ASSET_MEC, type SwapAuth, type WithdrawAuth } from '@shared/auth-encoding.ts';
import { Dex, explainError, failedOnChain, type AccountState, type PoolState, type SignedSwap, type TxResult } from './chain.ts';
import { networks, type Network } from './config.ts';
import {
  createKey,
  downloadBackup,
  forgetStoredKey,
  hexPrefix,
  loadStoredKey,
  parseBackup,
  saveStoredKey,
  toHex,
  unlockKey,
  type StoredKey,
  type UnlockedKey,
} from './pqkey.ts';
import { formatShort, formatUnits, parseUnits } from './units.ts';
import { connectMeWallet, disconnectMeWallet, meWalletInstalled } from './mewallet.ts';
import { createTestWallet, forgetTestWallet, importTestWallet, loadTestWallet, type TestWallet } from './wallet.ts';

const ASSET_NAME: Record<number, string> = { [ASSET_MEC]: 'MEC', [ASSET_DEMO]: 'DEMO' };
const other = (asset: number) => (asset === ASSET_MEC ? ASSET_DEMO : ASSET_MEC);
const DEADLINE_SECONDS = 600;

type AttackKind = 'tamper' | 'replay' | 'expired';

/** The checks the contract runs on a signed action, in this order. */
const CHECKS = ['帳號已註冊', '序號相符', '還沒過期', '簽章正確'];

// The cost table is the testnet run recorded by e2e/records.ts, not typed in by hand.
const TESTNET_TX = (hash: string) => `https://www.explorer-testnet.me/zh-TW/transactions/${hash}?netType=hub`;
/** ME Hub charges this much gas for every byte of a transaction (tx_size_cost_per_byte). */
const GAS_PER_TX_BYTE = 100;
const COST_NAMES: Record<string, string> = {
  'bank transfer (baseline)': '一般轉帳（對照基準）',
  'register public key': '註冊公鑰',
  'deposit MEC': '存入 MEC',
  'deposit DEMO': '存入 DEMO',
  'swap (signed)': '換幣',
  'withdraw MEC (signed)': '提領 MEC',
  'withdraw DEMO (signed)': '提領 DEMO',
};
const COST_ROWS = testnetRecords.transactions
  .filter((tx) => tx.what in COST_NAMES)
  .map((tx) => ({ name: COST_NAMES[tx.what], gas: Number(tx.gasUsed), bytes: tx.txBytes, hash: tx.transactionHash }));
const BASELINE = COST_ROWS[0];
const SWAP = COST_ROWS.find((row) => row.name === '換幣')!;

interface LogEntry {
  id: number;
  time: string;
  outcome: 'ok' | 'rejected' | 'error';
  title: string;
  detail?: string;
  hash?: string;
  gasUsed?: string;
  attack?: AttackKind;
  /** The account right before and right after an attack, read from the chain. */
  before?: AccountState | null;
  after?: AccountState | null;
}

/** One field of the signed bytes: its name, its value as shown to a person, its width. */
interface Segment {
  name: string;
  value: string;
  bytes: number;
}

interface SignedPreview {
  title: string;
  segments: Segment[];
  bytesHex: string;
  live: boolean;
}

const clock = (seconds: number) => new Date(seconds * 1000).toLocaleTimeString('zh-TW', { hour12: false });
const short = (text: string, head = 10, tail = 6) => (text.length > head + tail + 1 ? `${text.slice(0, head)}…${text.slice(-tail)}` : text);
const textBytes = (text: string) => 2 + new TextEncoder().encode(text).length;

function header(network: Network, accountId: string, nonce: number, deadline: number, action: string): Segment[] {
  return [
    { name: '格式版本', value: '1', bytes: 1 },
    { name: '動作', value: action, bytes: 1 },
    { name: '鏈 ID', value: network.chainId, bytes: textBytes(network.chainId) },
    { name: '合約地址', value: short(network.dex, 12, 8), bytes: textBytes(network.dex) },
    { name: '帳號 ID', value: accountId ? `${hexPrefix(accountId, 6)}…` : '公鑰的 SHA-256', bytes: 32 },
    { name: '序號', value: String(nonce), bytes: 8 },
    { name: '期限', value: deadline ? clock(deadline) : '簽署後 10 分鐘', bytes: 8 },
  ];
}

function swapSegments(network: Network, auth: SwapAuth): Segment[] {
  return [
    ...header(network, auth.account_id, auth.nonce, auth.deadline, '換幣'),
    { name: '付出資產', value: ASSET_NAME[auth.offer_asset], bytes: 1 },
    { name: '付出數量', value: formatUnits(auth.offer_amount), bytes: 16 },
    { name: '最少收到', value: `${formatUnits(auth.min_receive)} ${ASSET_NAME[other(auth.offer_asset)]}`, bytes: 16 },
  ];
}

function withdrawSegments(network: Network, auth: WithdrawAuth): Segment[] {
  return [
    ...header(network, auth.account_id, auth.nonce, auth.deadline, '提領'),
    { name: '資產', value: ASSET_NAME[auth.asset], bytes: 1 },
    { name: '數量', value: formatUnits(auth.amount), bytes: 16 },
    { name: '收款地址', value: short(auth.recipient, 12, 8), bytes: textBytes(auth.recipient) },
  ];
}

/** Shown before anything has been signed: the layout of a swap authorization on this chain. */
function samplePreview(network: Network): SignedPreview {
  const sample: SwapAuth = { account_id: '', nonce: 0, deadline: 0, offer_asset: ASSET_MEC, offer_amount: '100000000', min_receive: '98000000' };
  return { title: '換幣授權的內容', segments: swapSegments(network, sample), bytesHex: '', live: false };
}

export function App() {
  const [network, setNetwork] = useState<Network | undefined>(networks[0]);
  const [wallet, setWallet] = useState<TestWallet | null>(null);
  /** Address granted by the Meta Earth Wallet extension, when the user chose it over the test wallet. */
  const [meAddress, setMeAddress] = useState<string | null>(null);
  const [dex, setDex] = useState<Dex | null>(null);
  const [stored, setStored] = useState<StoredKey | null>(() => loadStoredKey());
  const [unlocked, setUnlocked] = useState<UnlockedKey | null>(null);
  const [account, setAccount] = useState<AccountState | null>(null);
  const [pool, setPool] = useState<PoolState | null>(null);
  const [walletBalance, setWalletBalance] = useState<{ mec: string; demo: string } | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<SignedPreview | null>(null);
  const [lastSwap, setLastSwap] = useState<SignedSwap | null>(null);
  const logId = useRef(0);

  const addLog = useCallback((entry: Omit<LogEntry, 'id' | 'time'>) => {
    logId.current += 1;
    setLog((entries) => [{ ...entry, id: logId.current, time: new Date().toLocaleTimeString('zh-TW', { hour12: false }) }, ...entries]);
  }, []);

  useEffect(() => {
    loadTestWallet().then(setWallet);
  }, []);

  // The extension only knows ME's public networks, so it is offered on the testnet only.
  const viaMe = Boolean(meAddress && network?.key === 'testnet');
  const payer = viaMe ? meAddress : (wallet?.address ?? null);

  useEffect(() => {
    setDex(null);
    if (!network || !payer) return;
    let cancelled = false;
    Dex.connect(network, viaMe ? null : wallet!.signer, payer)
      .then((connected) => !cancelled && setDex(connected))
      .catch((error) => addLog({ outcome: 'error', title: '連不上鏈', detail: String(error) }));
    return () => {
      cancelled = true;
    };
  }, [network, wallet, payer, viaMe, addLog]);

  const accountId = stored?.accountId;
  const refresh = useCallback(async () => {
    if (!dex) return;
    const [poolState, mec, demo, accountState] = await Promise.all([
      dex.pool(),
      dex.walletMec(),
      dex.walletDemo(),
      accountId ? dex.account(accountId) : Promise.resolve(null),
    ]);
    setPool(poolState);
    setWalletBalance({ mec, demo });
    setAccount(accountState);
    return accountState;
  }, [dex, accountId]);

  useEffect(() => {
    refresh().catch((error) => addLog({ outcome: 'error', title: '讀取鏈上資料失敗', detail: String(error) }));
  }, [refresh, addLog]);

  /** Runs one user action: shows progress, records the outcome, refreshes the numbers. */
  const run = useCallback(
    async (title: string, action: () => Promise<TxResult | void>, attack?: AttackKind) => {
      setBusy(title);
      // For an attack, read the account before and after, to show that nothing moved.
      const before = attack ? await refresh().catch(() => null) : undefined;
      let entry: Omit<LogEntry, 'id' | 'time'>;
      try {
        const result = await action();
        entry = { outcome: 'ok', title, hash: result?.transactionHash, gasUsed: result?.gasUsed.toString(), attack };
      } catch (error) {
        const onChain = failedOnChain(error);
        entry = { outcome: onChain ? 'rejected' : 'error', title, detail: explainError(error), hash: onChain?.hash, attack };
      }
      const after = await refresh().catch(() => null);
      addLog(attack ? { ...entry, before, after } : entry);
      setBusy(null);
    },
    [addLog, refresh],
  );

  if (!network) {
    return (
      <main className="empty">
        <div className="wrap">
          <h1>找不到合約部署資料</h1>
          <p className="lead">
            先執行 <code>cd e2e && npx tsx deploy.ts</code>，它會把合約地址寫到 <code>deployments/</code>，再重新整理這一頁。
          </p>
        </div>
      </main>
    );
  }

  // Setup is three steps in order; the first unfinished one is the current step.
  const stepsDone = [Boolean(payer), Boolean(unlocked && stored?.backedUp), Boolean(account?.registered)];
  const currentStep = stepsDone.indexOf(false) + 1; // 0 when all three are done
  const keyHint = !stored
    ? '下一步：在左邊設定密碼並產生後量子金鑰。'
    : !stored.backedUp
      ? '下一步：在左邊按「下載備份檔」。'
      : '下一步：在左邊輸入密碼，解鎖金鑰。';
  const nextHint = ['', '下一步：在左邊連接或建立一般錢包。', keyHint, '下一步：在左邊按「註冊公鑰」。'][currentStep];
  const ready = Boolean(dex && currentStep === 0);
  const locked = !ready || Boolean(busy);

  /** Builds and signs a swap at the current quote. Nothing is sent. */
  const buildSwap = async (offerAsset: number, amountText: string, slippagePercent: string): Promise<SignedSwap> => {
    if (!dex || !unlocked || !account) throw new Error('請先完成帳號設定');
    const offer = parseUnits(amountText);
    const slippageBps = BigInt(Math.round(Number(slippagePercent) * 100));
    if (!(slippageBps >= 0n && slippageBps <= 5000n)) throw new Error('滑價上限請填 0 到 50');
    const quote = await dex.quote(offerAsset, offer);
    const auth: SwapAuth = {
      account_id: unlocked.accountId,
      nonce: account.nonce,
      deadline: (await dex.chainTime()) + DEADLINE_SECONDS,
      offer_asset: offerAsset,
      offer_amount: offer.toString(),
      min_receive: ((quote * (10000n - slippageBps)) / 10000n).toString(),
    };
    setPreview({ title: '剛簽的換幣授權', segments: swapSegments(network, auth), bytesHex: toHex(dex.swapBytes(auth)), live: true });
    return dex.signSwap(auth, unlocked.secretKey);
  };

  const attacks: {
    kind: AttackKind;
    title: string;
    body: string;
    /** What happens, in order, up to the check that stops it. */
    steps: string[];
    /** Index into CHECKS of the check that rejects this attack. */
    stoppedAt: number;
    button: string;
    disabled: boolean;
    action: () => Promise<TxResult>;
  }[] = [
    {
      kind: 'tamper',
      title: '竄改數量',
      body: '代送的錢包想多換一點：把你簽好的數量改大再送出。',
      steps: [
        '你簽了一筆換幣授權：付出 0.01 MEC。',
        '代送的錢包把交易裡的數量改成 1 MEC，簽章原封不動。',
        '合約用收到的「1 MEC」重排位元組，和你簽的那一串不同，簽章對不上。',
      ],
      stoppedAt: 3,
      button: '送出竄改過的換幣',
      disabled: locked || viaMe,
      action: async () => {
        const signed = await buildSwap(ASSET_MEC, '0.01', '1');
        return dex!.submitWithoutSimulation({ swap: { ...signed.swap, auth: { ...signed.swap.auth, offer_amount: parseUnits('1').toString() } } });
      },
    },
    {
      kind: 'replay',
      title: '重播舊授權',
      body: '已經成交的交易是公開的，任何人都能從鏈上抄下來再送一次。',
      steps: [
        '你上一筆換幣用序號 N 簽署，已經成交，帳號的序號變成 N+1。',
        '攻擊者從鏈上抄下那筆交易的欄位和簽章，一字不改再送一次。',
        '簽章仍然正確，但授權寫的序號是 N，帳號現在要的是 N+1。',
      ],
      stoppedAt: 1,
      button: '重送上一筆換幣',
      disabled: locked || viaMe || !lastSwap,
      action: () => dex!.submitWithoutSimulation(lastSwap!),
    },
    {
      kind: 'expired',
      title: '過期授權',
      body: '代送的錢包把授權扣在手上，等價格對它有利時才送出。',
      steps: [
        '你簽了一筆換幣授權，期限寫在簽章涵蓋的欄位裡。',
        '授權在期限過後才送到合約。這裡直接簽一筆期限在一分鐘前的授權來重現。',
        '序號正確、簽章也正確，但區塊時間已經超過期限。',
      ],
      stoppedAt: 2,
      button: '送出過期的換幣',
      disabled: locked || viaMe,
      action: async () => {
        const auth: SwapAuth = {
          account_id: unlocked!.accountId,
          nonce: account!.nonce,
          deadline: (await dex!.chainTime()) - 60,
          offer_asset: ASSET_MEC,
          offer_amount: parseUnits('0.01').toString(),
          min_receive: '1',
        };
        setPreview({ title: '剛簽的換幣授權', segments: swapSegments(network, auth), bytesHex: toHex(dex!.swapBytes(auth)), live: true });
        return dex!.submitWithoutSimulation(dex!.signSwap(auth, unlocked!.secretKey));
      },
    },
  ];

  const shown = preview ?? samplePreview(network);

  return (
    <>
      <header className="nav">
        <div className="wrap nav__in">
          <a className="logo" href="#top">
            <span className="mark" aria-hidden="true" />
            PQ DEX
          </a>
          <nav className="nav__links" aria-label="頁面區段">
            <a href="#trade">交易</a>
            <a href="#attacks">攻擊</a>
            <a href="#how">原理</a>
            <a href="#cost">成本</a>
            <a href="#limits">限制</a>
          </nav>
          <div className="nav__status">
            {networks.length > 1 ? (
              <select aria-label="選擇鏈" value={network.key} onChange={(e) => setNetwork(networks.find((n) => n.key === e.target.value))}>
                {networks.map((n) => (
                  <option key={n.key} value={n.key}>
                    {n.label}
                  </option>
                ))}
              </select>
            ) : (
              <span>{network.label}</span>
            )}
            <span className={dex ? 'state state--on' : 'state'}>{dex ? '已連線' : '未連線'}</span>
          </div>
        </div>
      </header>

      <main id="top">
        <section className="hero">
          <div className="wrap hero__grid">
            <div className="hero__words">
              <p className="pill">
                {network.label} · <span className="mono">{network.chainId}</span>
              </p>
              <h1>用後量子簽章授權的 MEC 換幣合約</h1>
              <p className="lead">
                資產存進合約之後，換幣和提領只認你的 ML-DSA-44 簽章。送出交易的錢包只付手續費，改不了任何一個欄位。
              </p>
              <div className="btn-row">
                <a className="btn btn--primary" href="#trade">
                  設定帳號並換幣
                </a>
                <a className="btn btn--secondary" href="#attacks">
                  看三種攻擊被拒
                </a>
              </div>
              <p className="fact">一次換幣約 54 萬 gas，其中驗章本身只佔約 6 千。</p>
            </div>
            <BytesFrame preview={shown} />
          </div>
        </section>

        <section id="trade" className="section">
          <div className="wrap">
            <h2>
              帳號與交易 <span className="muted">三步設定，之後每一筆都由你的金鑰簽署。</span>
            </h2>
            <div className="work">
              <div className="work__setup">
                <Setup n={1} title="一般錢包" note="付手續費、送出交易" done={stepsDone[0]} current={currentStep === 1}>
                  <WalletStep
                    address={payer}
                    viaMe={viaMe}
                    balance={walletBalance}
                    network={network}
                    onConnectMe={async () => {
                      setMeAddress(await connectMeWallet());
                      setWalletBalance(null);
                    }}
                    onDisconnectMe={() => {
                      void disconnectMeWallet();
                      setMeAddress(null);
                      setWalletBalance(null);
                    }}
                    onCreate={async () => setWallet(await createTestWallet())}
                    onImport={async (mnemonic) => setWallet(await importTestWallet(mnemonic))}
                    onForget={() => {
                      forgetTestWallet();
                      setWallet(null);
                      setWalletBalance(null);
                    }}
                    onError={(detail) => addLog({ outcome: 'error', title: '一般錢包', detail })}
                  />
                </Setup>
                <Setup n={2} title="後量子金鑰" note="在這個瀏覽器產生並加密" done={stepsDone[1]} current={currentStep === 2}>
                  <KeyStep
                    stored={stored}
                    unlocked={unlocked}
                    onStored={(next) => {
                      if (next) saveStoredKey(next);
                      else forgetStoredKey();
                      setStored(next);
                      if (!next) {
                        setUnlocked(null);
                        setAccount(null);
                      }
                    }}
                    onUnlocked={setUnlocked}
                    onError={(detail) => addLog({ outcome: 'error', title: '後量子金鑰', detail })}
                  />
                </Setup>
                <Setup n={3} title="註冊公鑰" note="把 1312 bytes 的公鑰寫上鏈" done={stepsDone[2]} current={currentStep === 3}>
                  {account?.registered ? (
                    <p className="text">已註冊，之後不能更換。下一筆授權的序號是 {account.nonce}。</p>
                  ) : (
                    <>
                      <p className="text">
                        {currentStep === 3 ? '帳號 ID 是公鑰的 SHA-256。註冊之後這個帳號永遠綁定這把金鑰。' : '先完成上面兩步，這個按鈕才能按。'}
                      </p>
                      <button className="btn btn--primary" disabled={currentStep !== 3 || !dex || Boolean(busy)} onClick={() => run('註冊公鑰', () => dex!.register(unlocked!.publicKey))}>
                        註冊公鑰
                      </button>
                    </>
                  )}
                </Setup>
              </div>

              <div className="work__desk">
                <div className="figures">
                  <Figure label="帳號內 MEC" value={account ? formatShort(account.mec) : '—'} />
                  <Figure label="帳號內 DEMO" value={account ? formatShort(account.demo) : '—'} />
                  <Figure label="池內 MEC" value={pool ? formatShort(pool.mec_reserve) : '—'} />
                  <Figure label="池內 DEMO" value={pool ? formatShort(pool.demo_reserve) : '—'} />
                </div>
                <Desk
                  dex={dex}
                  locked={locked}
                  ready={ready}
                  nextHint={nextHint}
                  defaultRecipient={payer ?? ''}
                  onSwap={(asset, amount, slippage) =>
                    run(`換幣：付出 ${amount} ${ASSET_NAME[asset]}`, async () => {
                      const signed = await buildSwap(asset, amount, slippage);
                      const result = await dex!.submit(signed);
                      setLastSwap(signed);
                      return result;
                    })
                  }
                  onDeposit={(asset, amount) =>
                    run(`存入 ${amount} ${ASSET_NAME[asset]}`, () =>
                      asset === ASSET_MEC ? dex!.depositMec(unlocked!.accountId, parseUnits(amount)) : dex!.depositDemo(unlocked!.accountId, parseUnits(amount)),
                    )
                  }
                  onWithdraw={(asset, amount, recipient) =>
                    run(`提領 ${amount} ${ASSET_NAME[asset]}`, async () => {
                      const auth: WithdrawAuth = {
                        account_id: unlocked!.accountId,
                        nonce: account!.nonce,
                        deadline: (await dex!.chainTime()) + DEADLINE_SECONDS,
                        asset,
                        amount: parseUnits(amount).toString(),
                        recipient: recipient.trim(),
                      };
                      setPreview({ title: '剛簽的提領授權', segments: withdrawSegments(network, auth), bytesHex: toHex(dex!.withdrawBytes(auth)), live: true });
                      return dex!.submit(dex!.signWithdraw(auth, unlocked!.secretKey));
                    })
                  }
                />
                <Activity log={log} busy={busy} network={network} />
              </div>
            </div>
          </div>
        </section>

        <section id="attacks" className="section section--alt">
          <div className="wrap">
            <h2>
              三種攻擊 <span className="muted">每一筆都真的送上鏈，由合約拒絕。</span>
            </h2>
            <p className="text section__intro">
              授權簽好之後是交給別的錢包代送的，而且成交後欄位和簽章都公開在鏈上。拿到授權的人能做的壞事只有三種：改內容、再送一次、拖到之後才送。下面各做一次。把授權拿到別條鏈或別份合約去用的情況，由簽章涵蓋的鏈
              ID 和合約地址擋下，列在自動測試裡。
            </p>
            <div className="cards">
              {attacks.map((attack) => {
                const last = log.find((entry) => entry.attack === attack.kind);
                return (
                  <article className="card" key={attack.kind}>
                    <h3>{attack.title}</h3>
                    <p className="text">{attack.body}</p>
                    <ol className="path">
                      {attack.steps.map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                    <div className="checks">
                      <span className="label">合約依序檢查</span>
                      <ul>
                        {CHECKS.map((check, index) => (
                          <li
                            key={check}
                            className={index < attack.stoppedAt ? 'checks__pass' : index === attack.stoppedAt ? 'checks__stop' : 'checks__skip'}
                          >
                            <span>{check}</span>
                            <span>{index < attack.stoppedAt ? '通過' : index === attack.stoppedAt ? '在這裡擋下' : '不會走到'}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="card__foot">
                      {last ? (
                        <div className={`verdict verdict--${last.outcome}`}>
                          <strong>{last.outcome === 'rejected' ? '合約已拒絕' : last.outcome === 'ok' ? '竟然成交了' : '沒有送出'}</strong>
                          <p>{last.detail}</p>
                          {last.before && last.after && (
                            <dl className="proof">
                              <dt>序號</dt>
                              <dd>
                                {last.before.nonce} → {last.after.nonce}
                              </dd>
                              <dt>帳號內 MEC</dt>
                              <dd>
                                {formatUnits(last.before.mec)} → {formatUnits(last.after.mec)}
                              </dd>
                              <dt>帳號內 DEMO</dt>
                              <dd>
                                {formatUnits(last.before.demo)} → {formatUnits(last.after.demo)}
                              </dd>
                              {last.hash && (
                                <>
                                  <dt>鏈上交易</dt>
                                  <dd className="mono">
                                    {network.explorerTx ? (
                                      <a className="link" href={network.explorerTx(last.hash)} target="_blank" rel="noreferrer">
                                        {short(last.hash, 10, 6)}
                                      </a>
                                    ) : (
                                      short(last.hash, 10, 6)
                                    )}
                                  </dd>
                                </>
                              )}
                            </dl>
                          )}
                        </div>
                      ) : (
                        <p className="verdict">
                          {viaMe
                            ? 'Meta Earth Wallet 會先模擬交易，注定失敗的交易它不會送出。要實際送出攻擊，請在第 1 步改用測試錢包。'
                            : attack.kind === 'replay' && !lastSwap
                              ? '先在上面成功換幣一次。'
                              : '還沒試過。按下去會送出一筆真的交易。'}
                        </p>
                      )}
                      <button className="btn btn--secondary" disabled={attack.disabled} onClick={() => run(attack.title, attack.action, attack.kind)}>
                        {attack.button}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        <section id="how" className="section">
          <div className="wrap">
            <h2>
              授權的原理 <span className="muted">合約自己重組被簽的內容。</span>
            </h2>
            <ol className="flow">
              <li>
                <h3>瀏覽器簽署</h3>
                <p className="text">頁面把鏈 ID、合約地址、帳號、序號、期限和交易欄位排成固定格式的位元組，用你的私鑰簽出 2420 bytes 的簽章。</p>
              </li>
              <li>
                <h3>任何錢包代送</h3>
                <p className="text">交易裡只帶欄位和簽章。送出的錢包付手續費，合約完全不看它是誰。</p>
              </li>
              <li>
                <h3>合約重組</h3>
                <p className="text">合約用收到的欄位，加上它自己從鏈上讀到的鏈 ID 和地址，排出同一串位元組。別條鏈或別份合約的授權在這裡對不上。</p>
              </li>
              <li>
                <h3>驗章後才執行</h3>
                <p className="text">序號相符、沒過期、簽章正確，才動帳號餘額，然後序號加一。任何一步失敗，整筆交易不留痕跡。</p>
              </li>
            </ol>
          </div>
        </section>

        <section id="cost" className="section section--alt">
          <div className="wrap">
            <h2>
              鏈上成本 <span className="muted">在 ME 測試網量到，貴在簽章的大小而不是運算。</span>
            </h2>
            <div className="cost">
              <div className="cost__table">
                <table className="rows">
                  <thead>
                    <tr>
                      <th scope="col">操作</th>
                      <th scope="col">交易大小</th>
                      <th scope="col">大小佔的 gas</th>
                      <th scope="col">實際用掉的 gas</th>
                      <th scope="col">相對一般轉帳</th>
                    </tr>
                  </thead>
                  <tbody>
                    {COST_ROWS.map((row) => (
                      <tr key={row.name}>
                        <th scope="row">
                          <a className="link" href={TESTNET_TX(row.hash)} target="_blank" rel="noreferrer">
                            {row.name}
                          </a>
                        </th>
                        <td>{row.bytes.toLocaleString()} bytes</td>
                        <td>{(row.bytes * GAS_PER_TX_BYTE).toLocaleString()}</td>
                        <td>{row.gas.toLocaleString()}</td>
                        <td>{row.gas === BASELINE.gas ? '1 倍（基準）' : `${(row.gas / BASELINE.gas).toFixed(1)} 倍`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="note">
                  「實際用掉的 gas」是鏈在每筆交易結果裡回報的 gas_used，不是估算；點操作名稱可以在區塊瀏覽器看到同一筆交易。倍數 = 該筆 gas ÷ 一般轉帳的{' '}
                  {BASELINE.gas.toLocaleString()} gas。「大小佔的 gas」= 交易 bytes × {GAS_PER_TX_BYTE}，這是 ME Hub 對每 1 byte 交易收的 gas。
                </p>
              </div>
              <div className="stats">
                <Figure label={`換幣 ${SWAP.gas.toLocaleString()} ÷ 一般轉帳 ${BASELINE.gas.toLocaleString()}`} value={`${(SWAP.gas / BASELINE.gas).toFixed(1)} 倍`} />
                <Figure label="換幣的 gas 有多少來自交易大小" value={`${Math.round((SWAP.bytes * GAS_PER_TX_BYTE * 100) / SWAP.gas)}%`} />
                <Figure label="驗證簽章的運算，約" value="6 千 gas" />
                <Figure label="自動測試：合約 33 項、鏈上 48 項" value="81 項" />
              </div>
            </div>
          </div>
        </section>

        <section id="limits" className="section">
          <div className="wrap">
            <h2>
              保護範圍 <span className="muted">後量子簽章只管存進合約之後的事。</span>
            </h2>
            <ul className="limits">
              <li>
                <h3>存款和手續費仍靠一般錢包</h3>
                <p className="text">存入之前、提領之後，以及每筆交易的手續費，用的都是一般錢包的 secp256k1 簽章。</p>
              </li>
              <li>
                <h3>金鑰不能更換</h3>
                <p className="text">合約沒有管理者，也沒有復原機制。私鑰或密碼遺失，帳號裡的資產就動不了；外洩也無法撤銷。</p>
              </li>
              <li>
                <h3>代送者可以拖延</h3>
                <p className="text">代送的錢包改不了內容，也不能在期限後送出，但可以不送。這時換一個錢包再送同一筆授權即可。</p>
              </li>
              <li>
                <h3>未經稽核，只用測試資產</h3>
                <p className="text">合約和兩端的密碼函式庫都沒有經過第三方稽核，瀏覽器端沒有防旁路攻擊。</p>
              </li>
            </ul>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div className="wrap footer__in">
          <span className="logo">
            <span className="mark" aria-hidden="true" />
            PQ DEX
          </span>
          <span className="mono" title={network.dex}>
            合約 {short(network.dex, 14, 8)}
          </span>
          <span>MetaEarth Hackathon 2026 BEACON 參賽作品</span>
        </div>
      </footer>
    </>
  );
}

function Figure(props: { label: string; value: string }) {
  return (
    <div className="figure">
      <span className="figure__value">{props.value}</span>
      <span className="label">{props.label}</span>
    </div>
  );
}

/** The signed bytes drawn as a product window: one row per field, bar width by byte count. */
function BytesFrame(props: { preview: SignedPreview }) {
  const { segments } = props.preview;
  const total = segments.reduce((sum, segment) => sum + segment.bytes, 0);
  const widest = Math.max(...segments.map((segment) => segment.bytes));
  return (
    <figure className="frame" aria-label="被簽署的授權內容">
      <div className="frame__bar">
        <strong>{props.preview.title}</strong>
        <span className="mono">{total} bytes</span>
      </div>
      <ul className="bytes">
        {segments.map((segment) => (
          <li key={segment.name}>
            <span className="label">{segment.name}</span>
            <span className="bytes__track" aria-hidden="true">
              <span style={{ width: `${Math.max(3, (segment.bytes / widest) * 100)}%` }} />
            </span>
            <span className="mono bytes__value">{segment.value}</span>
            <span className="mono bytes__size">{segment.bytes}</span>
          </li>
        ))}
      </ul>
      <div className="frame__sig">
        <span className="label">ML-DSA-44 簽章</span>
        <span className="mono">2420 bytes</span>
      </div>
      {props.preview.live && (
        <details className="frame__raw">
          <summary>看原始位元組</summary>
          <p className="mono">{props.preview.bytesHex}</p>
        </details>
      )}
    </figure>
  );
}

function Setup(props: { n: number; title: string; note: string; done: boolean; current: boolean; children: ReactNode }) {
  // A manual open/close choice lasts until the step's status changes.
  const status = `${props.done}-${props.current}`;
  const [choice, setChoice] = useState<{ status: string; open: boolean } | null>(null);
  const expanded = choice?.status === status ? choice.open : props.current;
  const className = ['setup', props.done && 'setup--done', props.current && 'setup--current'].filter(Boolean).join(' ');
  return (
    <section className={className}>
      <button className="setup__head" aria-expanded={expanded} onClick={() => setChoice({ status, open: !expanded })}>
        <span className="setup__n">{props.done ? '✓' : props.n}</span>
        <span className="setup__title">{props.title}</span>
        <span className="label">{props.done ? '完成' : props.current ? '現在做這一步' : props.note}</span>
      </button>
      {expanded && <div className="setup__body">{props.children}</div>}
    </section>
  );
}

function Field(props: { label: string; children: ReactNode; grow?: boolean }) {
  return (
    <label className={props.grow ? 'field field--grow' : 'field'}>
      <span className="field__label">{props.label}</span>
      {props.children}
    </label>
  );
}

function AssetSelect(props: { value: number; onChange: (asset: number) => void }) {
  return (
    <select value={props.value} onChange={(e) => props.onChange(Number(e.target.value))}>
      <option value={ASSET_MEC}>MEC</option>
      <option value={ASSET_DEMO}>DEMO</option>
    </select>
  );
}

function WalletStep(props: {
  address: string | null;
  viaMe: boolean;
  balance: { mec: string; demo: string } | null;
  network: Network;
  onConnectMe: () => Promise<void>;
  onDisconnectMe: () => void;
  onCreate: () => Promise<void>;
  onImport: (mnemonic: string) => Promise<void>;
  onForget: () => void;
  onError: (detail: string) => void;
}) {
  const [mnemonic, setMnemonic] = useState('');
  const [copied, setCopied] = useState(false);
  const guard = (action: () => Promise<void>) => action().catch((error) => props.onError(String(error.message ?? error)));
  const onTestnet = props.network.key === 'testnet';
  // The extension injects its API a moment after the page loads, so keep looking for a while.
  const [meInstalled, setMeInstalled] = useState(meWalletInstalled);
  useEffect(() => {
    if (meInstalled) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (meWalletInstalled()) setMeInstalled(true);
      if (meWalletInstalled() || tries >= 20) clearInterval(timer);
    }, 500);
    return () => clearInterval(timer);
  }, [meInstalled]);

  if (!props.address) {
    return (
      <>
        {onTestnet && (
          <>
            <p className="text">
              {meInstalled
                ? '用官方的 Meta Earth Wallet 付手續費，每筆交易都會跳出錢包視窗讓你確認。錢包預設在主網，請先在錢包裡切換到 Meta Earth Testnet，否則確認鍵會按不下去。'
                : '這個瀏覽器沒有偵測到 Meta Earth Wallet 擴充功能。安裝後重新整理，或改用下面的測試錢包。'}
            </p>
            <button className="btn btn--primary" disabled={!meInstalled} onClick={() => guard(props.onConnectMe)}>
              連接 Meta Earth Wallet
            </button>
          </>
        )}
        <p className="text">{onTestnet ? '或者用' : '這是'}存在瀏覽器裡的測試錢包，助記詞沒有加密，只能放測試資產。</p>
        <button className={onTestnet ? 'btn btn--secondary' : 'btn btn--primary'} onClick={() => guard(props.onCreate)}>
          建立測試錢包
        </button>
        <details className="more">
          <summary>匯入測試助記詞</summary>
          <Field label="助記詞（12 或 24 個英文單字）">
            <textarea rows={3} value={mnemonic} onChange={(e) => setMnemonic(e.target.value)} />
          </Field>
          <button className="btn btn--secondary" disabled={!mnemonic.trim()} onClick={() => guard(() => props.onImport(mnemonic))}>
            匯入助記詞
          </button>
        </details>
      </>
    );
  }
  return (
    <>
      <p className="label">{props.viaMe ? 'Meta Earth Wallet（官方擴充功能）' : '頁面內的測試錢包'}</p>
      <p className="mono address">{props.address}</p>
      <p className="text">
        {props.balance ? formatUnits(props.balance.mec) : '…'} MEC、{props.balance ? formatUnits(props.balance.demo) : '…'} DEMO
      </p>
      <div className="btn-row">
        <button
          className="btn btn--secondary"
          onClick={async () => {
            await navigator.clipboard.writeText(props.address!);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? '已複製地址' : '複製地址'}
        </button>
        {onTestnet && (
          <a className="btn btn--secondary" href="https://www.mec.me/zh-TW/faucet" target="_blank" rel="noreferrer">
            領測試 MEC
          </a>
        )}
      </div>
      {!props.viaMe && onTestnet && meInstalled && (
        <button className="btn btn--secondary" onClick={() => guard(props.onConnectMe)}>
          改用 Meta Earth Wallet
        </button>
      )}
      {props.viaMe ? (
        <details className="more">
          <summary>改用測試錢包</summary>
          <p className="text">中斷和 Meta Earth Wallet 的連線。後量子帳號裡的資產不受影響。</p>
          <button className="btn btn--secondary" onClick={props.onDisconnectMe}>
            中斷連線
          </button>
        </details>
      ) : (
        <details className="more">
          <summary>移除測試錢包</summary>
          <p className="text">錢包裡剩下的測試資產會拿不回來。後量子帳號裡的資產不受影響。</p>
          <button className="btn btn--secondary" onClick={props.onForget}>
            移除這個錢包
          </button>
        </details>
      )}
    </>
  );
}

function KeyStep(props: {
  stored: StoredKey | null;
  unlocked: UnlockedKey | null;
  onStored: (stored: StoredKey | null) => void;
  onUnlocked: (key: UnlockedKey | null) => void;
  onError: (detail: string) => void;
}) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [working, setWorking] = useState(false);
  const { stored, unlocked } = props;

  const guard = async (action: () => Promise<void>) => {
    setWorking(true);
    try {
      await action();
      setPassword('');
      setConfirm('');
    } catch (error) {
      props.onError(error instanceof Error ? error.message : String(error));
    } finally {
      setWorking(false);
    }
  };
  const unlock = () => guard(async () => props.onUnlocked(await unlockKey(stored!, password)));

  if (!stored) {
    return (
      <>
        <p className="text">私鑰用這組密碼加密後存在瀏覽器裡，不會傳到任何地方。</p>
        <div className="fields">
          <Field label="密碼（至少 8 個字元）" grow>
            <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field label="再輸入一次密碼" grow>
            <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </Field>
        </div>
        <button
          className="btn btn--primary"
          disabled={working || password.length < 8 || password !== confirm}
          onClick={() =>
            guard(async () => {
              const created = await createKey(password);
              props.onStored(created);
              props.onUnlocked(await unlockKey(created, password));
            })
          }
        >
          產生金鑰
        </button>
        <details className="more">
          <summary>從備份檔還原</summary>
          <Field label="金鑰備份檔">
            <input
              type="file"
              accept="application/json,.json"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) guard(async () => props.onStored(parseBackup(await file.text())));
              }}
            />
          </Field>
        </details>
      </>
    );
  }

  if (!stored.backedUp) {
    return (
      <>
        <p className="text">
          <strong>先下載備份檔。</strong>這份檔案加上密碼，是動用這個帳號的唯一方法；合約沒有任何復原機制。
        </p>
        <div className="btn-row">
          <button
            className="btn btn--primary"
            onClick={() => {
              downloadBackup(stored);
              props.onStored({ ...stored, backedUp: true });
            }}
          >
            下載備份檔
          </button>
          <button className="btn btn--secondary" onClick={() => props.onStored(null)}>
            捨棄這把金鑰
          </button>
        </div>
      </>
    );
  }

  if (!unlocked) {
    return (
      <>
        <p className="text">
          帳號 <span className="mono">{hexPrefix(stored.accountId, 6)}…</span> 已上鎖。
        </p>
        <div className="fields">
          <Field label="密碼" grow>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && password && unlock()}
            />
          </Field>
          <button className="btn btn--primary" disabled={working || !password} onClick={unlock}>
            解鎖金鑰
          </button>
        </div>
        <details className="more">
          <summary>從瀏覽器移除金鑰</summary>
          <p className="text">沒有備份檔的話，移除後帳號裡的資產就永遠動不了。</p>
          <button className="btn btn--secondary" onClick={() => props.onStored(null)}>
            移除這把金鑰
          </button>
        </details>
      </>
    );
  }

  return (
    <>
      <p className="text">
        已解鎖。帳號 ID <span className="mono">{hexPrefix(stored.accountId, 6)}…</span>
      </p>
      <div className="btn-row">
        <button className="btn btn--secondary" onClick={() => props.onUnlocked(null)}>
          鎖上金鑰
        </button>
        <button className="btn btn--secondary" onClick={() => downloadBackup(stored)}>
          再下載備份檔
        </button>
      </div>
    </>
  );
}

type DeskTab = 'swap' | 'deposit' | 'withdraw';

function Desk(props: {
  dex: Dex | null;
  locked: boolean;
  ready: boolean;
  nextHint: string;
  defaultRecipient: string;
  onSwap: (asset: number, amount: string, slippage: string) => void;
  onDeposit: (asset: number, amount: string) => void;
  onWithdraw: (asset: number, amount: string, recipient: string) => void;
}) {
  const [tab, setTab] = useState<DeskTab>('swap');
  const [asset, setAsset] = useState(ASSET_MEC);
  const [amount, setAmount] = useState('');
  const [slippage, setSlippage] = useState('1');
  const [recipient, setRecipient] = useState('');
  const [quote, setQuote] = useState('');
  const { dex } = props;
  const target = recipient.trim() || props.defaultRecipient;
  const tabs: [DeskTab, string][] = [
    ['swap', '換幣'],
    ['deposit', '存入'],
    ['withdraw', '提領'],
  ];

  useEffect(() => {
    setQuote('');
    if (!dex || !amount || tab !== 'swap') return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const out = await dex.quote(asset, parseUnits(amount));
        if (!cancelled) setQuote(`現在可換到 ${formatUnits(out)} ${ASSET_NAME[other(asset)]}`);
      } catch (error) {
        if (!cancelled) setQuote(explainError(error).replace(/（.*$/s, ''));
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [dex, asset, amount, tab, props.locked]);

  return (
    <div className="desk">
      <div className="tabs" role="tablist" aria-label="操作">
        {tabs.map(([key, name]) => (
          <button key={key} role="tab" aria-selected={tab === key} className="tabs__tab" onClick={() => setTab(key)}>
            {name}
          </button>
        ))}
      </div>
      <div className="desk__body" role="tabpanel">
        <div className="fields">
          <Field label={tab === 'swap' ? '付出的資產' : '資產'}>
            <AssetSelect value={asset} onChange={setAsset} />
          </Field>
          <Field label="數量" grow>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          {tab === 'swap' && (
            <Field label="滑價上限 %">
              <input className="narrow" inputMode="decimal" value={slippage} onChange={(e) => setSlippage(e.target.value)} />
            </Field>
          )}
        </div>
        {tab === 'withdraw' && (
          <Field label="收款地址（留空就提到一般錢包）">
            <input className="mono" value={recipient} placeholder={props.defaultRecipient} onChange={(e) => setRecipient(e.target.value)} />
          </Field>
        )}
        <div className="desk__foot">
          {tab === 'swap' && (
            <button className="btn btn--primary" disabled={props.locked || !amount} onClick={() => props.onSwap(asset, amount, slippage)}>
              簽署並換成 {ASSET_NAME[other(asset)]}
            </button>
          )}
          {tab === 'deposit' && (
            <button className="btn btn--primary" disabled={props.locked || !amount} onClick={() => props.onDeposit(asset, amount)}>
              存入 {ASSET_NAME[asset]}
            </button>
          )}
          {tab === 'withdraw' && (
            <button className="btn btn--primary" disabled={props.locked || !amount || !target} onClick={() => props.onWithdraw(asset, amount, target)}>
              簽署並提領 {ASSET_NAME[asset]}
            </button>
          )}
          <p className="note">
            {!props.ready
              ? props.nextHint
              : tab === 'swap'
                ? `${quote ? `${quote}。` : ''}池子是 MEC 對 DEMO。DEMO 是這個專案自己發行的測試代幣，沒有價值。手續費 0.3%，留在池內。`
                : tab === 'deposit'
                  ? '從一般錢包存進後量子帳號，不需要後量子簽章。'
                  : '簽章涵蓋資產、數量和收款地址。'}
          </p>
        </div>
      </div>
    </div>
  );
}

function Activity(props: { log: LogEntry[]; busy: string | null; network: Network }) {
  const words = { ok: '成功', rejected: '合約拒絕', error: '沒有送出' };
  return (
    <div className="activity" aria-live="polite">
      <h3>交易紀錄</h3>
      {props.busy && <p className="activity__busy">處理中：{props.busy}</p>}
      {props.log.length === 0 && !props.busy && <p className="note">還沒有任何操作。</p>}
      <ul>
        {props.log.map((entry) => (
          <li key={entry.id}>
            <span className={`tag tag--${entry.outcome}`}>{words[entry.outcome]}</span>
            <div className="activity__main">
              <strong>{entry.title}</strong>
              {entry.detail && <p>{entry.detail}</p>}
              {entry.hash && (
                <p className="mono">
                  {props.network.explorerTx ? (
                    <a className="link" href={props.network.explorerTx(entry.hash)} target="_blank" rel="noreferrer">
                      {short(entry.hash, 16, 8)}
                    </a>
                  ) : (
                    short(entry.hash, 16, 8)
                  )}
                  {entry.gasUsed && ` · ${Number(entry.gasUsed).toLocaleString()} gas`}
                </p>
              )}
            </div>
            <time className="label">{entry.time}</time>
          </li>
        ))}
      </ul>
    </div>
  );
}
