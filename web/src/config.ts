// Which chains the page can talk to, and where the contracts live on each.
// Contract addresses come from deployments/<chain-id>.json, written by e2e/deploy.ts.

export interface Network {
  key: string;
  label: string;
  chainId: string;
  rpc: string;
  gasPrice: string;
  /** Link to a transaction on a block explorer, when the chain has one. */
  explorerTx?: (hash: string) => string;
  dex: string;
  demoToken: string;
}

interface DeploymentFile {
  chainId: string;
  dex: string;
  demoToken: string;
}

const files = import.meta.glob<DeploymentFile>('../../deployments/*.json', { eager: true, import: 'default' });
// The folder also holds <chain-id>.records.json; only files with contract addresses count.
const deployments = Object.values(files).filter((file) => file.dex && file.demoToken);

const known: Omit<Network, 'dex' | 'demoToken'>[] = [
  {
    key: 'testnet',
    label: 'ME 測試網',
    chainId: 'mechain_400-1',
    rpc: 'https://beta-hub-26657.explorer-testnet.me',
    gasPrice: '0.02umec',
    explorerTx: (hash) => `https://www.explorer-testnet.me/zh-TW/transactions/${hash}?netType=hub`,
  },
  {
    key: 'local',
    label: '本機鏈',
    chainId: 'mechain_2401-1',
    rpc: `${location.origin}/local-rpc`,
    gasPrice: '0.02umec',
  },
];

/** Only chains that have a deployment are offered. */
export const networks: Network[] = known.flatMap((network) => {
  const deployment = deployments.find((d) => d.chainId === network.chainId);
  return deployment ? [{ ...network, dex: deployment.dex, demoToken: deployment.demoToken }] : [];
});
